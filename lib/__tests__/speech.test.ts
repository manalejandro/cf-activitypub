import { beforeEach, describe, expect, it } from "vitest";
import {
  bestVoiceFor,
  languageBase,
  pickStatusVoice,
  speechLangForLocale,
  speechTextFromHtml,
} from "@/lib/speech";
import { readSpeechSettings, writeSpeechSettings } from "@/lib/speech-client";

function voice(name: string, lang: string, opts: { local?: boolean; def?: boolean } = {}): SpeechSynthesisVoice {
  return {
    name,
    lang,
    voiceURI: `${name}:${lang}`,
    localService: opts.local ?? true,
    default: opts.def ?? false,
  } as SpeechSynthesisVoice;
}

const ES_LOCAL = voice("Mónica", "es-ES", { local: true });
const ES_ONLINE = voice("Spanish online", "es-ES", { local: false });
const ES_MX = voice("Paulina", "es-MX");
const EN_US = voice("Samantha", "en-US");
const FR_FR = voice("Amélie", "fr-FR");

describe("speech language mapping", () => {
  it("maps UI locales to BCP-47 tags", () => {
    expect(speechLangForLocale("es")).toBe("es-ES");
    expect(speechLangForLocale("zh-Hans")).toBe("zh-CN");
    expect(speechLangForLocale("unknown")).toBe("unknown");
  });

  it("reduces tags to their base language", () => {
    expect(languageBase("es-ES")).toBe("es");
    expect(languageBase("es_ES")).toBe("es");
    expect(languageBase("zh-Hans")).toBe("zh");
    expect(languageBase("")).toBe("");
  });
});

describe("bestVoiceFor", () => {
  it("prefers an exact match, then local voices", () => {
    expect(bestVoiceFor([ES_ONLINE, ES_LOCAL], "es-ES")).toBe(ES_LOCAL);
    expect(bestVoiceFor([EN_US, ES_MX], "es-ES")).toBe(ES_MX);
  });

  it("returns null when no voice speaks the language", () => {
    expect(bestVoiceFor([EN_US, FR_FR], "es-ES")).toBeNull();
  });
});

describe("pickStatusVoice", () => {
  const all = [ES_LOCAL, ES_ONLINE, ES_MX, EN_US, FR_FR];

  it("uses the configured voice for a status in our language", () => {
    const choice = pickStatusVoice({
      voices: all,
      userLang: "es-ES",
      statusLang: "es",
      preferredVoiceURI: ES_ONLINE.voiceURI,
    });
    expect(choice.voice).toBe(ES_ONLINE);
    expect(choice.fallback).toBe(false);
  });

  it("ignores a stored voice that belongs to another interface language", () => {
    // The user chose a Spanish voice, then switched the UI to English: an
    // English status must not be read by the Spanish voice.
    const choice = pickStatusVoice({
      voices: all,
      userLang: "en-US",
      statusLang: "en",
      preferredVoiceURI: ES_LOCAL.voiceURI,
    });
    expect(choice.voice).toBe(EN_US);
  });

  it("uses a random voice of the status language when it differs", () => {
    const first = pickStatusVoice({
      voices: all,
      userLang: "es-ES",
      statusLang: "fr",
      preferredVoiceURI: ES_LOCAL.voiceURI,
      random: () => 0,
    });
    expect(first.voice).toBe(FR_FR);
    expect(first.lang).toBe("fr-FR");

    const second = pickStatusVoice({
      voices: all,
      userLang: "es-ES",
      statusLang: "fr-FR",
      preferredVoiceURI: ES_LOCAL.voiceURI,
      random: () => 0.99,
    });
    expect(second.voice).toBe(FR_FR);
  });

  it("falls back to our voice when the status language has no installed voice", () => {
    const choice = pickStatusVoice({
      voices: [ES_LOCAL, EN_US],
      userLang: "es-ES",
      statusLang: "de-DE",
      preferredVoiceURI: ES_LOCAL.voiceURI,
    });
    expect(choice.voice).toBe(ES_LOCAL);
    expect(choice.fallback).toBe(true);
    expect(choice.lang).toBe("es-ES");
  });

  it("still speaks with the status language when no voice is installed", () => {
    const choice = pickStatusVoice({ voices: [], userLang: "es-ES", statusLang: "fr-FR" });
    expect(choice.voice).toBeNull();
    expect(choice.lang).toBe("es-ES");
  });
});

describe("speechTextFromHtml", () => {
  it("flattens tags and keeps the visible text", () => {
    expect(speechTextFromHtml("<p>Hola <strong>mundo</strong></p>")).toBe("Hola mundo");
  });

  it("separates paragraphs and line breaks", () => {
    expect(speechTextFromHtml("<p>Hola</p><p>mundo</p>")).toBe("Hola mundo");
    expect(speechTextFromHtml("Hola<br>mundo<br/>otra vez")).toBe("Hola mundo otra vez");
  });

  it("reads custom emoji shortcodes as words and drops the colons", () => {
    expect(speechTextFromHtml(`<p>Hola <img alt=":blobcat:" src="x"></p>`)).toBe("Hola blobcat");
    expect(speechTextFromHtml("<p>Hola :blobcat: mundo</p>")).toBe("Hola blobcat mundo");
  });

  it("prefixes the content warning and appends descriptions and poll options", () => {
    expect(
      speechTextFromHtml("<p>Texto</p>", "Spoiler", ["Una foto", "Opción A", null])
    ).toBe("Spoiler. Texto. Una foto. Opción A");
  });

  it("collapses whitespace and ignores empty input", () => {
    expect(speechTextFromHtml("<p>  </p>")).toBe("");
    expect(speechTextFromHtml(null, null, [null, ""])).toBe("");
  });
});

describe("speech settings", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("is enabled by default with automatic voice", () => {
    expect(readSpeechSettings()).toEqual({ enabled: true, voiceURI: "" });
  });

  it("persists the toggle and the chosen voice", () => {
    writeSpeechSettings({ enabled: false, voiceURI: "Mónica:es-ES" });
    expect(readSpeechSettings()).toEqual({ enabled: false, voiceURI: "Mónica:es-ES" });
    expect(localStorage.getItem("speech:tts-enabled")).toBe("0");
    expect(localStorage.getItem("speech:voice")).toBe("Mónica:es-ES");
  });
});