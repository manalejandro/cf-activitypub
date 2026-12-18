import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyTestSchema, resetTestStorage } from "./helpers/db";
import { NextRequest } from "next/server";
import { GET as E2EE } from "@/app/api/v1/e2ee/route";

const db = env.DB;
const BASE = env.INSTANCE_URL ?? "https://local.example.test";
const ME = `${BASE}/users/me`;
const TOKEN = "e2ee-token";
const SENDER = "https://remote.example/users/writer";

beforeAll(async () => {
  await applyTestSchema();
});

beforeEach(async () => {
  await resetTestStorage();
  await db
    .prepare(
      `INSERT INTO actors (id, username, domain, display_name, public_key_pem, private_key_pem, is_local, email_verified, role)
       VALUES (?, 'me', ?, 'Me', 'pub', 'priv', 1, 1, 'admin')`
    )
    .bind(ME, new URL(BASE).hostname)
    .run();
  await db
    .prepare(
      "INSERT INTO oauth_tokens (id, actor_id, app_id, access_token, scope, created_at) VALUES ('e2ee-t1', ?, NULL, ?, 'read write', datetime('now'))"
    )
    .bind(ME, TOKEN)
    .run();
  await db
    .prepare(
      `INSERT INTO actors (id, username, domain, display_name, public_key_pem, is_local)
       VALUES (?, 'writer', 'remote.example', 'Sender', 'pub', 0)`
    )
    .bind(SENDER)
    .run();
});

function get() {
  return E2EE(
    new NextRequest(`${BASE}/api/v1/e2ee`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    })
  );
}

describe("GET /api/v1/e2ee", () => {
  it("returns the caller's role so the sidebar keeps the staff sections", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json() as { me: { roles: { name: string }[] } };
    expect(body.me.roles).toEqual([{ name: "admin" }]);
  });

  it("reports no roles for a regular account", async () => {
    await db.prepare("UPDATE actors SET role = 'user' WHERE id = ?").bind(ME).run();
    const res = await get();
    const body = await res.json() as { me: { roles: { name: string }[] } };
    expect(body.me.roles).toEqual([]);
  });

  it("resolves sender display info for every message", async () => {
    for (const [id, published] of [
      ["m1", "2026-12-01T10:00:00.000Z"],
      ["m2", "2026-12-01T09:00:00.000Z"],
    ] as const) {
      await db
        .prepare(
          `INSERT INTO mls_messages (id, type, actor_id, recipient_id, content, published)
           VALUES (?, 'PrivateMessage', ?, ?, 'cipher', ?)`
        )
        .bind(id, SENDER, ME, published)
        .run();
    }
    const res = await get();
    const body = await res.json() as { messages: { sender: { displayName: string; acct: string } }[] };
    expect(body.messages).toHaveLength(2);
    for (const message of body.messages) {
      expect(message.sender.displayName).toBe("Sender");
      expect(message.sender.acct).toBe("writer@remote.example");
    }
  });
});