import { describe, expect, it } from "vitest";
import {
  isShareVisibility,
  parseShareDraft,
  shareIntentText,
  shareIntentVisibility,
} from "@/lib/share-intent";

/**
 * Contract taken from Mastodon's `render_initial_state` (ApplicationHelper):
 *   text: [params[:title], params[:text], params[:url]].compact.join(' ')
 *   permit_visibilities.shift(permit_visibilities.index(default_privacy) + 1)
 */
describe("share intent text", () => {
  it("joins title, text and url with a single space, in that order", () => {
    expect(shareIntentText({ title: "T", text: "B", url: "https://x.test" })).toBe("T B https://x.test");
  });

  it("drops absent params without leaving stray separators", () => {
    expect(shareIntentText({ text: "B" })).toBe("B");
    expect(shareIntentText({ title: "T", url: "https://x.test" })).toBe("T https://x.test");
    expect(shareIntentText({})).toBe("");
  });

  it("keeps a present-but-empty param, as Rails' compact does (nil only)", () => {
    expect(shareIntentText({ title: "", text: "B", url: "" })).toBe(" B ");
  });

  it("does not reorder or deduplicate", () => {
    expect(shareIntentText({ title: "B", text: "B", url: "B" })).toBe("B B B");
  });
});

describe("share intent visibility (the privacy floor)", () => {
  it("honours a request strictly more private than the account default", () => {
    expect(shareIntentVisibility("unlisted", "public")).toBe("unlisted");
    expect(shareIntentVisibility("private", "public")).toBe("private");
    expect(shareIntentVisibility("direct", "unlisted")).toBe("direct");
    expect(shareIntentVisibility("direct", "private")).toBe("direct");
  });

  it("returns null for an equal request, so the composer keeps the default", () => {
    // Mastodon shifts by index(default)+1 and its serializer falls back to
    // `object.visibility || setting_default_privacy`: the equal case lands on
    // the default anyway. Null means "do not override", not "public".
    expect(shareIntentVisibility("public", "public")).toBeNull();
    expect(shareIntentVisibility("unlisted", "unlisted")).toBeNull();
    expect(shareIntentVisibility("private", "private")).toBeNull();
    expect(shareIntentVisibility("direct", "direct")).toBeNull();
  });

  it("refuses to make a post MORE public than the account default", () => {
    // A share link is authored by a third party: this is the whole point.
    expect(shareIntentVisibility("public", "unlisted")).toBeNull();
    expect(shareIntentVisibility("public", "private")).toBeNull();
    expect(shareIntentVisibility("unlisted", "private")).toBeNull();
    expect(shareIntentVisibility("public", "direct")).toBeNull();
    expect(shareIntentVisibility("unlisted", "direct")).toBeNull();
    expect(shareIntentVisibility("private", "direct")).toBeNull();
  });

  it("permits the whole list when there is no usable default", () => {
    for (const v of ["public", "unlisted", "private", "direct"]) {
      expect(shareIntentVisibility(v, null)).toBe(v);
      expect(shareIntentVisibility(v, undefined)).toBe(v);
      expect(shareIntentVisibility(v, "nonsense")).toBe(v);
    }
  });

  it("rejects unknown or absent requests", () => {
    expect(shareIntentVisibility(null, "public")).toBeNull();
    expect(shareIntentVisibility("", "public")).toBeNull();
    expect(shareIntentVisibility("PUBLIC", "public")).toBeNull();
    expect(shareIntentVisibility("followers", "public")).toBeNull();
  });

  it("is case-sensitive and exact", () => {
    expect(isShareVisibility("direct")).toBe(true);
    expect(isShareVisibility("Direct")).toBe(false);
    expect(isShareVisibility(null)).toBe(false);
    expect(isShareVisibility(42)).toBe(false);
  });
});

describe("parseShareDraft", () => {
  it("reads a well-formed draft", () => {
    expect(parseShareDraft(JSON.stringify({ text: "hola", visibility: "unlisted" }))).toEqual({
      text: "hola",
      visibility: "unlisted",
    });
  });

  it("tolerates malformed, stale or hostile storage", () => {
    expect(parseShareDraft(null)).toBeNull();
    expect(parseShareDraft("")).toBeNull();
    expect(parseShareDraft("{not json")).toBeNull();
    expect(parseShareDraft(JSON.stringify({}))).toBeNull();
    expect(parseShareDraft(JSON.stringify({ text: 42, visibility: "public" }))).toEqual({
      text: "",
      visibility: "public",
    });
    // An unknown visibility must never be applied to the composer.
    expect(parseShareDraft(JSON.stringify({ text: "x", visibility: "everyone" }))).toEqual({
      text: "x",
      visibility: null,
    });
  });
});
