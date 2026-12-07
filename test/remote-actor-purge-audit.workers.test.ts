import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyTestSchema, resetTestDatabase } from "./helpers/db";

beforeAll(async () => {
  await applyTestSchema();
});

import { processInboxActivity } from "@/lib/activitypub/inbox";
import { purgeGoneSignerData } from "@/lib/activitypub/signer-key";

const db = env.DB;
const BASE = "https://local.example.test";
const REMOTE = "https://remote.example/users/alice";

async function seedRemoteActor(): Promise<void> {
  await db
    .prepare(
      `INSERT INTO actors (id, username, domain, public_key_pem, is_local)
       VALUES (?, 'alice', 'remote.example', 'k', 0)`
    )
    .bind(REMOTE)
    .run();
}

async function actorExists(): Promise<boolean> {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM actors WHERE id = ?").bind(REMOTE).first<{ n: number }>();
  return (row?.n ?? 0) > 0;
}

async function lastLog(): Promise<{ action: string; source: string; model: string; target_type: string; details: string } | null> {
  return db
    .prepare(
      `SELECT action, source, model, target_type, details FROM moderation_log
       WHERE target_id = ? ORDER BY rowid DESC LIMIT 1`
    )
    .bind(REMOTE)
    .first<{ action: string; source: string; model: string; target_type: string; details: string }>();
}

beforeEach(async () => {
  await resetTestDatabase();
});

/**
 * Every path that drops a cached remote account must leave a trace. Only the
 * inactivity purge and the admin instance purge used to: an account could
 * vanish through the federation inbox or through a Gone signing key and there
 * was no way to tell afterwards which one took it (a real investigation hit
 * exactly this — the row was gone and nothing recorded why).
 */
describe("auditing remote account purges", () => {
  it("records the inbound Delete{Actor} that wiped a cached account", async () => {
    await seedRemoteActor();

    await processInboxActivity(
      { id: `${REMOTE}#delete`, type: "Delete", actor: REMOTE, object: REMOTE } as never,
      { db, baseUrl: BASE } as never
    );

    expect(await actorExists()).toBe(false);
    const logged = await lastLog();
    expect(logged?.action).toBe("deleted");
    expect(logged?.target_type).toBe("account");
    expect(logged?.details).toContain("remote_delete");
  });

  it("records a cached account dropped because its origin said Gone", async () => {
    await seedRemoteActor();

    const purged = await purgeGoneSignerData(db, { ok: false, reason: "gone", status: 410 } as never, REMOTE);

    expect(purged).toBe(true);
    expect(await actorExists()).toBe(false);
    const logged = await lastLog();
    expect(logged?.action).toBe("deleted");
    expect(logged?.details).toContain("gone_signer");
    expect(logged?.details).toContain("410");
  });

  it("audits nothing when the Gone status is not one we act on", async () => {
    await seedRemoteActor();

    const purged = await purgeGoneSignerData(db, { ok: false, reason: "gone", status: 404 } as never, REMOTE);

    expect(purged).toBe(false);
    expect(await actorExists()).toBe(true);
    const logs = await db.prepare("SELECT COUNT(*) AS n FROM moderation_log").first<{ n: number }>();
    expect(logs?.n).toBe(0);
  });
});
