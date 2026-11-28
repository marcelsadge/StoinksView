/**
 * Parsing for models that write tool calls as text instead of using native function calling:
 *   <tool_call>{"name": "...", "arguments": {...}}</tool_call>     (prompt-based mode, Qwen/Hermes style)
 *   <|tool_call_begin|>functions.name:0<|tool_call_argument_begin|>{...}<|tool_call_end|>   (Kimi K2 raw format)
 * Also separates <think>…</think> reasoning that some models emit inline.
 */
import { uid } from '../utils/id.js';

/** @typedef {import('./providers/BaseProvider.js').ToolCall} ToolCall */

const TAGGED_CALL = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g;
const KIMI_CALL = /<\|tool_call_begin\|>\s*(?:functions\.)?([\w.-]+?)(?::\d+)?\s*<\|tool_call_argument_begin\|>\s*([\s\S]*?)\s*<\|tool_call_end\|>/g;

/**
 * Find every complete tool call written in a reply, in either supported format. Malformed
 * `<tool_call>` blocks are skipped.
 * @param {string} text Full reply text.
 * @returns {ToolCall[]} Calls with fresh ids; `<tool_call>` blocks come before Kimi-format calls.
 */
export function extractToolCalls(text) {
  const calls = [];
  for (const match of String(text).matchAll(TAGGED_CALL)) {
    const call = parseTaggedCall(match[1]);
    if (call) calls.push(call);
  }
  for (const match of String(text).matchAll(KIMI_CALL)) {
    calls.push({ name: match[1], arguments: match[2] });
  }
  return calls.map((call) => ({ id: uid('call'), ...call }));
}

/**
 * Parse the JSON inside a `<tool_call>` block. Accepts `name`/`tool`/`function` for the name,
 * `arguments`/`args`/`parameters` for the arguments, and an optional ```json fence.
 * @param {string} raw
 * @returns {{ name: string, arguments: string } | null} Null when it isn't a usable call.
 */
function parseTaggedCall(raw) {
  const body = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    const obj = JSON.parse(body);
    const name = obj.name ?? obj.tool ?? obj.function?.name ?? (typeof obj.function === 'string' ? obj.function : undefined);
    if (typeof name !== 'string' || !name) return null;
    const args = obj.arguments ?? obj.args ?? obj.parameters ?? obj.function?.arguments ?? {};
    return { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) };
  } catch {
    return null;
  }
}

/**
 * Remove tool-call markup (complete or still streaming) from text shown to the user.
 * @param {string} text
 * @returns {string} Trimmed text without tool calls.
 */
export function stripToolMarkup(text) {
  return String(text)
    .replace(TAGGED_CALL, '')
    .replace(/<tool_call>[\s\S]*$/, '')
    .replace(/<\|tool_calls_section_begin\|>[\s\S]*?(?:<\|tool_calls_section_end\|>|$)/g, '')
    .replace(KIMI_CALL, '')
    .replace(/<\|tool_call_begin\|>[\s\S]*$/, '')
    .trim();
}

/**
 * Split inline <think> reasoning from the visible answer. Handles unclosed and opener-less blocks.
 * @param {string} text
 * @returns {{ visible: string, reasoning: string }} `reasoning` is trimmed; `visible` is not.
 */
export function splitThinking(text) {
  let source = String(text);
  let reasoning = '';
  if (!source.includes('<think>') && source.includes('</think>')) {
    const end = source.indexOf('</think>');
    reasoning += source.slice(0, end);
    source = source.slice(end + '</think>'.length);
  }
  source = source.replace(/<think>([\s\S]*?)<\/think>/g, (_, inner) => {
    reasoning += inner;
    return '';
  });
  const open = source.indexOf('<think>');
  if (open >= 0) {
    reasoning += source.slice(open + '<think>'.length);
    source = source.slice(0, open);
  }
  return { visible: source, reasoning: reasoning.trim() };
}
