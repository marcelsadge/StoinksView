/** @typedef {import('../aiSettings.js').AISettingsValues} AISettingsValues */

/**
 * A tool call requested by the model.
 * @typedef {object} ToolCall
 * @property {string} id Call id; the matching `tool` message carries it as `tool_call_id`.
 * @property {string} name Tool name.
 * @property {string} arguments Arguments as a JSON string (may be malformed; the registry repairs what it can).
 */

/**
 * One message in OpenAI chat-completions format.
 * @typedef {object} ChatMessage
 * @property {'system' | 'user' | 'assistant' | 'tool'} role
 * @property {string | null} content
 * @property {Array<{ id: string, type: 'function', function: { name: string, arguments: string } }>} [tool_calls]
 *   Assistant messages that called tools.
 * @property {string} [tool_call_id] Tool messages: id of the call being answered.
 * @property {string} [name] Tool messages: name of the tool that ran.
 * @property {string} [reasoning_content] Assistant messages: the model's reasoning, passed back to servers that use it.
 */

/**
 * A tool definition in OpenAI format.
 * @typedef {object} ToolSchema
 * @property {'function'} type
 * @property {{ name: string, description: string, parameters: object }} function `parameters` is a JSON Schema.
 */

/**
 * Event yielded by {@link BaseProvider#streamChat}.
 * @typedef {{ type: 'text', delta: string }
 *   | { type: 'reasoning', delta: string }
 *   | { type: 'tool_call', call: ToolCall }
 *   | { type: 'done', finishReason: string | null }} StreamEvent
 */

/**
 * Services a provider may use.
 * @typedef {object} ProviderDeps
 * @property {import('../../services/serverInfo.js').ServerCapabilities} [serverCaps] Decides whether the LLM proxy can be used.
 */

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
  /**
   * @param {Partial<AISettingsValues>} [settings] Assistant settings (model URL, model id, …).
   * @param {ProviderDeps} [deps]
   */
  constructor(settings = {}, deps = {}) {
    this.settings = settings;
    this.deps = deps;
  }

  /** @returns {string} Short name for the sidebar header. */
  get label() {
    return 'Model';
  }

  /** @returns {boolean} Whether the provider accepts OpenAI-style `tools`; otherwise prompt-based tool calling is used. */
  get supportsNativeTools() {
    return false;
  }

  /**
   * Model ids the server offers, for the settings panel. Subclasses receive an optional
   * `AbortSignal` (the settings panel passes an 8-second timeout).
   * @returns {Promise<string[]>} Empty by default.
   */
  async listModels() {
    return [];
  }

  /**
   * Stream one model turn. Subclasses implement it as `async *streamChat({ messages, tools, signal })`:
   * - `messages` ({@link ChatMessage}[]): the conversation so far, system prompt first.
   * - `tools` ({@link ToolSchema}[], optional): tools the model may call; omitted for prompt-based tool calling.
   * - `signal` (AbortSignal, optional): stops the request; the generator then throws an AbortError.
   * @abstract
   * @returns {AsyncGenerator<StreamEvent>} Ends with a `done` event.
   */
  // eslint-disable-next-line require-yield
  async *streamChat() {
    throw new Error(`${this.constructor.name} must implement streamChat().`);
  }
}

/** @returns {DOMException} The error thrown when a request is cancelled. */
export function abortError() {
  return new DOMException('The operation was aborted.', 'AbortError');
}
