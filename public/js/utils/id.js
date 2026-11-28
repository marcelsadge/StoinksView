let counter = 0;

/** Short unique id for DOM keys, messages and tool calls. */
export function uid(prefix = 'id') {
  counter += 1;
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}`;
}
