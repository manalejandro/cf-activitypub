"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Loading } from "@/components/Loading";
import { getToken } from "@/lib/client-api";
import { sameOriginRedirect } from "@/lib/safe-url";
import { SHARE_DRAFT_KEY, shareIntentText, shareIntentVisibility } from "@/lib/share-intent";

/**
 * Mastodon-compatible share intent: an external site links here with the text
 * pre-loaded and the user lands in their own composer.
 *
 * Requires a session (Mastodon's `SharesController` has `authenticate_user!`);
 * anonymous visitors bounce through /login and come back to the same query.
 * The draft is handed to `/home` through sessionStorage — the composer lives
 * there, and duplicating it here would fork 900 lines of posting logic.
 */
export default function SharePage() {
  const router = useRouter();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!getToken()) {
      // sameOriginRedirect is the only way to resolve a redirect target: a
      // crafted `?redirect=` must never send the user off-instance after login.
      const back = sameOriginRedirect(
        `${window.location.pathname}${window.location.search}`,
        window.location.origin,
        "/home"
      );
      router.replace(`/login?redirect=${encodeURIComponent(back)}`);
      return;
    }

    let cancelled = false;
    void (async () => {
      // The account's default privacy is the floor a share link may not cross.
      let defaultPrivacy: string | null = null;
      try {
        const res = await fetch("/api/v1/preferences", { credentials: "include" });
        if (res.ok) {
          const data = (await res.json()) as Record<string, unknown>;
          const value = data["posting:default:visibility"];
          if (typeof value === "string") defaultPrivacy = value;
        }
      } catch {
        // No default readable: Mastodon permits the whole list in that case.
      }
      if (cancelled) return;

      const draft = {
        text: shareIntentText({
          title: params.get("title"),
          text: params.get("text"),
          url: params.get("url"),
        }),
        visibility: shareIntentVisibility(params.get("visibility"), defaultPrivacy),
      };
      try {
        sessionStorage.setItem(SHARE_DRAFT_KEY, JSON.stringify(draft));
      } catch {
        // Storage unavailable (private mode / quota): the composer still opens,
        // just empty — never block the navigation on it.
      }
      router.replace("/home");
    })();

    return () => {
      cancelled = true;
    };
  }, [router]);

  return <Loading />;
}
