"use client";

import { useEffect } from "react";
import { useLocale, LOCALES } from "@/lib/i18n";
import { bestVoiceFor, languageBase, scoreVoice, speechLangForLocale } from "@/lib/speech";
import {
  readSpeechSettings,
  speakText,
  stopSpeaking,
  useSpeechSettings,
  useSpeechSupported,
  useSpeechVoices,
  writeSpeechSettings,
} from "@/lib/speech-client";

/**
 * Voice settings for reading statuses aloud. Voices are installed per device,
 * so the choice lives in localStorage instead of the account preferences.
 */
export function SpeechSettings() {
  const { t, locale } = useLocale();
  const supported = useSpeechSupported();
  const voices = useSpeechVoices();
  const settings = useSpeechSettings();

  const lang = speechLangForLocale(locale);
  const languageName = LOCALES.find((entry) => entry.code === locale)?.name ?? locale;
  const matching = voices
    .filter((voice) => languageBase(voice.lang) === languageBase(lang))
    .slice()
    .sort((a, b) => scoreVoice(b, lang) - scoreVoice(a, lang) || a.name.localeCompare(b.name));
  const selected = matching.some((voice) => voice.voiceURI === settings.voiceURI)
    ? settings.voiceURI
    : "";

  useEffect(() => () => stopSpeaking(), []);

  function testVoice() {
    // `readSpeechSettings` is the source of truth for the persisted choice; the
    // hook value is already in sync through the change event.
    const voice =
      matching.find((candidate) => candidate.voiceURI === readSpeechSettings().voiceURI) ??
      bestVoiceFor(voices, lang);
    speakText("settings-speech-test", t.settings_speech_example, { lang, voice });
  }

  return (
    <div>
      <label style={{ display: "block", fontWeight: 600, fontSize: "0.875rem", marginBottom: "0.375rem" }}>
        {t.settings_speech}
      </label>
      <p style={{ fontSize: "0.75rem", color: "var(--text-muted)", margin: "0 0 0.5rem", lineHeight: 1.45 }}>
        {t.settings_speech_tts_hint}
      </p>

      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          id="speech-tts"
          checked={settings.enabled}
          disabled={!supported}
          onChange={(e) => writeSpeechSettings({ enabled: e.target.checked })}
        />
        <label htmlFor="speech-tts" style={{ fontSize: "0.875rem" }}>{t.settings_speech_tts}</label>
      </div>

      <div style={{ marginTop: "0.75rem" }}>
        <label
          htmlFor="speech-voice"
          style={{ display: "block", fontSize: "0.8rem", fontWeight: 600, marginBottom: "0.25rem" }}
        >
          {t.settings_speech_voice.replace("{language}", languageName)}
        </label>
        <select
          id="speech-voice"
          className="input"
          value={selected}
          disabled={!supported || matching.length === 0}
          onChange={(e) => writeSpeechSettings({ voiceURI: e.target.value })}
          style={{ width: "100%" }}
        >
          <option value="">{t.settings_speech_voice_auto}</option>
          {matching.map((voice) => (
            <option key={voice.voiceURI} value={voice.voiceURI}>
              {voice.name} · {voice.lang}{voice.localService ? "" : " · online"}
            </option>
          ))}
        </select>
        {matching.length === 0 && (
          <p style={{ fontSize: "0.75rem", color: "var(--text-muted)", margin: "0.35rem 0 0" }}>
            {t.settings_speech_no_voices.replace("{language}", languageName)}
          </p>
        )}
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginTop: "0.75rem", flexWrap: "wrap" }}>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={testVoice}
          disabled={!supported}
        >
          {t.settings_speech_test}
        </button>
        <span style={{ fontSize: "0.72rem", color: "var(--text-muted)" }}>
          {t.settings_speech_device_hint}
        </span>
      </div>

      {!supported && (
        <p style={{ fontSize: "0.78rem", color: "var(--text-muted)", margin: "0.5rem 0 0" }}>
          {t.settings_speech_unsupported}
        </p>
      )}
    </div>
  );
}