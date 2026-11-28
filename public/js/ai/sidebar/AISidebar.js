import { EventEmitter } from '../../core/EventEmitter.js';
import { h } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { loadJSON, saveJSON } from '../../utils/storage.js';
import { LLM_PRESETS } from '../aiSettings.js';
import { MessageList } from './MessageList.js';
import { Composer } from './Composer.js';
import { SettingsPanel } from './SettingsPanel.js';

const MIN_WIDTH = 300;
const MAX_WIDTH = 900;
const DEFAULT_WIDTH = 400;
const STORAGE_KEY = 'ai-sidebar';

/**
 * Right-hand assistant panel in the spirit of VS Code's Claude Code sidebar: header with model
 * status and actions, the message thread, a settings view, and the composer. Resizable by dragging
 * its left edge (double-click to reset) and collapsible from the navbar.
 *
 * Events: `toggle` `(isOpen: boolean)` when the panel opens or closes.
 */
export class AISidebar extends EventEmitter {
  /**
   * Restore the saved width and open state (open by default on wide screens). Call {@link AISidebar#mount} to render.
   * @param {object} deps
   * @param {HTMLElement} deps.root Panel element; its children are replaced on mount.
   * @param {import('../ChatSession.js').ChatSession} deps.session
   * @param {import('../aiSettings.js').AISettings} deps.settings
   * @param {import('../../core/Store.js').Store} deps.store App store (route and timeframe, for the context chip).
   * @param {import('../../services/serverInfo.js').ServerCapabilities} deps.serverCaps Whether the LLM proxy is available.
   */
  constructor({ root, session, settings, store, serverCaps }) {
    super();
    this.root = root;
    this.session = session;
    this.settings = settings;
    this.store = store;
    this.serverCaps = serverCaps;
    const saved = loadJSON(STORAGE_KEY, {});
    this.width = clampWidth(Number(saved.width) || DEFAULT_WIDTH);
    this.isOpen = typeof saved.open === 'boolean' ? saved.open : window.innerWidth >= 900;
  }

  /** Build the header, thread, settings view and composer, and wire up resizing and Esc-to-stop. */
  mount() {
    this.statusEl = h('span', { class: 'ai-header__status' });
    const header = h(
      'header',
      { class: 'ai-header' },
      h(
        'div',
        { class: 'ai-header__title' },
        h('span', { class: 'ai-header__logo', html: icon('sparkle', 16) }),
        h('div', { class: 'ai-header__text' }, h('span', { class: 'ai-header__name' }, 'Chart Assistant'), this.statusEl),
      ),
      h(
        'div',
        { class: 'ai-header__actions' },
        iconButton('plus', 'New chat', () => this.newChat()),
        iconButton('sliders', 'Assistant settings', () => this.toggleSettings()),
        iconButton('close', 'Close panel', () => this.close()),
      ),
    );

    this.composer = new Composer({
      session: this.session,
      settings: this.settings,
      store: this.store,
      onSubmit: (text) => this.session.send(text),
    });
    this.messages = new MessageList({
      session: this.session,
      onSuggestion: (text) => this.composer.submit(text),
      onOpenSettings: () => this.toggleSettings(true),
    });
    this.settingsPanel = new SettingsPanel({
      settings: this.settings,
      serverCaps: this.serverCaps,
      onClose: () => this.toggleSettings(false),
    });
    const resizer = h('div', {
      class: 'ai-resizer',
      role: 'separator',
      'aria-orientation': 'vertical',
      'aria-label': 'Resize assistant panel',
      title: 'Drag to resize · double-click to reset',
      onpointerdown: (event) => this.#startResize(event),
      ondblclick: () => this.#setWidth(DEFAULT_WIDTH),
    });

    this.root.replaceChildren(resizer, header, h('div', { class: 'ai-body' }, this.messages.el, this.settingsPanel.el), this.composer.el);
    this.root.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.session.busy) this.session.stop();
    });
    this.settings.on('change', () => this.#renderStatus());
    window.addEventListener('resize', () => this.#setWidth(this.width, false));
    this.#renderStatus();
    this.#applyLayout();
  }

  /** Show the panel and focus the prompt box. */
  open() {
    this.isOpen = true;
    this.#applyLayout();
    this.#persist();
    this.emit('toggle', true);
    requestAnimationFrame(() => this.composer.focus());
  }

  /** Hide the panel. */
  close() {
    this.isOpen = false;
    this.#applyLayout();
    this.#persist();
    this.emit('toggle', false);
  }

  /** Open if closed, close if open. */
  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  /** Clear the conversation (cancelling any running turn) and go back to the thread. */
  newChat() {
    this.session.reset();
    this.toggleSettings(false);
    this.composer.focus();
  }

  /**
   * Show or hide the settings view.
   * @param {boolean} [force] True to open, false to close; omitted toggles.
   */
  toggleSettings(force) {
    const open = force ?? !this.settingsPanel.isOpen;
    if (open) this.settingsPanel.open();
    else this.settingsPanel.close();
  }

  /** Header status line: the model and where it runs, or "Demo model (offline)". */
  #renderStatus() {
    const s = this.settings.get();
    const demo = s.providerId === 'mock';
    const where = LLM_PRESETS.find((p) => p.id === s.preset && p.id !== 'custom')?.label ?? hostOf(s.baseUrl);
    this.statusEl.replaceChildren(
      h('i', { class: `ai-status-dot${demo ? ' is-demo' : ''}` }),
      demo ? 'Demo model (offline)' : `${s.model || 'Local model'}${where ? ` · ${where}` : ''}`,
    );
  }

  /** Reflect `isOpen` and `width` in the DOM (`data-open` and the `--ai-width` CSS variable). */
  #applyLayout() {
    this.root.dataset.open = String(this.isOpen);
    document.documentElement.style.setProperty('--ai-width', `${this.width}px`);
  }

  /**
   * Drag the left edge to resize; the width is saved when the drag ends.
   * @param {PointerEvent} event `pointerdown` on the resize handle.
   */
  #startResize(event) {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture?.(event.pointerId);
    document.body.classList.add('is-resizing');
    const onMove = (e) => this.#setWidth(window.innerWidth - e.clientX, false);
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
      document.body.classList.remove('is-resizing');
      this.#persist();
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  }

  /**
   * @param {number} px Requested width (clamped, see {@link clampWidth}).
   * @param {boolean} [persist=true] Save it.
   */
  #setWidth(px, persist = true) {
    this.width = clampWidth(px);
    this.#applyLayout();
    if (persist) this.#persist();
  }

  /** Save width and open state to localStorage. */
  #persist() {
    saveJSON(STORAGE_KEY, { width: this.width, open: this.isOpen });
  }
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
 * Header icon button.
 * @param {string} name Icon name (see ui/icons.js).
 * @param {string} label Tooltip and accessible name.
 * @param {() => void} onClick
 * @returns {HTMLButtonElement}
 */
function iconButton(name, label, onClick) {
  return h('button', { class: 'ai-icon-btn', type: 'button', title: label, 'aria-label': label, html: icon(name, 15), onclick: onClick });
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
