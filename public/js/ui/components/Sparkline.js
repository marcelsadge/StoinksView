const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * A sparkline element and its update function.
 * @typedef {object} Sparkline
 * @property {SVGSVGElement} el
 * @property {(points: Array<{ c: number }> | null | undefined, reference?: number) => void} update
 *   Redraw from closes; colored up/down against `reference` (or the first close). Empty data clears the line.
 */

/**
 * Small SVG line chart for list rows, with a dotted baseline at the reference price.
 * @param {object} [size]
 * @param {number} [size.width=64]
 * @param {number} [size.height=28]
 * @returns {Sparkline}
 */
export function createSparkline({ width = 64, height = 28 } = {}) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'sparkline');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('aria-hidden', 'true');

  const baseline = document.createElementNS(SVG_NS, 'line');
  baseline.setAttribute('class', 'sparkline__baseline');
  const line = document.createElementNS(SVG_NS, 'polyline');
  line.setAttribute('class', 'sparkline__line');
  svg.append(baseline, line);

  return {
    el: svg,
    update(points, reference) {
      if (!points?.length) {
        line.setAttribute('points', '');
        return;
      }
      const closes = points.map((p) => p.c);
      const values = Number.isFinite(reference) ? [...closes, reference] : closes;
      const min = Math.min(...values);
      const max = Math.max(...values);
      const span = max - min || 1;
      const pad = 2;
      const x = (i) => (points.length === 1 ? width / 2 : (i / (points.length - 1)) * width);
      const y = (v) => pad + (1 - (v - min) / span) * (height - pad * 2);
      line.setAttribute('points', closes.map((c, i) => `${x(i).toFixed(1)},${y(c).toFixed(1)}`).join(' '));
      const up = closes[closes.length - 1] >= (Number.isFinite(reference) ? reference : closes[0]);
      svg.classList.toggle('is-up', up);
      svg.classList.toggle('is-down', !up);
      if (Number.isFinite(reference)) {
        const by = y(reference).toFixed(1);
        baseline.setAttribute('x1', '0');
        baseline.setAttribute('x2', String(width));
        baseline.setAttribute('y1', by);
        baseline.setAttribute('y2', by);
      }
    },
  };
}
