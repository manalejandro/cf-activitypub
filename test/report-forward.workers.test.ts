import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestSchema, resetTestStorage } from "./helpers/db";

const mocks = vi.hoisted(() => ({ enqueueDeliveries: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/activitypub/queue", () => ({ enqueueDeliveries: mocks.enqueueDeliveries }));
vi.mock("@/lib/streaming/broadcast", () => ({
  broadcastEvent: vi.fn().mockResolvedValue(undefined),
  broadcastNotificationEvent: vi.fn().mockResolvedValue(undefined),
  broadcastAccountUpdate: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/push", () => ({ deliverPushSafe: vi.fn().mockResolvedValue(undefined) }));
// The Guardian review is not under test here; the AI binding has no local sim.
vi.mock("@/lib/moderation/reportAI", () => ({ evaluateReportWithAI: vi.fn().mockResolvedValue(undefined) }));

import { NextRequest } from "next/server";
import { POST } from "@/app/api/v1/reports/route";
import { encodeStatusId } from "@/lib/mastodon/statusId";

const db = env.DB;
const BASE = env.INSTANCE_URL ?? "https://local.example.test";
const REPORTER = `${BASE}/users/reporter`;
const TOKEN = "report-token";
const TARGET = "https://remote.example/users/spammer";
const POST_IRI = "https://remote.example/users/spammer/statuses/1";

// Accents, an emoji (surrogate pair) and newlines: the exact payload that must
// survive storage AND the forwarded Flag byte for byte.
const COMMENT = "Acentos: administración, gestión, infracción.\nEmoji: 🚨 y más.\nSegunda línea.";

beforeAll(async () => {
  await applyTestSchema();
});

beforeEach(async () => {
  await resetTestStorage();
  mocks.enqueueDeliveries.mockClear();
  await db
    .prepare(
      `INSERT INTO actors (id, username, domain, public_key_pem, private_key_pem, is_local, email_verified)
       VALUES (?, 'reporter', ?, 'pub', 'priv', 1, 1)`
    )
    .bind(REPORTER, new URL(BASE).hostname)
    .run();
  await db
    .prepare(
      "INSERT INTO oauth_tokens (id, actor_id, app_id, access_token, scope, created_at) VALUES ('rt1', ?, NULL, ?, 'read write', datetime('now'))"
    )
    .bind(REPORTER, TOKEN)
    .run();
  await db
    .prepare(
      `INSERT INTO actors (id, username, domain, public_key_pem, is_local, inbox)
       VALUES (?, 'spammer', 'remote.example', 'pub', 0, ?)`
    )
    .bind(TARGET, `${TARGET}/inbox`)
    .run();
  await db
    .prepare(
      `INSERT INTO objects (id, type, actor_id, content, visibility, published, updated_at, is_local)
       VALUES (?, 'Note', ?, '<p>spam</p>', 'public', '2026-10-01T10:00:00Z', '2026-10-01T10:00:00Z', 0)`
    )
    .bind(POST_IRI, TARGET)
    .run();
});

function post(body: Record<string, unknown>): Promise<Response> {
  return POST(
    new NextRequest(`${BASE}/api/v1/reports`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

describe("the forwarded Flag carries the comment and the evidence verbatim", () => {
  it("preserves accents, emoji and newlines in storage and in the Flag content", async () => {
    const res = await post({
      account_id: TARGET,
      category: "spam",
      comment: COMMENT,
      forward: true,
      status_ids: [encodeStatusId(POST_IRI, false)],
    });
    expect(res.status).toBe(200);

    const stored = await db
      .prepare("SELECT comment, forwarded FROM reports ORDER BY created_at DESC LIMIT 1")
      .first<{ comment: string; forwarded: number }>();
    expect(stored?.comment).toBe(COMMENT);
    expect(stored?.forwarded).toBe(1);

    expect(mocks.enqueueDeliveries).toHaveBeenCalledTimes(1);
    const call = mocks.enqueueDeliveries.mock.calls[0] as [unknown, string[], string];
    expect(call[1]).toEqual([`${TARGET}/inbox`]);
    const flag = JSON.parse(call[2]) as { type: string; content: string; object: string[] };
    expect(flag.type).toBe("Flag");
    expect(flag.content).toBe(COMMENT);
    // The account first, then the reported statuses' IRIs — Mastodon's parser
    // splits object into accounts and statuses by resolving each URI.
    expect(flag.object).toEqual([TARGET, POST_IRI]);
  });

  it("rejects an over-long comment instead of slicing it mid-codepoint", async () => {
    const long = "🚨".repeat(4000); // 8000 UTF-16 units, over the cap
    const res = await post({ account_id: TARGET, category: "other", comment: long, forward: false });
    expect(res.status).toBe(422);
    const rows = await db.prepare("SELECT COUNT(*) AS n FROM reports").first<{ n: number }>();
    expect(rows?.n).toBe(0);
    expect(mocks.enqueueDeliveries).not.toHaveBeenCalled();
  });
});
