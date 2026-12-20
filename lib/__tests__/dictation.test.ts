import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDictation } from "@/lib/speech-client";

type ResultEvent = {
  resultIndex: number;
  results: { length: number; [index: number]: { isFinal: boolean; 0: { transcript: string } } };
};

class MockRecognition {
  static last: MockRecognition | null = null;
  static startError: Error | null = null;

  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  onstart: (() => void) | null = null;
  onresult: ((event: ResultEvent) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = 0;
  aborted = 0;

  constructor() {
    MockRecognition.last = this;
  }

  start() {
    this.started += 1;
    if (MockRecognition.startError) throw MockRecognition.startError;
    this.onstart?.();
  }

  stop() {}

  abort() {
    this.aborted += 1;
    this.onend?.();
  }
}

function install(Recognition: unknown = MockRecognition) {
  (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition = Recognition;
}

function uninstall() {
  delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
  delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition;
}

beforeEach(() => {
  MockRecognition.last = null;
  MockRecognition.startError = null;
  install();
});

afterEach(() => {
  uninstall();
  vi.restoreAllMocks();
});

describe("useDictation", () => {
  it("reports support and starts/stops the recogniser", async () => {
    const onFinal = vi.fn();
    const { result } = renderHook(() => useDictation({ lang: "es-ES", onFinal }));

    await waitFor(() => expect(result.current.supported).toBe(true));

    act(() => result.current.start());
    expect(MockRecognition.last?.started).toBe(1);
    expect(result.current.listening).toBe(true);

    act(() => result.current.stop());
    expect(result.current.listening).toBe(false);
    expect(MockRecognition.last?.aborted).toBe(1);
  });

  it("appends every final chunk (interim results are ignored)", async () => {
    const onFinal = vi.fn();
    const { result } = renderHook(() => useDictation({ lang: "es-ES", onFinal }));
    await waitFor(() => expect(result.current.supported).toBe(true));

    act(() => result.current.start());
    const recognition = MockRecognition.last!;

    act(() => {
      recognition.onresult?.({
        resultIndex: 0,
        results: { length: 1, 0: { isFinal: false, 0: { transcript: "hola" } } },
      });
      recognition.onresult?.({
        resultIndex: 0,
        results: { length: 1, 0: { isFinal: true, 0: { transcript: "hola mundo" } } },
      });
    });

    expect(onFinal).toHaveBeenCalledTimes(1);
    expect(onFinal).toHaveBeenCalledWith("hola mundo");
  });

  it("maps a denied microphone to an error and stops", async () => {
    const { result } = renderHook(() => useDictation({ lang: "es-ES", onFinal: vi.fn() }));
    await waitFor(() => expect(result.current.supported).toBe(true));

    act(() => result.current.start());
    act(() => MockRecognition.last?.onerror?.({ error: "not-allowed" }));

    expect(result.current.error).toBe("denied");
    expect(result.current.listening).toBe(false);
  });

  it("releases the microphone when the stop prop flips (submit)", async () => {
    const { result, rerender } = renderHook(
      ({ stop }) => useDictation({ lang: "es-ES", onFinal: vi.fn(), stop }),
      { initialProps: { stop: false } }
    );
    await waitFor(() => expect(result.current.supported).toBe(true));

    act(() => result.current.start());
    const recognition = MockRecognition.last!;
    rerender({ stop: true });

    await waitFor(() => expect(result.current.listening).toBe(false));
    expect(recognition.aborted).toBe(1);
  });

  it("reports no support when the browser lacks the API", async () => {
    uninstall();
    const { result } = renderHook(() => useDictation({ lang: "es-ES", onFinal: vi.fn() }));
    await waitFor(() => expect(result.current.supported).toBe(false));
  });
});