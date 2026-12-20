"use client";

import { useLocale } from "@/lib/i18n";
import { speechLangForLocale } from "@/lib/speech";
import { useDictation, type DictationError } from "@/lib/speech-client";
import { Icon } from "@/components/Icon";

const VISUALLY_HIDDEN: React.CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
  border: 0,
};

function errorKey(error: DictationError): string | null {
  switch (error) {
    case "denied":
      return "composer_dictation_denied";
    case "no-mic":
      return "composer_dictation_no_mic";
    case "network":
      return "composer_dictation_network";
    case "other":
      return "composer_dictation_error";
    default:
      return null;
  }
}

/**
 * Microphone button shared by every status composer. Dictation appends the
 * recognised text to the composer; sending stays a manual action.
 */
export function DictationButton({
  onTranscript,
  disabled = false,
  stop = false,
  size = "1rem",
}: {
  onTranscript: (text: string) => void;
  disabled?: boolean;
  /** Release the microphone as soon as the composer starts submitting. */
  stop?: boolean;
  size?: string;
}) {
  const { t, locale } = useLocale();
  const { supported, listening, error, toggle } = useDictation({
    lang: speechLangForLocale(locale),
    onFinal: onTranscript,
    stop,
  });

  if (!supported) return null;

  const key = errorKey(error);
  const errorText = key ? (t as unknown as Record<string, string>)[key] : null;
  const label = listening ? t.composer_dictation_stop : t.composer_dictation_start;
  const title = errorText && !listening ? errorText : label;

  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm"
      onClick={toggle}
      disabled={disabled}
      aria-label={label}
      aria-pressed={listening}
      title={title}
      style={{
        fontSize: size,
        padding: "0.3rem 0.5rem",
        gap: "0.3rem",
        background: listening ? "var(--accent-bg)" : undefined,
        color: listening ? "var(--danger)" : undefined,
      }}
    >
      <Icon name="microphone" size={size} color={listening ? "var(--danger)" : undefined} />
      {listening && (
        <span
          aria-hidden="true"
          style={{
            width: 6,
            height: 6,
            borderRadius: "50%",
            background: "var(--danger)",
            display: "inline-block",
          }}
        />
      )}
      <span aria-live="polite" style={VISUALLY_HIDDEN}>
        {listening ? t.composer_dictation_listening : errorText ?? ""}
      </span>
    </button>
  );
}