/**
 * Registry of tools the model may call. Each tool has a JSON-Schema `parameters` object, a handler,
 * and metadata the UI uses (`mutates` decides whether "Ask first" mode needs approval).
 *
 * Arguments from local models are often slightly off ("20" instead of 20, "1d" instead of "1D"),
 * so execute() coerces them against the schema before calling the handler, and returns readable
 * errors the model can recover from instead of throwing.
 */
export class ToolRegistry {
  #tools = new Map();

  register({ name, description, parameters = { type: 'object', properties: {} }, handler, mutates = true, summarize }) {
    if (!name || typeof handler !== 'function') throw new Error('A tool needs a name and a handler.');
    this.#tools.set(name, { name, description, parameters, handler, mutates, summarize });
    return this;
  }

  get(name) {
    return this.#tools.get(name) ?? null;
  }

  list() {
    return [...this.#tools.values()];
  }

  /** Tool definitions in the OpenAI / Ollama / LM Studio / vLLM "tools" format. */
  toOpenAITools() {
    return this.list().map(({ name, description, parameters }) => ({
      type: 'function',
      function: { name, description, parameters },
    }));
  }

  /** Plain-text tool list for models without native function calling (prompt-based mode). */
  toPromptText() {
    return this.list()
      .map(({ name, description, parameters }) => `### ${name}\n${description}\nParameters (JSON Schema): ${JSON.stringify(parameters)}`)
      .join('\n\n');
  }

  /** Short label for a call, shown next to the tool name in the sidebar. */
  summarize(name, args) {
    try {
      return this.#tools.get(name)?.summarize?.(args ?? {}) ?? '';
    } catch {
      return '';
    }
  }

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
