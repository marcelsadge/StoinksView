import { TIMEFRAMES } from '../../config.js';

/**
 * Row of range buttons under the chart (1D 1W 1M 3M YTD 1Y 5Y MAX), with an optional trailing slot.
 * onPreview fires on hover/focus so the page can start loading that range before the click.
 * @param {object} props
 * @param {string} props.active Selected timeframe id.
 * @param {(timeframeId: string) => void} props.onChange
 * @param {(timeframeId: string) => void} [props.onPreview]
 * @param {import('react').ReactNode} [props.trailing] Extra content at the end of the row.
 */
export function TimeframeBar({ active, onChange, onPreview, trailing }) {
  return (
    <div className="timeframe-bar">
      <div className="timeframe-bar__group" role="tablist" aria-label="Chart range">
        {TIMEFRAMES.map((tf) => (
          <button
            key={tf.id}
            className={`timeframe-bar__btn${tf.id === active ? ' is-active' : ''}`}
            type="button"
            role="tab"
            aria-selected={tf.id === active}
            onClick={() => onChange(tf.id)}
            onPointerEnter={() => onPreview?.(tf.id)}
            onFocus={() => onPreview?.(tf.id)}
          >
            {tf.label}
          </button>
        ))}
      </div>
      {trailing ? <div className="timeframe-bar__trailing">{trailing}</div> : null}
    </div>
  );
}

const TYPES = [
  { id: 'line', label: 'Line' },
  { id: 'area', label: 'Area' },
  { id: 'candlestick', label: 'Candles' },
];
const TOGGLES = [
  { key: 'showVolume', label: 'Volume' },
  { key: 'showGrid', label: 'Axes' },
];

/**
 * Chart type segmented control plus volume/axes toggles.
 * @param {object} props
 * @param {import('../../config.js').ChartType} props.type
 * @param {import('../../config.js').ChartOptions} props.options
 * @param {(type: import('../../config.js').ChartType) => void} props.onTypeChange
 * @param {(patch: Partial<import('../../config.js').ChartOptions>) => void} props.onOptionsChange Called with the one toggled option.
 * @param {string[]} [props.toggles] Which toggles to show (default: all).
 */
export function ChartControls({ type, options, onTypeChange, onOptionsChange, toggles }) {
  return (
    <div className="chart-controls">
      {TOGGLES.filter(({ key }) => !toggles || toggles.includes(key)).map(({ key, label }) => (
        <button
          key={key}
          className={`chip-toggle${options[key] ? ' is-active' : ''}`}
          type="button"
          aria-pressed={Boolean(options[key])}
          onClick={() => onOptionsChange({ [key]: !options[key] })}
        >
          {label}
        </button>
      ))}
      <div className="segmented" role="group" aria-label="Chart type">
        {TYPES.map(({ id, label }) => (
          <button key={id} className={`segmented__btn${id === type ? ' is-active' : ''}`} type="button" onClick={() => onTypeChange(id)}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * Loading / error state of a chart.
 * @typedef {object} ChartStatus
 * @property {'loading' | 'refreshing' | 'ready' | 'error'} state
 * @property {string} [message] Error text.
 * @property {boolean} [retryable=true] Show Retry with the error.
 */

/**
 * `.chart-frame` around a chart, with its loading / error states. The chart is only shown once
 * real data has arrived (CSS keys off `data-state`):
 *   loading    → skeleton, chart hidden (first load)
 *   refreshing → previous chart stays, dimmed, with a progress bar (e.g. switching timeframe)
 *   ready      → chart visible
 *   error      → chart hidden, message + Retry
 * @param {{ status: ChartStatus, onRetry: () => void, children: import('react').ReactNode }} props
 */
export function ChartFrame({ status, onRetry, children }) {
  const { state, message = '', retryable = true } = status;
  return (
    <div className="chart-frame" data-state={state} aria-busy={state === 'loading' || state === 'refreshing'}>
      {children}
      <div className="chart-skeleton" aria-hidden="true" />
      <div className="chart-progress" aria-hidden="true" />
      <div className="chart-error" role="alert">
        <p className="chart-error__text">{state === 'error' ? message : ''}</p>
        <button className="btn btn--outline btn--sm" type="button" hidden={!retryable} onClick={() => onRetry()}>
          Retry
        </button>
      </div>
    </div>
  );
}
