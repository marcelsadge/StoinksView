/** @typedef {import('../providers/BaseProvider.js').ToolSchema} ToolSchema */

/**
 * A JSON Schema subset understood by the argument coercion: `type` (number, integer, boolean,
 * string, array, object), `enum`, `minimum`, `maximum`, `properties`, `required`, `items`.
 * @typedef {Record<string, any>} JsonSchema
 */

/**
 * A tool the model may call.
 * @typedef {object} ToolDefinition
 * @property {string} name Unique name, e.g. `add_indicator`.
 * @property {string} description Tells the model when and how to use it.
 * @property {JsonSchema} [parameters] Object schema for the arguments.
 * @property {(args: Record<string, any>) => any} handler Runs the tool with coerced arguments; may be async.
 *   Thrown errors become `{ ok: false, error }`.
 * @property {boolean} [mutates=true] Whether it changes the chart (needs approval in "Ask before each change" mode).
 * @property {(args: Record<string, any>) => string} [summarize] Short label for the sidebar, e.g. "SMA 20".
 */

/**
 * Outcome of {@link ToolRegistry#execute}, sent back to the model as JSON.
 * @typedef {{ ok: true, result: any } | { ok: false, error: string }} ToolResult
 */

/**
 * Registry of tools the model may call. Each tool has a JSON-Schema `parameters` object, a handler,
 * and metadata the UI uses (`mutates` decides whether "Ask first" mode needs approval).
 *
 * Arguments from local models are often slightly off ("20" instead of 20, "1d" instead of "1D"),
 * so execute() coerces them against the schema before calling the handler, and returns readable
 * errors the model can recover from instead of throwing.
 */
export class ToolRegistry {
  /** @type {Map<string, Required<Pick<ToolDefinition, 'name' | 'parameters' | 'handler' | 'mutates'>> & ToolDefinition>} */
  #tools = new Map();

  /**
   * Add a tool (replacing one with the same name).
   * @param {ToolDefinition} definition
   * @returns {this} For chaining.
   * @throws {Error} If the name or handler is missing.
   */
  register({ name, description, parameters = { type: 'object', properties: {} }, handler, mutates = true, summarize }) {
    if (!name || typeof handler !== 'function') throw new Error('A tool needs a name and a handler.');
    this.#tools.set(name, { name, description, parameters, handler, mutates, summarize });
    return this;
  }

  /**
   * @param {string} name
   * @returns {ToolDefinition | null}
   */
  get(name) {
    return this.#tools.get(name) ?? null;
  }

  /** @returns {ToolDefinition[]} Tools in registration order. */
  list() {
    return [...this.#tools.values()];
  }

  /**
   * Tool definitions in the OpenAI / Ollama / LM Studio / vLLM "tools" format.
   * @returns {ToolSchema[]}
   */
  toOpenAITools() {
    return this.list().map(({ name, description, parameters }) => ({
      type: 'function',
      function: { name, description, parameters },
    }));
  }

  /**
   * Plain-text tool list for models without native function calling (prompt-based mode).
   * @returns {string} One Markdown section per tool, with its JSON Schema inline.
   */
  toPromptText() {
    return this.list()
      .map(({ name, description, parameters }) => `### ${name}\n${description}\nParameters (JSON Schema): ${JSON.stringify(parameters)}`)
      .join('\n\n');
  }

  /**
   * Short label for a call, shown next to the tool name in the sidebar.
   * @param {string} name Tool name.
   * @param {Record<string, any> | null | undefined} args Parsed arguments.
   * @returns {string} Empty if the tool has no summarizer or it fails.
   */
  summarize(name, args) {
    try {
      return this.#tools.get(name)?.summarize?.(args ?? {}) ?? '';
    } catch {
      return '';
    }
  }

  /**
   * Parse and coerce the arguments, then run the tool. Never throws: unknown tools, bad arguments
   * and handler errors all come back as `{ ok: false, error }` with a message the model can act on.
   * @param {string} name Tool name.
   * @param {string | Record<string, any> | null | undefined} rawArgs JSON string or object.
   * @returns {Promise<ToolResult>}
   */
  async execute(name, rawArgs) {
    const tool = this.#tools.get(name);
    if (!tool) {
      return { ok: false, error: `Unknown tool "${name}". Available tools: ${[...this.#tools.keys()].join(', ')}.` };
    }
    let args;
    try {
      args = coerceObject(tool.parameters, parseArguments(rawArgs), '');
    } catch (error) {
      return { ok: false, error: `Invalid arguments for ${name}: ${error.message}` };
    }
    try {
      return { ok: true, result: await tool.handler(args) };
    } catch (error) {
      return { ok: false, error: error?.message || String(error) };
    }
  }
}

/**
 * Tool-call arguments as an object. Empty input means no arguments.
 * @param {unknown} raw JSON string, object, or nothing.
 * @returns {any} The parsed value (callers check that it's an object).
 * @throws {Error} If a string isn't valid JSON.
 */
export function parseArguments(raw) {
  if (raw === undefined || raw === null || raw === '') return {};
  if (typeof raw === 'object') return raw;
  const text = String(raw).trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('arguments are not valid JSON.');
  }
}

/**
 * Check required keys and coerce each known property; null/undefined properties are dropped and
 * unknown keys are kept as-is.
 * @param {JsonSchema} schema Object schema.
 * @param {unknown} value
 * @param {string} path Prefix for error messages, e.g. `points[2].`.
 * @returns {Record<string, any>} A new object.
 * @throws {Error} If `value` isn't an object, a required key is missing, or a property can't be coerced.
 */
function coerceObject(schema, value, path) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${path || 'arguments'} must be a JSON object.`);
  }
  const out = { ...value };
  const properties = schema.properties ?? {};
  for (const key of schema.required ?? []) {
    if (out[key] === undefined || out[key] === null || out[key] === '') throw new Error(`missing required "${path}${key}".`);
  }
  for (const [key, prop] of Object.entries(properties)) {
    if (out[key] === undefined || out[key] === null) {
      delete out[key];
      continue;
    }
    out[key] = coerceValue(prop, out[key], `${path}${key}`);
  }
  return out;
}

/**
 * Coerce one value to its schema type: numeric strings ("$1,200", "20%") to numbers, "yes"/"on"
 * to booleans, enum strings case-insensitively, JSON strings to arrays.
 * @param {JsonSchema} prop Property schema.
 * @param {unknown} value
 * @param {string} path Property path for error messages.
 * @returns {any}
 * @throws {Error} If the value can't be coerced or is out of range.
 */
function coerceValue(prop, value, path) {
  switch (prop.type) {
    case 'number':
    case 'integer': {
      const n = typeof value === 'string' ? Number(value.replace(/[$,\s%]/g, '')) : value;
      if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(`"${path}" must be a number.`);
      const v = prop.type === 'integer' ? Math.round(n) : n;
      if (prop.minimum !== undefined && v < prop.minimum) throw new Error(`"${path}" must be ≥ ${prop.minimum}.`);
      if (prop.maximum !== undefined && v > prop.maximum) throw new Error(`"${path}" must be ≤ ${prop.maximum}.`);
      return v;
    }
    case 'boolean':
      if (typeof value === 'string') return ['true', 'yes', 'on', '1'].includes(value.trim().toLowerCase());
      return Boolean(value);
    case 'string': {
      const s = typeof value === 'string' ? value : String(value);
      if (prop.enum) {
        const match = prop.enum.find((option) => option.toLowerCase() === s.trim().toLowerCase());
        if (!match) throw new Error(`"${path}" must be one of: ${prop.enum.join(', ')}.`);
        return match;
      }
      return s;
    }
    case 'array': {
      let list = value;
      if (typeof list === 'string') {
        try {
          list = JSON.parse(list);
        } catch {
          throw new Error(`"${path}" must be an array.`);
        }
      }
      if (!Array.isArray(list)) throw new Error(`"${path}" must be an array.`);
      if (prop.items?.type === 'object') return list.map((item, i) => coerceObject(prop.items, item, `${path}[${i}].`));
      return list;
    }
    case 'object':
      return coerceObject(prop, value, `${path}.`);
    default:
      return value;
  }
}
