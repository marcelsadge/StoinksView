/**
 * Deterministic pseudo-random numbers, so simulated prices are stable across reloads.
 */

/**
 * 32-bit FNV-1a hash of a string.
 * @param {string} text
 * @returns {number} Unsigned 32-bit integer.
 */
export function hashString(text) {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * mulberry32: small, fast, good-enough PRNG returning floats in [0, 1).
 * @param {number} seed 32-bit seed.
 * @returns {() => number} Generator; each call returns the next float in [0, 1).
 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Seeded random generator.
 * @typedef {object} Rng
 * @property {() => number} next Uniform float in [0, 1).
 * @property {(min: number, max: number) => number} range Uniform float in [min, max).
 * @property {() => number} normal Standard-normal draw (mean 0, standard deviation 1), via Box–Muller.
 */

/**
 * Seeded generator with uniform and standard-normal draws. The same seed always yields the same sequence.
 * @param {unknown} seedText Seed; converted to a string and hashed.
 * @returns {Rng}
 */
export function createRng(seedText) {
  const next = mulberry32(hashString(String(seedText)));
  let spare = null;
  return {
    next,
    range(min, max) {
      return min + (max - min) * next();
    },
    normal() {
      if (spare !== null) {
        const value = spare;
        spare = null;
        return value;
      }
      let u = 0;
      while (u === 0) u = next();
      const v = next();
      const magnitude = Math.sqrt(-2 * Math.log(u));
      spare = magnitude * Math.sin(2 * Math.PI * v);
      return magnitude * Math.cos(2 * Math.PI * v);
    },
  };
}
