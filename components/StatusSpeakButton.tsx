"use client";

import { useLocale } from "@/lib/i18n";
import { pickStatusVoice, speechLangForLocale, speechTextFromHtml } from "@/lib/speech";
import {
  getSpeechVoicesCached,
  speakText,
  stopSpeaking,
  useActiveSpeechId,
  useSpeechSettings,
  useSpeechSupported,
} from "@/lib/speech-client";
import { Icon } from "./Icon";
import type { Status } from "./StatusCard";

/**
 * "Read this status" action. The outer gate keeps the playback subscription
 * (`useActiveSpeechId`) off the dozens of cards that render no button; only
 * visible buttons re-render when playback starts or stops.
 */
export function StatusSpeakButton({ status }: { status: Status }) {
  const supported = useSpeechSupported();
  const settings = useSpeechSettings();
  const canSpeak = Boolean(
    status.content?.trim() ||
      status.spoiler_text?.trim() ||
      status.media_attachments.some((attachment) => attachment.description?.trim()) ||
      (status.poll?.options.length ?? 0) > 0
  );

  if (!supported || !settings.enabled || !canSpeak) return null;
  return <ActiveSpeakButton status={status} voiceURI={settings.voiceURI} />;
}

function ActiveSpeakButton({ status, voiceURI }: { status: Status; voiceURI: string }) {
  const { t, locale } = useLocale();
  const activeId = useActiveSpeechId();
  const speaking = activeId === status.id;

  function handleSpeak() {
    if (speaking) {
      stopSpeaking();
      return;
    }
    const text = speechTextFromHtml(status.content, status.spoiler_text, [
      ...status.media_attachments.map((attachment) => attachment.description),
      ...(status.poll?.options.map((option) => option.title) ?? []),
    ]);
    if (!text) return;
    const choice = pickStatusVoice({
      voices: getSpeechVoicesCached(),
      userLang: speechLangForLocale(locale),
      statusLang: status.language,
      preferredVoiceURI: voiceURI,
    });
    speakText(status.id, text, { lang: choice.lang, voice: choice.voice });
  }

  return (
    <button
      className="btn btn-ghost btn-sm"
      style={{
        padding: "0.2rem 0.4rem",
        gap: "0.35rem",
        color: speaking ? "var(--accent)" : "var(--text-muted)",
        background: speaking ? "var(--accent-bg)" : undefined,
        borderRadius: "var(--radius-sm)",
      }}
      onClick={handleSpeak}
      title={speaking ? t.status_listen_stop : t.status_listen}
      aria-label={speaking ? t.status_listen_stop : t.status_listen}
      aria-pressed={speaking}
    >
      <Icon name={speaking ? "stop" : "volume-up"} />
    </button>
  );
}