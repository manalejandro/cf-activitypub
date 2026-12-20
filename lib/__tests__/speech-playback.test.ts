import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { speakText, stopSpeaking, useActiveSpeechId } from "@/lib/speech-client";

type Utterance = {
  text: string;
  lang: string;
  voice: SpeechSynthesisVoice | null;
  rate: number;
  pitch: number;
  volume: number;
  onend: (() => void) | null;
  onerror: (() => void) | null;
};

class MockUtterance implements Utterance {
  static last: MockUtterance | null = null;
  text: string;
  lang = "";
  voice: SpeechSynthesisVoice | null = null;
  rate = 1;
  pitch = 1;
  volume = 1;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(text: string) {
    this.text = text;
    MockUtterance.last = this;
  }
}

const synth = {
  cancel: vi.fn(),
  speak: vi.fn(),
  getVoices: vi.fn(() => [] as SpeechSynthesisVoice[]),
  addEventListener: vi.fn(),
};

beforeEach(() => {
  synth.cancel.mockClear();
  synth.speak.mockClear();
  MockUtterance.last = null;
  (window as unknown as { speechSynthesis: unknown }).speechSynthesis = synth;
  (window as unknown as { SpeechSynthesisUtterance: unknown }).SpeechSynthesisUtterance = MockUtterance;
});

afterEach(() => {
  stopSpeaking();
  delete (window as unknown as { speechSynthesis?: unknown }).speechSynthesis;
  delete (window as unknown as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance;
});

describe("speakText", () => {
  it("speaks the text with the chosen voice and language", () => {
    const voice = { name: "Mónica", lang: "es-ES", voiceURI: "m", localService: true, default: false } as SpeechSynthesisVoice;
    expect(speakText("s1", "Hola mundo", { lang: "es-ES", voice })).toBe(true);

    expect(synth.speak).toHaveBeenCalledTimes(1);
    expect(MockUtterance.last?.text).toBe("Hola mundo");
    expect(MockUtterance.last?.lang).toBe("es-ES");
    expect(MockUtterance.last?.voice).toBe(voice);
  });

  it("tracks a single active status and clears it when the utterance ends", () => {
    const { result } = renderHook(() => useActiveSpeechId());

    act(() => {
      speakText("s1", "Primero", { lang: "es-ES" });
    });
    expect(result.current).toBe("s1");

    act(() => {
      MockUtterance.last?.onend?.();
    });
    expect(result.current).toBeNull();
  });

  it("cancels the previous utterance when another status starts", () => {
    const { result } = renderHook(() => useActiveSpeechId());

    act(() => {
      speakText("s1", "Primero", { lang: "es-ES" });
    });
    act(() => {
      speakText("s2", "Segundo", { lang: "es-ES" });
    });

    expect(synth.cancel).toHaveBeenCalled();
    expect(result.current).toBe("s2");
  });

  it("ignores empty text and browsers without synthesis", () => {
    expect(speakText("s1", "   ", { lang: "es-ES" })).toBe(false);
    delete (window as unknown as { speechSynthesis?: unknown }).speechSynthesis;
    expect(speakText("s1", "Hola", { lang: "es-ES" })).toBe(false);
  });

  it("stopping clears the active status", () => {
    const { result } = renderHook(() => useActiveSpeechId());
    act(() => {
      speakText("s1", "Primero", { lang: "es-ES" });
    });
    act(() => {
      stopSpeaking();
    });
    expect(result.current).toBeNull();
  });
});