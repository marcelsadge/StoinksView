import { memo, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { renderMarkdown } from '../../utils/markdown.js';
import { useServices } from '../../app/context.js';

/** Glyphs cycled by the busy indicator. */
const SPINNER_FRAMES = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'];
/** One is picked at random for each busy period. */
const BUSY_WORDS = ['Thinking', 'Charting', 'Crunching numbers', 'Reading the tape', 'Stoinking'];
/** Example prompts shown in the empty state. */
const SUGGESTIONS = [
  'Add a 20-period SMA and Bollinger Bands',
  'Draw support and resistance',
  'Mark the high and low',
  'Project the trend forward',
  'Switch to candlesticks with volume',
  'Golden cross on TSLA',
];

/**
 * One entry in the thread.
 * @typedef {{ key: number, kind: 'user' | 'notice' | 'error', text: string }
 *   | { key: number, kind: 'assistant', id: string, text: string, reasoning: string, done: boolean }
 *   | { key: number, kind: 'tool', id: string, name: string, summary: string, args: Record<string, any>,
 *       status: 'pending' | 'running' | 'done' | 'error', result: string, details: string, approval: boolean, done: boolean }} Item
 */

let nextKey = 1;

/**
 * @param {Item[]} items
 * @param {{ type: string, [key: string]: any }} action
 * @returns {Item[]}
 */
function reducer(items, action) {
  /** Update the latest unfinished entry of a kind with this id. */
  const patch = (kind, id, fn) => {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item.kind === kind && item.id === id && !item.done) {
        const next = fn(item);
        const copy = items.slice();
        if (next) copy[i] = next;
        else copy.splice(i, 1);
        return copy;
      }
    }
    return items;
  };
  switch (action.type) {
    case 'reset':
      return [];
    case 'add':
      return [...items, { key: nextKey++, ...action.item }];
    case 'assistant':
      return patch('assistant', action.id, (item) => ({ ...item, text: action.text ?? '', reasoning: action.reasoning ?? '' }));
    case 'assistant:end':
      // A reply with no text and no reasoning (a tool-only step) is removed: the tool rows say it all.
      return patch('assistant', action.id, (item) =>
        !action.text?.trim() && !action.reasoning ? null : { ...item, text: action.text ?? '', reasoning: action.reasoning ?? '', done: true },
      );
    case 'tool:approved':
      return patch('tool', action.id, (item) => ({ ...item, status: 'running', result: 'Running…', approval: false }));
    case 'tool:end':
      return patch('tool', action.id, (item) => ({
        ...item,
        done: true,
        approval: false,
        status: action.ok ? 'done' : 'error',
        result: action.ok ? resultSummary(action.result) : action.error,
        details: `${JSON.stringify(item.args, null, 2)}\n\n→ ${JSON.stringify(action.ok ? action.result : { error: action.error }, null, 2)}`,
      }));
    default:
      return items;
  }
}

/**
 * The conversation thread: user messages, streamed Markdown replies, collapsible "thinking", and
 * Claude Code-style tool rows (● name summary / ⎿ result) with Apply/Reject when approval is needed.
 * Purely a view over ChatSession events.
 * @param {object} props
 * @param {(text: string) => void} props.onSuggestion A suggestion chip was clicked.
 * @param {() => void} props.onOpenSettings The "Open assistant settings" link under an error was clicked.
 */
export function MessageList({ onSuggestion, onOpenSettings }) {
  const { session } = useServices();
  const [items, dispatch] = useReducer(reducer, []);
  const [busy, setBusy] = useState(session.busy);
  const scrollRef = useRef(null);
  /** Follow new content; turned off while the user has scrolled up. */
  const autoScroll = useRef(true);

  useEffect(() => {
    // Streamed text repaints at most once per animation frame per reply.
    /** @type {Map<string, { text: string, reasoning: string }>} */
    const pending = new Map();
    let frame = 0;
    const flush = () => {
      frame = 0;
      for (const [id, parts] of pending) dispatch({ type: 'assistant', id, ...parts });
      pending.clear();
    };
    const offs = [
      session.on('reset', () => {
        cancelAnimationFrame(frame);
        frame = 0;
        pending.clear();
        autoScroll.current = true;
        dispatch({ type: 'reset' });
      }),
      session.on('user', ({ text }) => {
        autoScroll.current = true;
        dispatch({ type: 'add', item: { kind: 'user', text } });
      }),
      session.on('assistant:start', ({ id }) => dispatch({ type: 'add', item: { kind: 'assistant', id, text: '', reasoning: '', done: false } })),
      session.on('assistant:delta', ({ id, text, reasoning }) => {
        pending.set(id, { text, reasoning });
        if (!frame) frame = requestAnimationFrame(flush);
      }),
      session.on('assistant:end', ({ id, text, reasoning }) => {
        pending.delete(id);
        dispatch({ type: 'assistant:end', id, text, reasoning });
      }),
      session.on('tool:start', ({ id, name, args, summary, needsApproval }) =>
        dispatch({
          type: 'add',
          item: {
            kind: 'tool',
            id,
            name,
            args,
            summary,
            status: needsApproval ? 'pending' : 'running',
            result: needsApproval ? 'Waiting for your approval' : 'Running…',
            details: JSON.stringify(args, null, 2),
            approval: needsApproval,
            done: false,
          },
        }),
      ),
      session.on('tool:approved', ({ id }) => dispatch({ type: 'tool:approved', id })),
      session.on('tool:end', ({ id, ok, result, error }) => dispatch({ type: 'tool:end', id, ok, result, error })),
      session.on('notice', ({ text }) => dispatch({ type: 'add', item: { kind: 'notice', text } })),
      session.on('error', ({ message }) => dispatch({ type: 'add', item: { kind: 'error', text: message } })),
      session.on('busy', (next) => setBusy(next)),
    ];
    return () => {
      cancelAnimationFrame(frame);
      for (const off of offs) off();
    };
  }, [session]);

  // Scroll to the bottom after new content, if auto-scroll is on.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && autoScroll.current) el.scrollTop = el.scrollHeight;
  }, [items, busy]);

  return (
    <div
      className="ai-messages"
      role="log"
      aria-live="polite"
      ref={scrollRef}
      onScroll={(event) => {
        const el = event.currentTarget;
        autoScroll.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
      }}
    >
      <div className="ai-thread">
        {items.length === 0 ? <EmptyState onSuggestion={onSuggestion} /> : null}
        {items.map((item) => {
          if (item.kind === 'user') {
            return (
              <div key={item.key} className="ai-msg ai-msg--user">
                {item.text}
              </div>
            );
          }
          if (item.kind === 'notice') {
            return (
              <div key={item.key} className="ai-notice">
                {item.text}
              </div>
            );
          }
          if (item.kind === 'error') {
            return (
              <div key={item.key} className="ai-error">
                <div className="ai-error__title">Something went wrong</div>
                <div className="ai-error__text">{item.text}</div>
                <button className="ai-link" type="button" onClick={() => onOpenSettings()}>
                  Open assistant settings
                </button>
              </div>
            );
          }
          if (item.kind === 'assistant') return <AssistantMessage key={item.key} item={item} />;
          return <ToolRow key={item.key} item={item} onRespond={(approved) => session.respondToApproval(item.id, approved)} />;
        })}
      </div>
      {busy ? <BusyLine /> : <div className="ai-busy" hidden />}
    </div>
  );
}

/** Intro text and suggestion chips for a new chat. */
function EmptyState({ onSuggestion }) {
  return (
    <div className="ai-empty">
      <div className="ai-empty__icon">
        <Icon name="sparkle" size={26} />
      </div>
      <div className="ai-empty__title">Ask the assistant to change the chart</div>
      <p className="ai-empty__text">It can add indicators, draw levels and annotations, switch timeframes and plot projections on the stock you have open.</p>
      <div className="ai-suggestions">
        {SUGGESTIONS.map((text) => (
          <button key={text} className="ai-suggestion" type="button" onClick={() => onSuggestion(text)}>
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A reply: collapsible reasoning ("Thinking…" while streaming) and the Markdown answer. */
const AssistantMessage = memo(function AssistantMessage({ item }) {
  const hasText = Boolean(item.text.trim());
  return (
    <div className="ai-msg ai-msg--assistant">
      <details className="ai-thinking" hidden={!item.reasoning}>
        <summary>{item.done ? 'Thought process' : 'Thinking…'}</summary>
        <div className="ai-thinking__body">{item.reasoning}</div>
      </details>
      {/* renderMarkdown escapes the text and emits only its own safe markup. */}
      <div className="ai-md" hidden={!hasText} dangerouslySetInnerHTML={{ __html: hasText ? renderMarkdown(item.text) : '' }} />
    </div>
  );
});

/**
 * A tool row ("● name summary"), expandable to show arguments and result, with Apply/Reject buttons
 * while the call waits for approval.
 */
const ToolRow = memo(function ToolRow({ item, onRespond }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`ai-tool${open ? ' is-open' : ''}`} data-status={item.status}>
      <button className="ai-tool__head" type="button" aria-expanded={open} title="Show arguments and result" onClick={() => setOpen((o) => !o)}>
        <span className="ai-tool__dot" />
        <span className="ai-tool__name">{item.name}</span>
        {item.summary ? <span className="ai-tool__summary">{item.summary}</span> : null}
        <span className="ai-tool__chevron">
          <Icon name="chevronRight" size={12} />
        </span>
      </button>
      <div className="ai-tool__result">{item.result}</div>
      {item.approval ? (
        <div className="ai-tool__approval">
          <span className="ai-tool__question">Apply this change to the chart?</span>
          <button className="ai-btn ai-btn--primary" type="button" onClick={() => onRespond(true)}>
            Apply
          </button>
          <button className="ai-btn" type="button" onClick={() => onRespond(false)}>
            Reject
          </button>
        </div>
      ) : null}
      <pre className="ai-tool__details" hidden={!open}>
        {item.details}
      </pre>
    </div>
  );
});

/** The animated "✻ Thinking… esc to stop" line shown while the session is busy. */
function BusyLine() {
  const [word] = useState(() => BUSY_WORDS[Math.floor(Math.random() * BUSY_WORDS.length)]);
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setFrame((f) => (f + 1) % SPINNER_FRAMES.length), 110);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="ai-busy">
      <span className="ai-busy__glyph">{SPINNER_FRAMES[frame]}</span>
      <span className="ai-busy__text">{`${word}…`}</span>
      <span className="ai-busy__hint">esc to stop</span>
    </div>
  );
}

/**
 * One-line description of a successful tool result.
 * @param {any} result
 * @returns {string} The result's `message`, a price-data or chart-state summary, or "Done".
 */
function resultSummary(result) {
  if (result?.message) return result.message;
  if (Array.isArray(result?.rows)) return `Read ${result.returned} of ${result.total_bars} bars (${result.timeframe}, ${result.bars})`;
  if (result && 'timeframe' in result) return result.symbol ? `Read ${result.symbol} ${result.timeframe} chart state` : 'Read chart state';
  return 'Done';
}
