import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { getHiringMe } from '../api/hiring';
import useSpeechRecognition, { isSpeechSupported } from '../voice/useSpeechRecognition';
import { evaluateAccess, listAvailable, matchBest } from '../voice/voiceCommands';

// Push-to-talk voice navigation. Sits in the navbar (Layout.jsx), so it is on every signed-in page.
//   press the mic -> speak one sentence -> it opens the screen, or says why it cannot.
// It can ONLY navigate. What a sentence means lives in voice/voiceCommands.js; see
// voice/README.md and the voice documentation before changing behaviour.

const ERROR_MESSAGES = {
  blocked: 'Microphone access is blocked. Click the lock icon in the address bar, allow the microphone for this site, then try again.',
  'no-speech': 'I did not hear anything. Press the mic and try again.',
  'audio-capture': 'No microphone was found. Connect one and try again.',
  network: 'Could not reach the speech service. Your browser needs an internet connection to recognise speech.',
  'language-not-supported': 'This browser does not support the configured voice language.',
  unknown: 'Voice input failed. Please try again.',
};

const AUTO_DISMISS_MS = 3500;

export default function VoiceNavigator() {
  const navigate = useNavigate();
  const { hasAnyRole } = useAuth();
  const [supported] = useState(isSpeechSupported);
  const [panel, setPanel] = useState(null); // { kind, heard?, message?, items?, options? }
  const wrapRef = useRef(null);
  const dismissRef = useRef(null);
  const hiringRef = useRef(null);

  const clearDismiss = useCallback(() => {
    if (dismissRef.current) {
      clearTimeout(dismissRef.current);
      dismissRef.current = null;
    }
  }, []);

  const show = useCallback((next, autoDismiss = false) => {
    clearDismiss();
    setPanel(next);
    if (autoDismiss) {
      dismissRef.current = setTimeout(() => setPanel(null), AUTO_DISMISS_MS);
    }
  }, [clearDismiss]);

  // Hiring commands depend on what GET /api/hiring/me says (same rule as the sidebar). Fetched once, on demand.
  const loadHiring = useCallback(async () => {
    if (hiringRef.current) return hiringRef.current;
    try {
      hiringRef.current = (await getHiringMe()).data;
    } catch {
      hiringRef.current = null;
    }
    return hiringRef.current;
  }, []);

  const handleResult = useCallback(async (alternatives) => {
    const heard = alternatives[0] || '';
    const result = matchBest(alternatives);

    if (result.status === 'none') {
      show({ kind: 'none', heard });
      return;
    }
    if (result.status === 'ambiguous') {
      show({ kind: 'ambiguous', heard, options: result.options.map((o) => o.label) });
      return;
    }

    const command = result.command;
    if (command.type === 'back') {
      navigate(-1);
      show({ kind: 'success', heard, message: 'Going back' }, true);
      return;
    }

    const ctxFor = (hiringMe) => ({ hasAnyRole, hiringMe });
    if (command.type === 'help') {
      const hiringMe = await loadHiring();
      show({ kind: 'help', items: listAvailable(ctxFor(hiringMe)) });
      return;
    }

    let access = evaluateAccess(command, ctxFor(hiringRef.current));
    if (access === 'unknown') {
      access = evaluateAccess(command, ctxFor(await loadHiring()));
    }
    if (access === 'allowed') {
      navigate(command.path);
      show({ kind: 'success', heard, message: `Opening ${command.label}` }, true);
    } else if (access === 'denied') {
      show({ kind: 'denied', heard, message: `You do not have access to ${command.label}.` });
    } else {
      show({ kind: 'error', message: 'Could not check your access right now. Please try again.' });
    }
  }, [hasAnyRole, navigate, loadHiring, show]);

  const handleError = useCallback((code) => {
    show({ kind: 'error', message: ERROR_MESSAGES[code] || ERROR_MESSAGES.unknown });
  }, [show]);

  const { listening, interim, start, stop, cancel } = useSpeechRecognition({
    onResult: handleResult,
    onError: handleError,
  });

  function handleToggle() {
    if (listening) {
      stop();
      return;
    }
    show({ kind: 'listening' });
    start();
  }

  // Esc cancels; clicking elsewhere closes a finished panel.
  useEffect(() => {
    if (!panel) return undefined;
    function onKey(event) {
      if (event.key === 'Escape') {
        cancel();
        setPanel(null);
      }
    }
    function onPointerDown(event) {
      if (!listening && wrapRef.current && !wrapRef.current.contains(event.target)) {
        setPanel(null);
      }
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [panel, listening, cancel]);

  useEffect(() => clearDismiss, [clearDismiss]);

  // Firefox, or a page that is not HTTPS: no recognition available, so show nothing rather than a dead button.
  if (!supported) return null;

  return (
    <div className="voice-nav" ref={wrapRef}>
      <button
        type="button"
        className={`voice-trigger${listening ? ' voice-trigger-active' : ''}`}
        onClick={handleToggle}
        aria-label={listening ? 'Stop listening' : 'Voice command'}
        aria-pressed={listening}
        title={listening ? 'Click to finish' : 'Voice command: click, then say for example "show all employees"'}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="9" y="2" width="6" height="12" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0" />
          <line x1="12" y1="18" x2="12" y2="22" />
        </svg>
      </button>

      {panel && (
        <div className="voice-popover" role="status" aria-live="polite">
          {panel.kind === 'listening' && (
            <>
              <div className="voice-title">Listening…</div>
              <div className="voice-heard">{interim || 'Say for example “show all employees”.'}</div>
              <div className="voice-hint">Press the mic again to finish, Esc to cancel.</div>
            </>
          )}
          {panel.kind === 'success' && (
            <>
              <div className="voice-title voice-ok">{panel.message}</div>
              {panel.heard && <div className="voice-heard">“{panel.heard}”</div>}
            </>
          )}
          {panel.kind === 'denied' && (
            <>
              <div className="voice-title voice-bad">{panel.message}</div>
              {panel.heard && <div className="voice-heard">“{panel.heard}”</div>}
            </>
          )}
          {panel.kind === 'none' && (
            <>
              <div className="voice-title">I did not understand that.</div>
              {panel.heard && <div className="voice-heard">“{panel.heard}”</div>}
              <div className="voice-hint">Try “all employees” or “my leaves”, or say “help” to see what you can say.</div>
            </>
          )}
          {panel.kind === 'ambiguous' && (
            <>
              <div className="voice-title">Did you mean {panel.options.join(' or ')}?</div>
              <div className="voice-hint">Say it again a little more specifically.</div>
            </>
          )}
          {panel.kind === 'error' && <div className="voice-title voice-bad">{panel.message}</div>}
          {panel.kind === 'help' && (
            <>
              <div className="voice-title">You can say</div>
              <ul className="voice-list">
                {panel.items.map((item) => (
                  <li key={item.id}><span>“{item.say}”</span><span className="muted-text">{item.label}</span></li>
                ))}
                <li><span>“go back”</span><span className="muted-text">Previous page</span></li>
              </ul>
              <div className="voice-hint">Voice only opens screens; it never changes data.</div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
