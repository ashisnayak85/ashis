import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { getHiringMe } from '../api/hiring';
import useSpeechRecognition, { isSpeechSupported } from '../voice/useSpeechRecognition';
import { COMMANDS, evaluateAccess, listAvailable, matchBest, suggestCommands } from '../voice/voiceCommands';

// Command assistant: a small chat-style panel in the navbar where the user TYPES or SPEAKS where to go.
//
//   type  -> text box -> Enter  \
//                                 >  matchBest()  ->  access check  ->  navigate()
//   speak -> mic -> text box   /      (voice/voiceCommands.js: same rules for both)
//
// It is a COMMAND box, not a question-answering chatbot: it can only open screens (and "help" / "go back").
// It never changes data and never answers questions - the panel says so. Backend security is unchanged.
// What a sentence means: voice/voiceCommands.js. Sound to text: voice/useSpeechRecognition.js.
// Guide: docs/EMS_Command_Assistant_Guide.pdf

const ERROR_MESSAGES = {
  blocked: 'Microphone access is blocked. Click the lock icon in the address bar, allow the microphone for this site, then try again. You can still type.',
  'no-speech': 'I did not hear anything. Press the mic and try again, or just type.',
  'audio-capture': 'No microphone was found. You can still type your command.',
  network: 'Could not reach the speech service. Your browser needs an internet connection to recognise speech. You can still type.',
  'language-not-supported': 'This browser does not support the configured voice language. You can still type.',
  unknown: 'Voice input failed. Please try again, or type your command.',
};

// Shown first, when they are allowed for this person.
const QUICK_PICK_IDS = ['dashboard', 'all-employees', 'leaves', 'attendance', 'tickets', 'requisitions', 'hiring'];
const MAX_MESSAGES = 60;       // conversation lives in memory only; it is gone on refresh or logout
const CLOSE_AFTER_OPEN_MS = 900; // let the user read "Opening ..." before the panel gets out of the way

function Chips({ chips, onPick }) {
  if (!chips || chips.length === 0) return null;
  return (
    <div className="assistant-chips">
      {chips.map((chip) => (
        <button key={chip.id} type="button" className="assistant-chip" onClick={() => onPick(chip.id)}>
          {chip.label}
        </button>
      ))}
    </div>
  );
}

export default function CommandAssistant() {
  const navigate = useNavigate();
  const { hasAnyRole } = useAuth();
  const [speechSupported] = useState(isSpeechSupported);
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [hiringMe, setHiringMe] = useState(null);

  const wrapRef = useRef(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const closeTimerRef = useRef(null);
  const hiringRef = useRef(null);
  const idRef = useRef(0);

  const ctx = useMemo(() => ({ hasAnyRole, hiringMe }), [hasAnyRole, hiringMe]);

  // ---- helpers -----------------------------------------------------------------------------
  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const push = useCallback((...items) => {
    const withIds = items.map((item) => ({ ...item, id: ++idRef.current }));
    setMessages((previous) => [...previous, ...withIds].slice(-MAX_MESSAGES));
  }, []);

  const bot = (text, extra = {}) => ({ from: 'bot', text, ...extra });
  const person = (text, spoken = false) => ({ from: 'user', text, spoken });
  const toChip = (command) => ({ id: command.id, label: command.label });

  // Hiring screens depend on GET /api/hiring/me (same rule as the sidebar). Loaded once, on demand.
  const loadHiring = useCallback(async () => {
    if (hiringRef.current) return hiringRef.current;
    try {
      const me = (await getHiringMe()).data;
      hiringRef.current = me;
      setHiringMe(me);
      return me;
    } catch {
      return null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = setTimeout(() => setOpen(false), CLOSE_AFTER_OPEN_MS);
  }, [clearCloseTimer]);

  // ---- doing a command ---------------------------------------------------------------------
  const execute = useCallback(async (command) => {
    if (command.type === 'back') {
      navigate(-1);
      push(bot('Going back.', { tone: 'ok' }));
      scheduleClose();
      return;
    }
    if (command.type === 'help') {
      const me = await loadHiring();
      const items = listAvailable({ hasAnyRole, hiringMe: me });
      push(bot('Here is everything you can open. Tap one, or type or say it:', { chips: items.map((item) => ({ id: item.id, label: item.label })) }));
      return;
    }
    let access = evaluateAccess(command, { hasAnyRole, hiringMe: hiringRef.current });
    if (access === 'unknown') {
      access = evaluateAccess(command, { hasAnyRole, hiringMe: await loadHiring() });
    }
    if (access === 'allowed') {
      navigate(command.path);
      push(bot(`Opening ${command.label}.`, { tone: 'ok' }));
      scheduleClose();
    } else if (access === 'denied') {
      push(bot(`You do not have access to ${command.label}.`, { tone: 'bad' }));
    } else {
      push(bot('I could not check your access right now. Please try again.', { tone: 'bad' }));
    }
  }, [hasAnyRole, navigate, loadHiring, push, scheduleClose]);

  // One path for typed AND spoken text. Returns the match status so voice can restore the text for editing.
  const processInput = useCallback(async (alternatives, spoken) => {
    const heard = (alternatives[0] || '').trim();
    if (!heard) return 'none';
    push(person(heard, spoken));
    const result = matchBest(alternatives);

    if (result.status === 'matched') {
      await execute(result.command);
      return 'matched';
    }
    if (result.status === 'ambiguous') {
      push(bot('Did you mean one of these?', { chips: result.options.map(toChip) }));
      return 'ambiguous';
    }
    const hints = suggestCommands(heard, { hasAnyRole, hiringMe: hiringRef.current }, 3).map(toChip);
    push(bot(
      `I can only open screens, so I did not understand “${heard}”. ${hints.length ? 'Did you mean:' : 'Try “all employees” or “my leaves”, or say “help”.'}`,
      { chips: hints },
    ));
    return 'none';
  }, [execute, hasAnyRole, push]);

  const handleSpoken = useCallback(async (alternatives) => {
    setInput('');
    const status = await processInput(alternatives, true);
    // Not understood: put the words back in the box so the user can fix them and press Enter.
    if (status !== 'matched' && alternatives[0]) setInput(alternatives[0]);
  }, [processInput]);

  const handleVoiceError = useCallback((code) => {
    push(bot(ERROR_MESSAGES[code] || ERROR_MESSAGES.unknown, { tone: 'bad' }));
  }, [push]);

  const { listening, interim, start, stop, cancel } = useSpeechRecognition({
    onResult: handleSpoken,
    onError: handleVoiceError,
  });

  // ---- open / close ------------------------------------------------------------------------
  const openPanel = useCallback(() => {
    clearCloseTimer();
    setOpen(true);
    loadHiring();
  }, [clearCloseTimer, loadHiring]);

  const closePanel = useCallback(() => {
    clearCloseTimer();
    cancel();
    setOpen(false);
  }, [clearCloseTimer, cancel]);

  // Ctrl+K / Cmd+K opens the assistant from anywhere (the usual "command palette" shortcut).
  useEffect(() => {
    function onShortcut(event) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        openPanel();
      }
    }
    document.addEventListener('keydown', onShortcut);
    return () => document.removeEventListener('keydown', onShortcut);
  }, [openPanel]);

  // While open: Esc first stops listening, then closes; clicking elsewhere closes.
  useEffect(() => {
    if (!open) return undefined;
    function onKey(event) {
      if (event.key !== 'Escape') return;
      if (listening) cancel();
      else closePanel();
    }
    function onPointerDown(event) {
      if (!listening && wrapRef.current && !wrapRef.current.contains(event.target)) closePanel();
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, listening, cancel, closePanel]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, open]);

  useEffect(() => clearCloseTimer, [clearCloseTimer]);

  // ---- user actions ------------------------------------------------------------------------
  function handleSubmit(event) {
    event.preventDefault();
    const text = input.trim();
    if (!text || listening) return;
    setInput('');
    processInput([text], false);
  }

  function handleMic() {
    if (listening) {
      stop();
      return;
    }
    clearCloseTimer();
    setInput('');
    start();
  }

  function handlePick(commandId) {
    const command = COMMANDS.find((c) => c.id === commandId);
    if (!command) return;
    setInput('');
    push(person(command.label));
    execute(command);
  }

  // ---- what to show ------------------------------------------------------------------------
  const suggestions = useMemo(() => (listening ? [] : suggestCommands(input, ctx)), [input, listening, ctx]);
  const quickPicks = useMemo(() => QUICK_PICK_IDS
    .map((id) => COMMANDS.find((c) => c.id === id))
    .filter((c) => c && evaluateAccess(c, ctx) === 'allowed')
    .slice(0, 6)
    .map(toChip), [ctx]);

  return (
    <div className="assistant" ref={wrapRef}>
      <button
        type="button"
        className={`assistant-trigger${open ? ' assistant-trigger-open' : ''}`}
        onClick={() => (open ? closePanel() : openPanel())}
        aria-label="Command assistant"
        aria-expanded={open}
        title="Command assistant (Ctrl+K): type or say where you want to go"
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />
          <line x1="8.5" y1="11" x2="15.5" y2="11" />
          <line x1="8.5" y1="14.5" x2="12.5" y2="14.5" />
        </svg>
      </button>

      {open && (
        <div className="assistant-panel" role="dialog" aria-label="Command assistant window">
          <div className="assistant-header">
            <div>
              <div className="assistant-title">Command assistant</div>
              <div className="assistant-sub">Type or say where you want to go</div>
            </div>
            <button type="button" className="assistant-close" onClick={closePanel} aria-label="Close assistant">×</button>
          </div>

          <div className="assistant-messages" ref={listRef} role="log" aria-live="polite">
            <div className="assistant-msg assistant-msg-bot">
              <div>Hi! Tell me which screen to open, for example “all employees” or “my leaves”. Say or type “help” to see everything you can open.</div>
              <Chips chips={quickPicks} onPick={handlePick} />
            </div>
            {messages.map((message) => (
              <div
                key={message.id}
                className={`assistant-msg assistant-msg-${message.from}${message.tone ? ` assistant-tone-${message.tone}` : ''}`}
              >
                <div>{message.text}</div>
                {message.spoken && <div className="assistant-spoken">spoken</div>}
                <Chips chips={message.chips} onPick={handlePick} />
              </div>
            ))}
          </div>

          {suggestions.length > 0 && (
            <ul className="assistant-suggest" aria-label="Suggestions">
              {suggestions.map((command) => (
                <li key={command.id}>
                  <button type="button" onClick={() => handlePick(command.id)}>
                    <span>{command.label}</span>
                    <span className="muted-text">{command.phrases[0]}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <form className="assistant-input" onSubmit={handleSubmit}>
            <input
              ref={inputRef}
              value={listening ? interim : input}
              onChange={(event) => setInput(event.target.value)}
              readOnly={listening}
              placeholder={listening ? 'Listening… speak now' : 'Type or say a command…'}
              maxLength={120}
              aria-label="Command"
              autoComplete="off"
            />
            {speechSupported && (
              <button
                type="button"
                className={`voice-trigger assistant-mic${listening ? ' voice-trigger-active' : ''}`}
                onClick={handleMic}
                aria-label={listening ? 'Stop listening' : 'Speak a command'}
                aria-pressed={listening}
                title={listening ? 'Click to finish' : 'Speak a command'}
              >
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="9" y="2" width="6" height="12" rx="3" />
                  <path d="M5 11a7 7 0 0 0 14 0" />
                  <line x1="12" y1="18" x2="12" y2="22" />
                </svg>
              </button>
            )}
            <button type="submit" className="btn btn-primary assistant-send" disabled={!input.trim() || listening}>Send</button>
          </form>
          <div className="assistant-foot">It only opens screens. It cannot answer questions or change data.</div>
        </div>
      )}
    </div>
  );
}
