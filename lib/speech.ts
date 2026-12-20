import type { Locale } from "@/lib/i18n";

/**
 * Speech synthesis/recognition helpers.
 *
 * Pure and browser-free where possible so the voice-selection rules can be unit
 * tested: the app locale is a UI code (`es`, `zh-Hans`), while the Web Speech
 * API wants a BCP-47 tag (`es-ES`, `zh-CN`).
 */
export const SPEECH_LANG: Record<Locale, string> = {
  en: "en-US",
  es: "es-ES",
  fr: "fr-FR",
  de: "de-DE",
  it: "it-IT",
  ja: "ja-JP",
  ko: "ko-KR",
  pt: "pt-PT",
  ru: "ru-RU",
  "zh-Hans": "zh-CN",
};

export function speechLangForLocale(locale: string | null | undefined): string {
  if (!locale) return SPEECH_LANG.en;
  return SPEECH_LANG[locale as Locale] ?? locale;
}

/** `es-ES`, `es_ES`, `zh-Hans` → `es`, `es`, `zh`. */
export function languageBase(tag: string | null | undefined): string {
  return String(tag ?? "")
    .toLowerCase()
    .replace(/_/g, "-")
    .split("-")[0];
}

export function sameLanguage(a: string | null | undefined, b: string | null | undefined): boolean {
  const base = languageBase(a);
  return base !== "" && base === languageBase(b);
}

/** Higher is better; -1 means the voice does not speak `lang` at all. */
export function scoreVoice(voice: SpeechSynthesisVoice, lang: string): number {
  const target = lang.toLowerCase().replace(/_/g, "-");
  const voiceLang = voice.lang.toLowerCase().replace(/_/g, "-");
  if (languageBase(voiceLang) !== languageBase(target)) return -1;
  let score = 0;
  if (voiceLang === target) score += 8;
  else if (voiceLang.split("-")[0] === target.split("-")[0]) score += 4;
  if (voice.localService) score += 2;
  if (voice.default) score += 1;
  return score;
}

/** Best installed voice for a language, or null when none matches. */
export function bestVoiceFor(voices: SpeechSynthesisVoice[], lang: string): SpeechSynthesisVoice | null {
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -1;
  for (const voice of voices) {
    const score = scoreVoice(voice, lang);
    if (score > bestScore) {
      best = voice;
      bestScore = score;
    }
  }
  return bestScore >= 0 ? best : null;
}

export interface VoiceChoice {
  voice: SpeechSynthesisVoice | null;
  lang: string;
  /** True when the status language had no installed voice and ours was used. */
  fallback: boolean;
}

/**
 * Voice for one status, following the instance rules:
 *
 *  - a status in our language (or with no declared language) uses the voice we
 *    picked in Settings;
 *  - a status in another language uses a **random** installed voice for that
 *    language;
 *  - if that language has no voice installed, our own voice is used instead.
 */
export function pickStatusVoice(opts: {
  voices: SpeechSynthesisVoice[];
  userLang: string;
  statusLang?: string | null;
  preferredVoiceURI?: string | null;
  random?: () => number;
}): VoiceChoice {
  const random = opts.random ?? Math.random;
  // A stored voice belongs to the locale it was chosen in. If the interface
  // language changed, that voice must not be used for the new language.
  const preferred = opts.preferredVoiceURI
    ? opts.voices.find(
        (voice) =>
          voice.voiceURI === opts.preferredVoiceURI && sameLanguage(voice.lang, opts.userLang)
      ) ?? null
    : null;
  const userVoice = preferred ?? bestVoiceFor(opts.voices, opts.userLang);
  const statusLang = opts.statusLang?.trim() ?? "";

  if (statusLang && !sameLanguage(statusLang, opts.userLang)) {
    const matches = opts.voices.filter((voice) => sameLanguage(voice.lang, statusLang));
    if (matches.length > 0) {
      const index = Math.min(matches.length - 1, Math.max(0, Math.floor(random() * matches.length)));
      const voice = matches[index];
      return { voice, lang: voice.lang, fallback: false };
    }
    return { voice: userVoice, lang: userVoice?.lang ?? opts.userLang, fallback: true };
  }

  return {
    voice: userVoice,
    lang: userVoice?.lang ?? (statusLang || opts.userLang),
    fallback: false,
  };
}

/** Visible text of a status, flattened for the speech synthesiser. */
export function speechTextFromHtml(
  html: string | null | undefined,
  spoiler?: string | null,
  details?: (string | null | undefined)[]
): string {
  const source = String(html ?? "");
  // `textContent` concatenates block boundaries without a separator, so two
  // paragraphs would be read as one word. Turn line breaks and block ends into
  // spaces before parsing.
  const spaced = source
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/(p|div|li|blockquote|h[1-6]|tr)>/gi, " ");
  let text: string;
  if (typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(spaced, "text/html");
    // Custom emoji are <img alt=":shortcode:">; read the shortcode as words,
    // not punctuation soup, and keep media descriptions audible.
    doc.querySelectorAll("img[alt]").forEach((img) => {
      const alt = (img.getAttribute("alt") ?? "").replace(/^:|:$/g, "");
      img.replaceWith(doc.createTextNode(alt ? ` ${alt} ` : " "));
    });
    text = doc.body.textContent ?? "";
  } else {
    text = source.replace(/<[^>]*>/g, " ");
  }
  text = text
    .replace(/:([a-z0-9_+-]+):/gi, " $1 ")
    .replace(/\s+/g, " ")
    .trim();
  const extras = (details ?? []).map((item) => String(item ?? "").replace(/\s+/g, " ").trim()).filter(Boolean);
  return [spoiler?.replace(/\s+/g, " ").trim(), text, ...extras].filter(Boolean).join(". ");
}