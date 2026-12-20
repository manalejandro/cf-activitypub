"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

/**
 * Browser side of the speech features: voice list cache, a single speaking
 * slot, local settings, and the dictation hook.
 *
 * Kept out of `lib/speech.ts` so the voice-selection rules stay pure and
 * server-renderable; everything here touches `window`.
 */

const ENABLED_KEY = "speech:tts-enabled";
const VOICE_KEY = "speech:voice";
const CHANGE_EVENT = "cf-ap:speech-change";

export interface SpeechSettings {
  enabled: boolean;
  /** `voiceURI` of the preferred voice ("" = automatic). */
  voiceURI: string;
}

export function readSpeechSettings(): SpeechSettings {
  if (typeof window === "undefined") return { enabled: true, voiceURI: "" };
  let enabled = true;
  let voiceURI = "";
  try {
    enabled = window.localStorage.getItem(ENABLED_KEY) !== "0";
    voiceURI = window.localStorage.getItem(VOICE_KEY) ?? "";
  } catch {
    /* private mode / blocked storage */
  }
  return { enabled, voiceURI };
}

export function writeSpeechSettings(patch: Partial<SpeechSettings>): SpeechSettings {
  const next = { ...readSpeechSettings(), ...patch };
  if (typeof window === "undefined") return next;
  try {
    window.localStorage.setItem(ENABLED_KEY, next.enabled ? "1" : "0");
    window.localStorage.setItem(VOICE_KEY, next.voiceURI);
  } catch {
    /* storage unavailable: the in-memory value still applies for this page */
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
  return next;
}

function subscribeSpeechSettings(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

const DEFAULT_SPEECH_SETTINGS: SpeechSettings = { enabled: true, voiceURI: "" };

export function useSpeechSettings(): SpeechSettings {
  // Start from the defaults so SSR and the first client render agree; the
  // microtask below swaps in the stored value.
  const [settings, setSettings] = useState<SpeechSettings>(DEFAULT_SPEECH_SETTINGS);
  useEffect(() => {
    const sync = () =>
      setSettings((prev) => {
        const next = readSpeechSettings();
        // Most cards render the same default; returning `prev` avoids a
        // re-render per status card just to learn nothing changed.
        return prev.enabled === next.enabled && prev.voiceURI === next.voiceURI ? prev : next;
      });
    // A microtask keeps the first read out of the effect body (React's
    // set-state-in-effect rule); the subscription below still answers changes.
    Promise.resolve().then(sync);
    return subscribeSpeechSettings(sync);
  }, []);
  return settings;
}

// ── Voices ────────────────────────────────────────────────────────────────

export function speechSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    "SpeechSynthesisUtterance" in window
  );
}

let voices: SpeechSynthesisVoice[] = [];
let voicesVersion = 0;
let voicesInitialised = false;
const voiceListeners = new Set<() => void>();

function emitVoices() {
  voicesVersion += 1;
  for (const listener of voiceListeners) listener();
}

function refreshVoices() {
  if (!speechSupported()) return;
  const next = window.speechSynthesis.getVoices();
  const changed =
    next.length !== voices.length || next.some((voice, index) => voice !== voices[index]);
  voices = next;
  if (changed) emitVoices();
}

function ensureVoices() {
  if (voicesInitialised || !speechSupported()) return;
  voicesInitialised = true;
  refreshVoices();
  // Chrome needs `voiceschanged`; Safari can return the list a moment later
  // without ever firing it, so poll a few times as well.
  window.speechSynthesis.addEventListener?.("voiceschanged", refreshVoices);
  for (const delay of [0, 250, 1000, 3000]) window.setTimeout(refreshVoices, delay);
}

function subscribeVoices(listener: () => void): () => void {
  ensureVoices();
  voiceListeners.add(listener);
  return () => voiceListeners.delete(listener);
}

function voicesSnapshot(): number {
  return voicesVersion;
}

function serverVoicesSnapshot(): number {
  return 0;
}

/** Installed voices (the version counter drives re-renders). */
export function useSpeechVoices(): SpeechSynthesisVoice[] {
  useSyncExternalStore(subscribeVoices, voicesSnapshot, serverVoicesSnapshot);
  return voices;
}

/**
 * Voices for an event handler: initialises the listener and returns the cache
 * without subscribing the caller (a feed can render dozens of cards).
 */
export function getSpeechVoicesCached(): SpeechSynthesisVoice[] {
  ensureVoices();
  return voices;
}

export function useSpeechSupported(): boolean {
  const [supported, setSupported] = useState(false);
  useEffect(() => {
    let alive = true;
    Promise.resolve().then(() => {
      if (alive) setSupported(speechSupported());
    });
    return () => {
      alive = false;
    };
  }, []);
  return supported;
}

// ── Playback ──────────────────────────────────────────────────────────────

let activeSpeechId: string | null = null;
const speechListeners = new Set<() => void>();

function emitSpeech() {
  for (const listener of speechListeners) listener();
}

function speechSnapshot(): string | null {
  return activeSpeechId;
}

function serverSpeechSnapshot(): string | null {
  return null;
}

function subscribeSpeech(listener: () => void): () => void {
  speechListeners.add(listener);
  return () => speechListeners.delete(listener);
}

export function useActiveSpeechId(): string | null {
  return useSyncExternalStore(subscribeSpeech, speechSnapshot, serverSpeechSnapshot);
}

export function stopSpeaking(): void {
  if (!speechSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    /* noop */
  }
  if (activeSpeechId !== null) {
    activeSpeechId = null;
    emitSpeech();
  }
}

/**
 * Speak `text` as the only active status. Returns false when the browser has
 * no synthesiser or there is nothing to read.
 */
export function speakText(
  id: string,
  text: string,
  opts: { lang: string; voice?: SpeechSynthesisVoice | null; rate?: number }
): boolean {
  if (!speechSupported() || !text.trim()) return false;
  const synth = window.speechSynthesis;
  try {
    synth.cancel();
  } catch {
    /* noop */
  }

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = opts.voice?.lang ?? opts.lang;
  if (opts.voice) utterance.voice = opts.voice;
  utterance.rate = opts.rate ?? 1;
  utterance.pitch = 1;
  utterance.volume = 1;

  const finish = () => {
    if (activeSpeechId === id) {
      activeSpeechId = null;
      emitSpeech();
    }
  };
  utterance.onend = finish;
  utterance.onerror = finish;

  activeSpeechId = id;
  emitSpeech();
  try {
    synth.speak(utterance);
  } catch {
    finish();
    return false;
  }
  return true;
}

// ── Dictation ─────────────────────────────────────────────────────────────

export type DictationError = "denied" | "no-mic" | "network" | "unsupported" | "other" | null;

interface RecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: { readonly transcript: string };
}

interface RecognitionEventLike {
  readonly resultIndex: number;
  readonly results: { readonly length: number; readonly [index: number]: RecognitionResultLike };
}

interface RecognitionErrorLike {
  readonly error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: (() => void) | null;
  onresult: ((event: RecognitionEventLike) => void) | null;
  onerror: ((event: RecognitionErrorLike) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function recognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const candidate = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return candidate.SpeechRecognition ?? candidate.webkitSpeechRecognition ?? null;
}

/**
 * Continuous dictation that appends each final chunk to the composer. The
 * recogniser stops on its own after silence, so it is restarted while the user
 * has not pressed stop (same loop the reference implementation uses).
 */
export function useDictation(opts: {
  lang: string;
  onFinal: (text: string) => void;
  /** When it flips to true the microphone is released (submit started). */
  stop?: boolean;
}) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<DictationError>(null);

  const langRef = useRef(opts.lang);
  const onFinalRef = useRef(opts.onFinal);
  useEffect(() => {
    langRef.current = opts.lang;
  }, [opts.lang]);
  useEffect(() => {
    onFinalRef.current = opts.onFinal;
  }, [opts.onFinal]);

  const wantRef = useRef(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const restartRef = useRef<number | null>(null);
  const beginRef = useRef<() => void>(() => {});

  const release = useCallback(() => {
    if (restartRef.current !== null) {
      window.clearTimeout(restartRef.current);
      restartRef.current = null;
    }
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (recognition) {
      recognition.onstart = null;
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      try {
        recognition.abort();
      } catch {
        /* already stopped */
      }
    }
  }, []);

  const begin = useCallback(() => {
    const Constructor = recognitionConstructor();
    if (!Constructor) {
      setSupported(false);
      return;
    }
    release();
    const recognition = new Constructor();
    recognition.lang = langRef.current;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      setError(null);
      setListening(true);
    };

    recognition.onresult = (event) => {
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (!result?.isFinal) continue;
        const transcript = String(result[0]?.transcript ?? "").trim();
        if (transcript) onFinalRef.current(transcript);
      }
    };

    recognition.onerror = (event) => {
      const code = event.error;
      if (code === "no-speech" || code === "aborted") return;
      if (code === "not-allowed" || code === "service-not-allowed") {
        wantRef.current = false;
        setError("denied");
        setListening(false);
        return;
      }
      if (code === "audio-capture") {
        wantRef.current = false;
        setError("no-mic");
        setListening(false);
        return;
      }
      if (code === "network") {
        wantRef.current = false;
        setError("network");
        setListening(false);
        return;
      }
      if (code === "language-not-supported") {
        // Permanent for this locale: restarting would fail on every loop.
        wantRef.current = false;
        setError("other");
        setListening(false);
        return;
      }
      setError("other");
    };

    recognition.onend = () => {
      recognitionRef.current = null;
      if (!wantRef.current) {
        setListening(false);
        return;
      }
      // The engine ends after a silence pause; restart while the user is
      // still dictating.
      restartRef.current = window.setTimeout(() => {
        if (wantRef.current) beginRef.current();
      }, 300);
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
      setListening(true);
    } catch {
      // `start()` throws if the previous instance is still closing; the
      // onend restart will bring it back.
      setListening(false);
    }
  }, [release]);

  useEffect(() => {
    beginRef.current = begin;
  }, [begin]);

  const start = useCallback(() => {
    if (!recognitionConstructor()) {
      setSupported(false);
      return;
    }
    beginRef.current = begin;
    setError(null);
    wantRef.current = true;
    beginRef.current();
  }, [begin]);

  const stop = useCallback(() => {
    wantRef.current = false;
    release();
    setListening(false);
  }, [release]);

  useEffect(() => {
    let alive = true;
    Promise.resolve().then(() => {
      if (alive) setSupported(Boolean(recognitionConstructor()));
    });
    return () => {
      alive = false;
      wantRef.current = false;
      release();
    };
  }, [release]);

  useEffect(() => {
    if (!opts.stop) return;
    Promise.resolve().then(stop);
  }, [opts.stop, stop]);

  return { supported, listening, error, start, stop, toggle: listening ? stop : start };
}