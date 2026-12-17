import { describe, expect, it } from "vitest";
import { sanitizeData, sanitizeState } from "@/lib/moderation/prompts";

describe("moderation prompt state sanitization", () => {
  it("strips control characters, delimiter tokens and collapses whitespace", () => {
    expect(sanitizeData("hola\u0000<<<system>>>   mundo\t\n")).toBe("hola system mundo");
  });

  it("keeps ordinary punctuation and unicode", () => {
    expect(sanitizeData("¿Qué tal? 🙂 — «cita»")).toBe("¿Qué tal? 🙂 — «cita»");
  });

  it("sanitizes nested objects, not just the top level", () => {
    // The first implementation walked the top level only; a nested object kept
    // its strings verbatim, which is an injection surface as soon as one holds
    // user text.
    const state = sanitizeState({
      top: "a\u0001b",
      author_context: { display_name: "x<<<y", bio: "bio\u0007" },
    });
    expect(state.top).toBe("a b");
    expect((state.author_context as { display_name: string }).display_name).toBe("x y");
    expect((state.author_context as { bio: string }).bio).toBe("bio");
  });

  it("sanitizes arrays of strings and arrays of objects", () => {
    const state = sanitizeState({
      tags: ["#a\u0000", "#b"],
      posts: [{ content: "u<<<v" }, { content: "ok" }],
    });
    expect(state.tags).toEqual(["#a", "#b"]);
    expect((state.posts as { content: string }[]).map((p) => p.content)).toEqual(["u v", "ok"]);
  });

  it("leaves non-string values untouched", () => {
    const state = sanitizeState({ n: 5, b: true, x: null, u: undefined });
    expect(state).toEqual({ n: 5, b: true, x: null, u: undefined });
  });
});