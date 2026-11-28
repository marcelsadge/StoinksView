let counter = 0;

/**
 * Short unique id for DOM keys, messages and tool calls. Unique within a page load.
 * @param {string} [prefix='id'] Readable prefix, e.g. `msg`.
 * @returns {string} e.g. `msg_lq3k2x1`.
 */
export function uid(prefix = 'id') {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}`;
}
