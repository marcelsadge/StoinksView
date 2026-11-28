import { EventEmitter } from '../core/EventEmitter.js';
import { uid } from '../utils/id.js';
import { buildSystemPrompt } from './systemPrompt.js';
import { extractToolCalls, splitThinking, stripToolMarkup } from './toolCallParser.js';
import { parseArguments } from './tools/ToolRegistry.js';
import { abortError } from './providers/BaseProvider.js';

/**
 * The agent loop behind the sidebar. Independent of the DOM: the UI listens to events.
 *
 *   send(text) → [system prompt + live chart context + history] → provider.streamChat()
 *              → tool calls? run them (optionally after user approval) → feed results back → repeat
 *              → final answer.
 *
 * Events:
 *   'busy' (bool) · 'user' {text} · 'reset'
 *   'assistant:start' {id} · 'assistant:delta' {id, text, reasoning} · 'assistant:end' {id, text, reasoning}
 *   'tool:start' {id, name, args, summary, needsApproval} · 'tool:approved' {id} · 'tool:end' {id, ok, result, error}
 *   'notice' {text} · 'error' {message}
 */
export class ChatSession extends EventEmitter {
  #abort = null;
  #approvals = new Map();
  #quiet = false;

  constructor({ tools, controller, getSettings, createProvider }) {
    super();
    this.tools = tools;
    this.controller = controller;
    this.getSettings = getSettings;
    this.createProvider = createProvider;
    this.history = []; // OpenAI-format messages, excluding the system prompt
    this.busy = false;
  }

  reset() {
    this.#quiet = this.busy; // a turn cancelled by "New chat" ends silently
    this.stop();
    this.history = []; // a running turn keeps writing to the old array, never into the new chat
    this.emit('reset');
  }

  stop() {
    this.#abort?.abort();
    for (const { resolve } of this.#approvals.values()) resolve(false);
    this.#approvals.clear();
  }

  respondToApproval(callId, approved) {
    const pending = this.#approvals.get(callId);
    if (!pending) return;
    this.#approvals.delete(callId);
    pending.resolve(Boolean(approved));
  }

  async send(text) {
    const content = String(text ?? '').trim();
    if (!content || this.busy) return;

    const settings = this.getSettings();
    let provider;
    try {
      provider = this.createProvider(settings);
    } catch (error) {
      this.emit('error', { message: error.message });
      return;
    }

    const abort = new AbortController();
    const history = this.history;
    this.#abort = abort;
    this.#setBusy(true);
    history.push({ role: 'user', content });
    this.emit('user', { text: content });

    const toolMode = settings.toolMode === 'prompt' || !provider.supportsNativeTools ? 'prompt' : 'native';
    const maxSteps = Math.max(1, Math.min(25, Number(settings.maxSteps) || 8));

    try {
      for (let step = 0; step < maxSteps; step++) {
        const context = settings.includeContext ? await this.controller.describeForPrompt().catch(() => null) : null;
        if (abort.signal.aborted) throw abortError();
        const messages = [
          { role: 'system', content: buildSystemPrompt({ context, toolMode, tools: this.tools }) },
          ...mergeConsecutiveUserMessages(history),
        ];

        const id = uid('msg');
        this.emit('assistant:start', { id });
        let raw = '';
        let reasoning = '';
        const nativeCalls = [];
        const stream = provider.streamChat({
          messages,
          tools: toolMode === 'native' ? this.tools.toOpenAITools() : undefined,
          signal: abort.signal,
        });
        for await (const event of stream) {
          if (abort.signal.aborted) throw abortError();
          if (event.type === 'text') raw += event.delta;
          else if (event.type === 'reasoning') reasoning += event.delta;
          else if (event.type === 'tool_call') nativeCalls.push(event.call);
          if (event.type === 'text' || event.type === 'reasoning') {
            this.emit('assistant:delta', { id, ...visibleParts(raw, reasoning) });
          }
        }

        const final = visibleParts(raw, reasoning);
        this.emit('assistant:end', { id, ...final });

        // Native calls are answered with role:"tool" messages; calls parsed out of text are
        // answered with a <tool_result> user message, mirroring how the model made them.
        const native = nativeCalls.length > 0;
        const calls = native ? nativeCalls : extractToolCalls(raw);
        if (native) {
          history.push({
            role: 'assistant',
            content: final.text,
            tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments || '{}' } })),
            ...(final.reasoning ? { reasoning_content: final.reasoning } : {}),
          });
        } else {
          history.push({ role: 'assistant', content: raw });
        }
        if (calls.length === 0) break;

        const outcomes = [];
        for (const call of calls) outcomes.push({ call, outcome: await this.#runTool(call, settings, abort.signal) });

        if (native) {
          for (const { call, outcome } of outcomes) {
            history.push({ role: 'tool', tool_call_id: call.id, name: call.name, content: JSON.stringify(outcome) });
          }
        } else {
          history.push({
            role: 'user',
            content: outcomes
              .map(({ call, outcome }) => `<tool_result name="${call.name}">\n${JSON.stringify(outcome)}\n</tool_result>`)
              .join('\n'),
          });
        }
        if (step === maxSteps - 1) this.emit('notice', { text: `Stopped after ${maxSteps} tool steps. Ask again to continue.` });
      }
    } catch (error) {
      if (this.#quiet) {
        // cancelled by reset(); nothing to report
      } else if (error?.name === 'AbortError') this.emit('notice', { text: 'Stopped.' });
      else this.emit('error', { message: error?.message || String(error) });
    } finally {
      this.#quiet = false;
      this.#abort = null;
      this.#approvals.clear();
      this.#setBusy(false);
    }
  }

  async #runTool(call, settings, signal) {
    const tool = this.tools.get(call.name);
    let args = {};
    try {
      args = parseArguments(call.arguments);
    } catch {
      args = { _raw: call.arguments };
    }
    const needsApproval = Boolean(tool && tool.mutates && settings.approvalMode === 'ask');
    this.emit('tool:start', { id: call.id, name: call.name, args, summary: this.tools.summarize(call.name, args), needsApproval });

    if (needsApproval) {
      const approved = await new Promise((resolve) => this.#approvals.set(call.id, { resolve }));
      if (signal.aborted) throw abortError();
      if (!approved) {
        const outcome = { ok: false, error: 'The user declined this change.' };
        this.emit('tool:end', { id: call.id, ...outcome });
        return outcome;
      }
      this.emit('tool:approved', { id: call.id });
    }

    const outcome = await this.tools.execute(call.name, call.arguments);
    this.emit('tool:end', { id: call.id, ...outcome });
    return outcome;
  }

  #setBusy(busy) {
    this.busy = busy;
    this.emit('busy', busy);
  }
}

/**
 * A failed request leaves a user message without a reply; sending two user messages in a row
 * breaks chat templates that require alternating roles, so adjacent ones are merged.
 */
function mergeConsecutiveUserMessages(history) {
  const out = [];
  for (const message of history) {
    const previous = out[out.length - 1];
    if (message.role === 'user' && previous?.role === 'user' && typeof previous.content === 'string') {
      out[out.length - 1] = { ...previous, content: `${previous.content}\n\n${message.content}` };
    } else {
      out.push(message);
    }
  }
  return out;
}

function visibleParts(raw, streamedReasoning) {
  const { visible, reasoning } = splitThinking(raw);
  return {
    text: stripToolMarkup(visible),
    reasoning: [streamedReasoning.trim(), reasoning].filter(Boolean).join('\n\n'),
  };
}
