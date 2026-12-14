/**
 * Mastodon's share intent — `/share?title=…&text=…&url=…&visibility=…`.
 *
 * Mirrors `render_initial_state` in Mastodon's `ApplicationHelper`:
 *
 *   text: [params[:title], params[:text], params[:url]].compact.join(' ')
 *   permit_visibilities.shift(permit_visibilities.index(default_privacy) + 1)
 *   state_params[:visibility] = params[:visibility] if permit_visibilities.include?(…)
 *
 * The privacy floor is the security-relevant half: a share link is authored by
 * a third party, so it must never make a post **more public** than the account's
 * own default. A request for a more public visibility is dropped (null) and the
 * composer falls back to the account default, exactly as Mastodon does.
 *
 * Pure helpers so the contract is testable without a browser; `app/share/page.tsx`
 * is the thin shell that reads the query and hands the draft to `/home`.
 */

/** Ordered least → most private, as in Mastodon's `permit_visibilities`. */
export const SHARE_VISIBILITIES = ["public", "unlisted", "private", "direct"] as const;
export type ShareVisibility = (typeof SHARE_VISIBILITIES)[number];

/**
 * One-shot hand-off from `/share` to the `/home` composer. sessionStorage rather
 * than the URL: a share text can be long, and it should not linger in the
 * address bar or the history after the composer has consumed it.
 */
export const SHARE_DRAFT_KEY = "share-intent-draft";

export interface ShareDraft {
  text: string;
  /** null = the link asked for nothing usable; use the account default. */
  visibility: ShareVisibility | null;
}

export function isShareVisibility(value: unknown): value is ShareVisibility {
  return typeof value === "string" && (SHARE_VISIBILITIES as readonly string[]).includes(value);
}

/**
 * `[title, text, url].compact.join(' ')`. Absent params drop out; a present but
 * empty one is kept (Rails' `compact` removes nil, not ""), so the separator
 * spaces match Mastodon's byte for byte.
 */
export function shareIntentText(params: {
  title?: string | null;
  text?: string | null;
  url?: string | null;
}): string {
  return [params.title, params.text, params.url].filter((part) => part != null).join(" ");
}

/**
 * The requested visibility, or **null meaning "do not override the account
 * default"**. Mirrors Mastodon literally: `permit_visibilities` is shifted by
 * `index(default_privacy) + 1`, so only a request *strictly more private* than
 * the default survives. An equal request returns null and the composer keeps
 * the default — the same effective visibility, since Mastodon's serializer
 * falls back to `object.visibility || setting_default_privacy`.
 *
 * The invariant that matters: a third-party share link can never make a post
 * more public than the account's own default. An unknown/absent default leaves
 * the whole list permitted (Mastodon only shifts when one is present).
 */
export function shareIntentVisibility(
  requested: string | null | undefined,
  defaultPrivacy: string | null | undefined
): ShareVisibility | null {
  if (!isShareVisibility(requested)) return null;
  const floor = isShareVisibility(defaultPrivacy) ? SHARE_VISIBILITIES.indexOf(defaultPrivacy) + 1 : 0;
  return SHARE_VISIBILITIES.indexOf(requested) >= floor ? requested : null;
}

/** Parse a stored draft, tolerating anything malformed (it is same-origin but stale). */
export function parseShareDraft(raw: string | null): ShareDraft | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { text?: unknown; visibility?: unknown };
    const text = typeof parsed.text === "string" ? parsed.text : "";
    const visibility = isShareVisibility(parsed.visibility) ? parsed.visibility : null;
    if (!text && !visibility) return null;
    return { text, visibility };
  } catch {
    return null;
  }
}
