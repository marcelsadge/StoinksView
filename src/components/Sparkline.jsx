/**
 * Small SVG line chart for list rows, with a dotted baseline at the reference price. Colored up/down
 * against `reference` (or the first close). Empty data draws no line.
 * @param {object} props
 * @param {Array<{ c: number }> | null | undefined} props.points
 * @param {number} [props.reference] e.g. the previous close.
 * @param {number} [props.width=64]
 * @param {number} [props.height=28]
 */
export function Sparkline({ points, reference, width = 64, height = 28 }) {
  let line = '';
  let trend = '';
  let baseline = null;
  if (points?.length) {
    const closes = points.map((p) => p.c);
    const hasReference = Number.isFinite(reference);
    const values = hasReference ? [...closes, reference] : closes;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const pad = 2;
    const x = (i) => (points.length === 1 ? width / 2 : (i / (points.length - 1)) * width);
    const y = (v) => pad + (1 - (v - min) / span) * (height - pad * 2);
    line = closes.map((c, i) => `${x(i).toFixed(1)},${y(c).toFixed(1)}`).join(' ');
    trend = closes[closes.length - 1] >= (hasReference ? reference : closes[0]) ? ' is-up' : ' is-down';
    if (hasReference) baseline = y(reference).toFixed(1);
  }
  return (
    <svg className={`sparkline${trend}`} viewBox={`0 0 ${width} ${height}`} width={width} height={height} aria-hidden="true">
      {baseline !== null ? <line className="sparkline__baseline" x1="0" x2={width} y1={baseline} y2={baseline} /> : <line className="sparkline__baseline" />}
      <polyline className="sparkline__line" points={line} />
    </svg>
  );
}
