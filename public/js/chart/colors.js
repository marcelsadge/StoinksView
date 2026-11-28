/**
 * Color utilities for canvas drawing. Any CSS color is accepted (names, hex, rgb()); a hidden
 * canvas context normalizes it so we can derive translucent fills and readable label text.
 */
const cache = new Map();
let probe = null;

export function isValidColor(color) {
  return typeof color === 'string' && color.trim() !== '' && typeof CSS !== 'undefined' && CSS.supports('color', color);
}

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

export function toRgba(color, alpha = 1) {
  const rgb = parseColor(color);
  return rgb ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})` : color;
}

/** Black or white, whichever reads better on top of `color`. */
export function readableTextColor(color) {
  const rgb = parseColor(color);
  if (!rgb) return '#000000';
  const luminance = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;
  return luminance > 0.55 ? '#000000' : '#FFFFFF';
}
