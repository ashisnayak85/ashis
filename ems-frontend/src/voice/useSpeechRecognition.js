import { useCallback, useEffect, useRef, useState } from 'react';

// =============================================================================
// Thin wrapper around the browser's built-in Web Speech API (SpeechRecognition).
// It only turns ONE spoken sentence into text. It knows nothing about commands:
// what the text means is decided in voiceCommands.js.
//
// Used by CommandAssistant.jsx: the recognised sentence is put into the chat input box.
//
// PRIVACY: this is push-to-talk. The microphone opens only after start() (the user pressed the
// button) and closes by itself after one sentence, after MAX_LISTEN_MS, or on stop()/cancel().
// There is no always-on listening. Nothing is stored or logged here.
// NOTE: in Chrome/Edge the audio of that one sentence is sent to the browser vendor's speech
// service for recognition. That is how the browser feature works, not something this app controls.
// =============================================================================

const SpeechRecognitionImpl = typeof window === 'undefined'
  ? undefined
  : window.SpeechRecognition || window.webkitSpeechRecognition;

// Recognition language. en-IN suits Indian English accents. Override per environment with VITE_VOICE_LANG.
const DEFAULT_LANG = import.meta.env?.VITE_VOICE_LANG || 'en-IN';

// Safety net: never keep the microphone open longer than this, whatever happens.
const MAX_LISTEN_MS = 8000;

// Browsers only allow the microphone on HTTPS (or localhost).
export function isSpeechSupported() {
  return typeof window !== 'undefined' && !!SpeechRecognitionImpl && window.isSecureContext !== false;
}

function toErrorCode(browserError) {
  switch (browserError) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'blocked';
    case 'no-speech':
    case 'audio-capture':
    case 'network':
    case 'language-not-supported':
      return browserError;
    default:
      return 'unknown';
  }
}

/**
 * @param options.lang      recognition language (default en-IN)
 * @param options.onResult  (alternatives: string[]) => void   best guess first
 * @param options.onError   (code: 'blocked'|'no-speech'|'audio-capture'|'network'|'language-not-supported'|'unknown') => void
 */
export default function useSpeechRecognition({ lang, onResult, onError } = {}) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');

  const recognitionRef = useRef(null);
  const timerRef = useRef(null);
  const finalRef = useRef(null);
  const cancelledRef = useRef(false);
  const failedRef = useRef(false);
  const handlersRef = useRef({ onResult, onError });

  // Always call the newest callbacks without restarting recognition.
  useEffect(() => {
    handlersRef.current = { onResult, onError };
  });

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const start = useCallback(() => {
    if (!SpeechRecognitionImpl || recognitionRef.current) return;

    const recognition = new SpeechRecognitionImpl();
    recognition.lang = lang || DEFAULT_LANG;
    recognition.continuous = false;      // one sentence, then stop
    recognition.interimResults = true;   // live preview while speaking
    recognition.maxAlternatives = 3;     // the matcher tries each alternative

    finalRef.current = null;
    cancelledRef.current = false;
    failedRef.current = false;
    setInterim('');

    recognition.onstart = () => setListening(true);

    recognition.onresult = (event) => {
      let preview = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (result.isFinal) {
          finalRef.current = Array.from(result).map((alternative) => alternative.transcript);
        } else {
          preview += result[0].transcript;
        }
      }
      if (preview) setInterim(preview);
    };

    recognition.onerror = (event) => {
      if (event.error === 'aborted') return; // we cancelled it ourselves
      failedRef.current = true;
      handlersRef.current.onError?.(toErrorCode(event.error));
    };

    recognition.onend = () => {
      clearTimer();
      recognitionRef.current = null;
      setListening(false);
      setInterim('');
      const alternatives = finalRef.current;
      finalRef.current = null;
      if (cancelledRef.current || failedRef.current) return;
      if (alternatives) handlersRef.current.onResult?.(alternatives);
      else handlersRef.current.onError?.('no-speech');
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      recognitionRef.current = null;
      handlersRef.current.onError?.('unknown');
      return;
    }
    timerRef.current = setTimeout(() => recognition.stop(), MAX_LISTEN_MS);
  }, [lang, clearTimer]);

  // Finish normally: the sentence heard so far is delivered to onResult.
  const stop = useCallback(() => {
    recognitionRef.current?.stop();
  }, []);

  // Abort: discard everything, deliver nothing.
  const cancel = useCallback(() => {
    cancelledRef.current = true;
    recognitionRef.current?.abort();
  }, []);

  // Leaving the page must never leave the microphone open.
  useEffect(() => () => {
    clearTimer();
    cancelledRef.current = true;
    recognitionRef.current?.abort();
  }, [clearTimer]);

  return { listening, interim, start, stop, cancel };
}
