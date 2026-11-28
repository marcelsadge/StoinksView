/**
 * Tiny DOM builder: h('button', { class: 'btn', onclick }, 'Label').
 * Strings become text nodes (never HTML); use the `html` prop only for trusted markup
 * such as the bundled SVG icons or sanitized Markdown output.
 */

/**
 * Anything {@link h} accepts as a child: nodes, text (numbers are stringified), nested arrays, or
 * nothing (`null`, `undefined` and `false` are skipped).
 * @typedef {Node | string | number | null | undefined | false | ChildArray} Child
 */
/** @typedef {Child[]} ChildArray */

/**
 * Create an element.
 *
 * Props: `class` sets className; `dataset` and object `style` are merged in; `html` sets innerHTML
 * (trusted markup only); `on<event>` functions become event listeners; `value`, `checked` and
 * `selected` are set as properties; anything else becomes an attribute (`true` → empty attribute).
 * `null`, `undefined` and `false` props are skipped.
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag Element name, e.g. `div`.
 * @param {Record<string, any> | null} [props]
 * @param {...Child} children
 * @returns {HTMLElementTagNameMap[K]} The element type for the tag, e.g. `HTMLInputElement` for `input`.
 */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (key === 'html') el.innerHTML = value;
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (key === 'value' || key === 'checked' || key === 'selected') el[key] = value;
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  append(el, children);
  return el;
}

/**
 * Append children, flattening arrays and turning primitives into text nodes.
 * @param {Element} parent
 * @param {Child[]} children
 */
function append(parent, children) {
  for (const child of children) {
    if (child === undefined || child === null || child === false) continue;
    if (Array.isArray(child)) append(parent, child);
    else if (child instanceof Node) parent.append(child);
    else parent.append(document.createTextNode(String(child)));
  }
}

/**
 * Toggle the up/down color classes used for price changes.
 * @param {Element} el
 * @param {number} value A change; zero counts as up (green).
 */
export function setTrendClass(el, value) {
  el.classList.toggle('is-up', value >= 0);
  el.classList.toggle('is-down', value < 0);
}
