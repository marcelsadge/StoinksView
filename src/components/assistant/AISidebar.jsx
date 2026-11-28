import { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { loadJSON, saveJSON } from '../../utils/storage.js';
import { LLM_PRESETS } from '../../ai/aiSettings.js';
import { useLayout, useServices } from '../../app/context.js';
import { useEmitterValue } from '../../app/hooks.js';
import { MessageList } from './MessageList.jsx';
import { Composer } from './Composer.jsx';
import { SettingsPanel } from './SettingsPanel.jsx';

const MIN_WIDTH = 300;
const MAX_WIDTH = 900;
const DEFAULT_WIDTH = 400;
const STORAGE_KEY = 'ai-sidebar';

/**
 * Saved open state of the assistant panel (open by default on wide screens).
 * @returns {boolean}
 */
export function loadAssistantOpen() {
  const saved = loadJSON(STORAGE_KEY, {});
  return typeof saved?.open === 'boolean' ? saved.open : window.innerWidth >= 900;
}

/**
 * Right-hand assistant panel in the spirit of VS Code's Claude Code sidebar: header with model
 * status and actions, the message thread, a settings view, and the composer. Resizable by dragging
 * its left edge (double-click to reset) and collapsible from the navbar. Width and open state are
 * saved in localStorage.
 */
export function AISidebar() {
  const { session, aiSettings } = useServices();
  const { assistantOpen: open, setAssistantOpen } = useLayout();
  const settings = useEmitterValue(aiSettings, 'change', () => aiSettings.get());
  const [width, setWidthState] = useState(() => clampWidth(Number(loadJSON(STORAGE_KEY, {})?.width) || DEFAULT_WIDTH));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const composerRef = useRef(/** @type {{ focus: () => void, submit: (text?: string) => void } | null} */ (null));
  const widthRef = useRef(width);
  widthRef.current = width;

  const persist = (next = {}) => saveJSON(STORAGE_KEY, { width: widthRef.current, open, ...next });

  // Reflect the width in the `--ai-width` CSS variable; keep it within bounds as the window resizes.
  useEffect(() => {
    document.documentElement.style.setProperty('--ai-width', `${width}px`);
  }, [width]);
  useEffect(() => {
    const onResize = () => setWidthState((w) => clampWidth(w));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Save the open state, and focus the prompt box when the panel opens.
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    persist();
    if (open) requestAnimationFrame(() => composerRef.current?.focus());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  /** Clear the conversation (cancelling any running turn) and go back to the thread. */
  const newChat = () => {
    session.reset();
    setSettingsOpen(false);
    composerRef.current?.focus();
  };

  /**
   * Drag the left edge to resize; the width is saved when the drag ends.
   * @param {import('react').PointerEvent<HTMLDivElement>} event
   */
  const startResize = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture?.(event.pointerId);
    document.body.classList.add('is-resizing');
    const onMove = (e) => setWidthState(clampWidth(window.innerWidth - e.clientX));
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
      document.body.classList.remove('is-resizing');
      requestAnimationFrame(() => persist());
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  };

  const demo = settings.providerId === 'mock';
  const where = LLM_PRESETS.find((p) => p.id === settings.preset && p.id !== 'custom')?.label ?? hostOf(settings.baseUrl);
  const iconButton = (name, label, onClick) => (
    <button className="ai-icon-btn" type="button" title={label} aria-label={label} onClick={onClick}>
      <Icon name={name} size={15} />
    </button>
  );

  return (
    <aside
      className="ai-sidebar"
      aria-label="Chart assistant"
      data-open={String(open)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && session.busy) session.stop();
      }}
    >
      <div
        className="ai-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize assistant panel"
        title="Drag to resize · double-click to reset"
        onPointerDown={startResize}
        onDoubleClick={() => {
          const next = clampWidth(DEFAULT_WIDTH);
          setWidthState(next);
          persist({ width: next });
        }}
      />
      <header className="ai-header">
        <div className="ai-header__title">
          <span className="ai-header__logo">
            <Icon name="sparkle" size={16} />
          </span>
          <div className="ai-header__text">
            <span className="ai-header__name">Chart Assistant</span>
            <span className="ai-header__status">
              <i className={`ai-status-dot${demo ? ' is-demo' : ''}`} />
              {demo ? 'Demo model (offline)' : `${settings.model || 'Local model'}${where ? ` · ${where}` : ''}`}
            </span>
          </div>
        </div>
        <div className="ai-header__actions">
          {iconButton('plus', 'New chat', newChat)}
          {iconButton('sliders', 'Assistant settings', () => setSettingsOpen((o) => !o))}
          {iconButton('close', 'Close panel', () => setAssistantOpen(false))}
        </div>
      </header>
      <div className="ai-body">
        <MessageList onSuggestion={(text) => composerRef.current?.submit(text)} onOpenSettings={() => setSettingsOpen(true)} />
        <SettingsPanel open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      </div>
      <Composer ref={composerRef} onSubmit={(text) => session.send(text)} />
    </aside>
  );
}

/**
 * Keep the panel between {@link MIN_WIDTH} and {@link MAX_WIDTH}, leaving at least 360px for the page.
 * @param {number} px
 * @returns {number} Whole pixels.
 */
function clampWidth(px) {
  const max = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, window.innerWidth - 360));
  return Math.round(Math.min(max, Math.max(MIN_WIDTH, px)));
}

/**
 * @param {string} url
 * @returns {string} The URL's host (with port), or an empty string if it isn't a valid URL.
 */
function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}
