import { useEffect, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { overlayTitle } from '../../chart/overlays.js';
import { formatCompact } from '../../utils/format.js';

/**
 * Indicator values of a chart's overlays, kept current: at the hovered bar while scrubbing,
 * otherwise at the newest bar. Recomputed after every frame the chart draws.
 * @param {import('../../chart/StockChart.js').StockChart | null} chart
 * @returns {Map<string, number | null>}
 */
export function useOverlayValues(chart) {
  const [values, setValues] = useState(() => new Map());
  useEffect(() => {
    if (!chart) return undefined;
    const read = (frame) => setValues(frame ? chart.overlayValuesAt(frame.hoverIndex ?? undefined) : new Map());
    setValues(chart.overlayValuesAt());
    return chart.on('frame', read);
  }, [chart]);
  return values;
}

/**
 * Chips above the chart listing every overlay (from the user or the AI), with live values for
 * line indicators and a remove button on each. Hidden when there are none.
 * @param {object} props
 * @param {import('../../chart/overlays.js').OverlaySpec[]} props.specs
 * @param {import('../../chart/StockChart.js').StockChart | null} props.chart Chart whose values are shown.
 * @param {(value: number) => string} props.formatPrice Formats indicator values.
 * @param {(id: string) => void} [props.onRemove] A chip's × was clicked.
 * @param {() => void} [props.onClear] "Clear all" was clicked (shown with two or more removable overlays).
 */
export function OverlayLegend({ specs, chart, formatPrice, onRemove = () => {}, onClear = () => {} }) {
  const values = useOverlayValues(chart);
  const format = (spec) => {
    const value = values.get(spec.id);
    if (!Number.isFinite(value)) return '';
    return spec.valueFormat === 'usd_compact' ? `$${formatCompact(value)}` : formatPrice(value);
  };
  return (
    <div className="overlay-legend" hidden={specs.length === 0}>
      {specs.map((spec) => (
        <span
          key={spec.id}
          className={spec.locked ? 'overlay-chip is-locked' : 'overlay-chip'}
          title={spec.locked ? 'Turn off in the Indicators panel' : `${spec.id} · ${spec.type}`}
        >
          <i className="overlay-chip__swatch" style={{ background: spec.color }} />
          <span className="overlay-chip__label">{overlayTitle(spec)}</span>
          <span className="overlay-chip__value">{format(spec)}</span>
          {spec.locked ? null : (
            <button className="overlay-chip__remove" type="button" aria-label={`Remove ${overlayTitle(spec)}`} onClick={() => onRemove(spec.id)}>
              <Icon name="close" size={12} />
            </button>
          )}
        </span>
      ))}
      {specs.filter((spec) => !spec.locked).length > 1 ? (
        <button className="overlay-legend__clear" type="button" onClick={() => onClear()}>
          Clear all
        </button>
      ) : null}
    </div>
  );
}
