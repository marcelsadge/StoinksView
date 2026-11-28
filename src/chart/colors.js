/**
 * Color utilities for canvas drawing. Any CSS color is accepted (names, hex, rgb()); a hidden
 * canvas context normalizes it so we can derive translucent fills and readable label text.
 */
/** @typedef {{ r: number, g: number, b: number }} Rgb Channels in 0–255. */

/** @type {Map<string, Rgb | null>} */
const cache = new Map();
/** @type {CanvasRenderingContext2D | null} */
let probe = null;

/**
 * @param {unknown} color
 * @returns {color is string} True if `color` is a non-empty string the browser accepts as a CSS color.
 */
export function isValidColor(color) {
  return typeof color === 'string' && color.trim() !== '' && typeof CSS !== 'undefined' && CSS.supports('color', color);
}

/**
 * Parse any CSS color into RGB channels (alpha is dropped). Results are cached.
 * @param {string} color e.g. `#0f0`, `orange`, `rgb(0 200 5)`.
 * @returns {Rgb | null} Null if the color couldn't be parsed.
 */
export function parseColor(color) {
  const key = String(color);
  if (cache.has(key)) return cache.get(key);
  let normalized = key.trim();
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(normalized)) {
    probe ??= document.createElement('canvas').getContext('2d');
    probe.fillStyle = '#000000';
    probe.fillStyle = normalized;
    normalized = String(probe.fillStyle);
  }
  let rgb = null;
  if (normalized.startsWith('#')) {
    let hex = normalized.slice(1);
    if (hex.length === 3) hex = [...hex].map((c) => c + c).join('');
    rgb = { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16) };
  } else {
    const match = normalized.match(/rgba?\(([^)]+)\)/);
    if (match) {
      const [r, g, b] = match[1].split(',').map((part) => Number.parseFloat(part));
      rgb = { r, g, b };
    }
  }
  cache.set(key, rgb);
  return rgb;
}

/**
 * The same color with a different opacity.
 * @param {string} color Any CSS color.
 * @param {number} [alpha=1] Opacity, 0–1.
 * @returns {string} An `rgba()` string, or `color` unchanged if it couldn't be parsed.
 */
export function toRgba(color, alpha = 1) {
  const rgb = parseColor(color);
  return rgb ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})` : color;
}

/**
 * Black or white, whichever reads better on top of `color`.
 * @param {string} color Background color.
 * @returns {'#000000' | '#FFFFFF'}
 */
export function readableTextColor(color) {
  const rgb = parseColor(color);
  if (!rgb) return '#000000';
  const luminance = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;
  return luminance > 0.55 ? '#000000' : '#FFFFFF';
}
