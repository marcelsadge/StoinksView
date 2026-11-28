/**
 * The contract every model provider implements. ChatSession only talks to this interface, so the
 * demo model, a local Kimi server, or anything you add later are interchangeable.
 *
 * streamChat({ messages, tools, signal }) is an async generator yielding:
 *   { type: 'text', delta }                                   visible assistant text
 *   { type: 'reasoning', delta }                              optional "thinking" text
 *   { type: 'tool_call', call: { id, name, arguments } }      `arguments` is a JSON string
 *   { type: 'done', finishReason }
 *
 * `messages` and `tools` use the OpenAI chat-completions format (roles: system, user, assistant, tool).
 */
export class BaseProvider {
  constructor(settings = {}, deps = {}) {
    this.settings = settings;
    this.deps = deps;
  }

  /** Short name for the sidebar header. */
  get label() {
    return 'Model';
  }

  /** Whether the provider accepts OpenAI-style `tools`; otherwise prompt-based tool calling is used. */
  get supportsNativeTools() {
    return false;
  }

  async listModels() {
    return [];
  }

  // eslint-disable-next-line require-yield
  async *streamChat() {
    throw new Error(`${this.constructor.name} must implement streamChat().`);
  }
}

export function abortError() {
  return new DOMException('The operation was aborted.', 'AbortError');
}
