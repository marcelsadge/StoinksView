import { Icon } from './Icon.jsx';
import { INDICATOR_PRESETS, indicatorPeriod } from '../config.js';
import { useLayout, useServices } from '../app/context.js';
import { useStoreValue } from '../app/hooks.js';

/**
 * Left-hand panel listing the chart indicators. Clicking a card switches its indicator on or off for
 * every chart (the store's `indicators` list). Indicators with choices (the standard deviation
 * channel's period, Global M2's offset) also show buttons for them, saved in the store's `indicatorSettings`; picking one switches
 * the indicator on too. Opened and closed from the navbar.
 */
export function IndicatorsSidebar() {
  const { store } = useServices();
  const { indicatorsOpen, setIndicatorsOpen } = useLayout();
  const active = useStoreValue('indicators');
  const settings = useStoreValue('indicatorSettings');

  /** @param {string} id Indicator preset id. */
  const toggle = (id) => store.update('indicators', (ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  /**
   * Choose an indicator's period (e.g. the standard deviation channel's lookback), switching it on
   * if it's off.
   * @param {string} id
   * @param {string} period Period id such as `1Y`.
   */
  const choosePeriod = (id, period) => {
    store.update('indicatorSettings', (current) => ({ ...current, [id]: { ...current?.[id], period } }));
    if (!store.get('indicators').includes(id)) toggle(id);
  };

  return (
    <aside className="ind-sidebar" aria-label="Chart indicators" data-open={String(indicatorsOpen)}>
      <header className="ind-header">
        <div className="ind-header__title">
          <span className="ind-header__logo">
            <Icon name="chart" size={16} />
          </span>
          <span>Indicators</span>
        </div>
        <button className="ai-icon-btn" type="button" title="Close panel" aria-label="Close panel" onClick={() => setIndicatorsOpen(false)}>
          <Icon name="close" size={16} />
        </button>
      </header>
      <div className="ind-body">
        <ul className="ind-list" role="list">
          {INDICATOR_PRESETS.map((preset) => {
            const on = active.includes(preset.id);
            const current = indicatorPeriod(preset, settings);
            return (
              <li key={preset.id} className={`ind-entry${on ? ' is-active' : ''}`}>
                <button className={`ind-item${on ? ' is-active' : ''}`} type="button" role="switch" aria-checked={on} onClick={() => toggle(preset.id)}>
                  <span className="ind-item__check">{on ? <Icon name="check" size={14} /> : null}</span>
                  <span className="ind-item__text">
                    <span className="ind-item__name">{preset.name}</span>
                    <span className="ind-item__desc">{preset.description}</span>
                    <span className="ind-item__lines">
                      {preset.lines.map(({ label, color }) => (
                        <span key={label} className="ind-item__line">
                          <i className="ind-item__swatch" style={{ background: color }} />
                          {label}
                        </span>
                      ))}
                    </span>
                  </span>
                </button>
                {current ? (
                  <div className="ind-periods" role="radiogroup" aria-label={`${preset.name} period`}>
                    <span className="ind-periods__label">{preset.periodsLabel}</span>
                    {preset.periods.map((period) => (
                      <button
                        key={period.id}
                        className={`ind-periods__btn${period.id === current.id ? ' is-active' : ''}`}
                        type="button"
                        role="radio"
                        aria-checked={period.id === current.id}
                        title={preset.periodTitle?.(period.label)}
                        onClick={() => choosePeriod(preset.id, period.id)}
                      >
                        {period.label}
                      </button>
                    ))}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
    </aside>
  );
}
