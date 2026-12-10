import { beforeAll, describe, it, expect, beforeEach } from "vitest";
import { env } from "cloudflare:workers";
import { applyTestSchema, resetTestDatabase } from "./helpers/db";

beforeAll(async () => {
  await applyTestSchema();
});
import { detectSpamDomains } from "@/lib/moderation/cycle";
import { blockDomain as guardianBlockDomain } from "@/lib/moderation/actions";
import { NextRequest } from "next/server";
import { POST as BLOCK_DOMAIN, DELETE as UNBLOCK_DOMAIN } from "@/app/api/v1/domain_blocks/route";
import { DELETE as ADMIN_UNBLOCK_DOMAIN } from "@/app/api/v1/admin/domain_blocks/route";

const db = env.DB;

const daysAgoIso = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

beforeEach(async () => {
  await resetTestDatabase();
});

function insertActor(id: string, username: string, domain: string, suspended = 0) {
  return db
    .prepare(
      `INSERT INTO actors (id, username, domain, public_key_pem, is_local, suspended)
     VALUES (?, ?, ?, 'pem', 0, ?)`
    )
    .bind(id, username, domain, suspended ? 1 : 0);
}

/** D1 batches in chunks: 12k single round-trips blow the 5 s test timeout. */
async function insertActors(statements: ReturnType<typeof insertActor>[]): Promise<void> {
  for (let i = 0; i < statements.length; i += 500) {
    await db.batch(statements.slice(i, i + 500));
  }
}

/**
 * Regression test for the 2026-08-16 incident: the old `HAVING c >= 3` absolute
 * threshold made the Guardian block whole large instances (mastodon.social was
 * suspended — 11,547 collateral accounts — for just 3 real spammers). The fixed
 * rule requires BOTH an absolute count (>= 3) AND that the spammers make up
 * >= 50% of the domain's cached accounts.
 */
describe("detectSpamDomains proportional threshold", () => {
  it("does NOT block a large legitimate domain with a handful of spammers", async () => {
    // 12,000 cached mastodon.social accounts, only 3 suspended.
    await insertActors(
      Array.from({ length: 12000 }, (_, i) =>
        insertActor(`https://mastodon.social/users/u${i}`, `u${i}`, "mastodon.social", i < 3 ? 1 : 0)
      )
    );

    await detectSpamDomains({ DB: db, INSTANCE_URL: "https://cf-ap.example" } as never);

    const blocks = (await db.prepare("SELECT domain FROM domain_blocks").all<{ domain: string }>()).results;
    expect(blocks).toEqual([]);
  });

  it("blocks a small domain where the majority of cached accounts are spammers", async () => {
    await insertActors([
      insertActor("https://spam.example/users/a", "a", "spam.example", 1),
      insertActor("https://spam.example/users/b", "b", "spam.example", 1),
      insertActor("https://spam.example/users/c", "c", "spam.example", 1),
      insertActor("https://spam.example/users/d", "d", "spam.example", 0),
    ]);

    await detectSpamDomains({ DB: db, INSTANCE_URL: "https://cf-ap.example" } as never);

    const blocks = (await db.prepare("SELECT domain FROM domain_blocks").all<{ domain: string }>()).results;
    expect(blocks.map((b) => b.domain)).toContain("spam.example");
  });

  it("does NOT block a domain with 3 spammers out of a larger pool (below 50%)", async () => {
    await insertActors(
      Array.from({ length: 10 }, (_, i) => insertActor(`https://mixed.example/users/u${i}`, `u${i}`, "mixed.example", i < 3 ? 1 : 0))
    );
    await detectSpamDomains({ DB: db, INSTANCE_URL: "https://cf-ap.example" } as never);
    const blocks = (await db.prepare("SELECT domain FROM domain_blocks").all<{ domain: string }>()).results;
    expect(blocks).toEqual([]);
  });

  it("never blocks the instance's own domain", async () => {
    await insertActors([
      insertActor("https://cf-ap.example/users/a", "a", "cf-ap.example", 1),
      insertActor("https://cf-ap.example/users/b", "b", "cf-ap.example", 1),
      insertActor("https://cf-ap.example/users/c", "c", "cf-ap.example", 1),
    ]);

    await detectSpamDomains({ DB: db, INSTANCE_URL: "https://cf-ap.example" } as never);

    const blocks = (await db.prepare("SELECT domain FROM domain_blocks").all<{ domain: string }>()).results;
    expect(blocks).toEqual([]);
  });

  it("does not re-block an already blocked domain", async () => {
    db.prepare(
      `INSERT INTO actors (id, username, domain, public_key_pem, is_local)
       VALUES ('https://cf-ap.example/users/guardian', 'guardian', 'cf-ap.example', 'pem', 1)`
    ).run();
    db.prepare("INSERT INTO domain_blocks (id, actor_id, domain) VALUES ('b1', 'https://cf-ap.example/users/guardian', 'already.example')").run();
    insertActor("https://already.example/users/a", "a", "already.example", 1);
    insertActor("https://already.example/users/b", "b", "already.example", 1);
    insertActor("https://already.example/users/c", "c", "already.example", 1);

    await detectSpamDomains({ DB: db, INSTANCE_URL: "https://cf-ap.example" } as never);

    const count = await db.prepare("SELECT COUNT(*) AS c FROM domain_blocks WHERE domain = 'already.example'").first<{ c: number }>();
    expect(count?.c ?? 0).toBe(1);
  });
});

describe("the user's own domain blocks (POST/DELETE /api/v1/domain_blocks)", () => {
  // The workers project runs in mode "test" with no deployment vars, so pin a
  // valid instance URL: the own-domain guard compares against getDomain(env),
  // and `normalizeDomain` rejects a dot-less host like "localhost".
  const BASE = "https://cf-ap.example";
  const LOCAL_DOMAIN = new URL(BASE).hostname;
  const ME = `${BASE}/users/blocker`;
  const TOKEN = "block-token";

  beforeEach(async () => {
    (env as unknown as Record<string, string>).INSTANCE_URL = BASE;
    await db
      .prepare(
        `INSERT INTO actors (id, username, domain, public_key_pem, private_key_pem, is_local, email_verified)
         VALUES (?, 'blocker', ?, 'pem', 'priv', 1, 1)`
      )
      .bind(ME, LOCAL_DOMAIN)
      .run();
    await db
      .prepare(
        "INSERT INTO oauth_tokens (id, actor_id, app_id, access_token, scope, created_at) VALUES ('bt1', ?, NULL, ?, 'read write', datetime('now'))"
      )
      .bind(ME, TOKEN)
      .run();
  });

  function block(domain: string): Promise<Response> {
    return BLOCK_DOMAIN(
      new NextRequest(`${BASE}/api/v1/domain_blocks`, {
        method: "POST",
        headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ domain }),
      })
    );
  }

  async function storedDomains(): Promise<string[]> {
    const rows = await db.prepare("SELECT domain FROM domain_blocks ORDER BY domain").all<{ domain: string }>();
    return rows.results.map((r) => r.domain);
  }

  it("refuses to block our own instance, however it is spelled", async () => {
    for (const shape of [LOCAL_DOMAIN, `https://${LOCAL_DOMAIN}/`, LOCAL_DOMAIN.toUpperCase()]) {
      const res = await block(shape);
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error_code?: string }).error_code).toBe("domain_block_error_own_instance");
    }
    // Every "may this account reach me" gate consults `domain_blocks`, so
    // blocking our own domain would hide all local accounts from this caller
    // with nothing on screen to explain why. `blockDomain`, the Guardian's
    // instance-wide variant, has always refused this case.
    expect(await storedDomains()).toEqual([]);
  });

  it("normalizes what it stores, so the block can be removed again", async () => {
    expect((await block("HTTPS://Spam.Example/some/path?a=1")).status).toBe(200);
    expect(await storedDomains()).toEqual(["spam.example"]);

    const removed = await UNBLOCK_DOMAIN(
      new NextRequest(`${BASE}/api/v1/domain_blocks?domain=${encodeURIComponent("https://spam.example/")}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${TOKEN}` },
      })
    );
    expect(removed.status).toBe(200);
    expect(await storedDomains()).toEqual([]);
  });

  it("rejects something that is not a domain", async () => {
    const res = await block("not a domain");
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error_code?: string }).error_code).toBe("domain_block_error_invalid");
    expect(await storedDomains()).toEqual([]);
  });
});

describe("a Guardian domain block (blockDomain)", () => {
  const INSTANCE_DOMAIN = "cf-ap.example";

  function guardianEnv() {
    return { DB: db, INSTANCE_URL: `https://${INSTANCE_DOMAIN}` } as never;
  }

  it("registers instance-wide and marks its suspensions as its own", async () => {
    await insertActors([
      insertActor("https://spam.example/users/a", "a", "spam.example", 0),
      insertActor("https://spam.example/users/b", "b", "spam.example", 0),
    ]);

    const result = await guardianBlockDomain(guardianEnv(), {
      domain: "spam.example",
      instanceDomain: INSTANCE_DOMAIN,
      reason: "Oleada de spam.",
      source: "heuristic",
      model: "heuristic",
    });
    expect(result.applied).toBe(true);

    // The Guardian's own `domain_blocks` row is viewer-scoped, so on its own it
    // filtered nothing: accounts arriving from the domain AFTER the block were
    // served normally, and no admin surface listed or removed it. The
    // instance-wide row is what makes the block stick and makes it reversible.
    const instanceBlocks = (
      await db.prepare("SELECT domain, severity FROM instance_domain_blocks").all<{ domain: string; severity: string }>()
    ).results;
    expect(instanceBlocks).toEqual([{ domain: "spam.example", severity: "suspend" }]);

    // A distinct origin, so the inactivity purge does not read a visibility
    // policy as a per-account abuse verdict and delete the accounts.
    const rows = (
      await db
        .prepare("SELECT username, suspended, suspension_origin FROM actors WHERE domain = 'spam.example' ORDER BY username")
        .all<{ username: string; suspended: number; suspension_origin: string | null }>()
    ).results;
    expect(rows).toEqual([
      { username: "a", suspended: 1, suspension_origin: "domain" },
      { username: "b", suspended: 1, suspension_origin: "domain" },
    ]);
  });
});

describe("removing a domain block (DELETE /api/v1/admin/domain_blocks)", () => {
  // The workers project runs in mode "test" with no deployment vars, so pin a
  // valid instance URL: the own-domain guard compares against getDomain(env),
  // and `normalizeDomain` rejects a dot-less host like "localhost".
  const BASE = "https://cf-ap.example";
  const LOCAL_DOMAIN = new URL(BASE).hostname;
  const ADMIN = `${BASE}/users/root`;
  const GUARDIAN = `${BASE}/users/guardian`;
  const USER = `${BASE}/users/blocker`;
  const TOKEN = "admin-token";

  beforeEach(async () => {
    (env as unknown as Record<string, string>).INSTANCE_URL = BASE;
    const insert = db.prepare(
      `INSERT INTO actors (id, username, domain, public_key_pem, private_key_pem, is_local, email_verified, role, reserved)
       VALUES (?, ?, ?, 'pem', 'priv', 1, 1, ?, ?)`
    );
    await insert.bind(ADMIN, "root", LOCAL_DOMAIN, "admin", 0).run();
    await insert.bind(GUARDIAN, "guardian", LOCAL_DOMAIN, "admin", 1).run();
    await insert.bind(USER, "blocker", LOCAL_DOMAIN, "user", 0).run();
    await db
      .prepare(
        "INSERT INTO oauth_tokens (id, actor_id, app_id, access_token, scope, created_at) VALUES ('at1', ?, NULL, ?, 'read write', datetime('now'))"
      )
      .bind(ADMIN, TOKEN)
      .run();

    // A blocked domain, in both tables, plus a suspended account per origin.
    await db
      .prepare(
        `INSERT INTO instance_domain_blocks (domain, severity, reject_media, reject_reports, created_at)
         VALUES ('spam.example', 'suspend', 1, 1, datetime('now'))`
      )
      .run();
    const blockRow = db.prepare("INSERT INTO domain_blocks (id, actor_id, domain) VALUES (?, ?, 'spam.example')");
    await blockRow.bind("guardian-block", GUARDIAN).run();
    await blockRow.bind("user-block", USER).run();

    const remote = db.prepare(
      `INSERT INTO actors (id, username, domain, public_key_pem, is_local, suspended, suspension_origin, suspended_at)
       VALUES (?, ?, ?, 'pem', 0, ?, ?, ?)`
    );
    await remote.bind("https://spam.example/users/wave", "wave", "spam.example", 1, "domain", daysAgoIso(40)).run();
    await remote.bind("https://spam.example/users/abuser", "abuser", "spam.example", 1, "local", daysAgoIso(40)).run();
    await remote.bind("https://spam.example/users/bystander", "bystander", "spam.example", 0, null, null).run();
    await remote.bind("https://other.example/users/wave", "wave", "other.example", 1, "domain", daysAgoIso(40)).run();
  });

  function remove(domain: string): Promise<Response> {
    return ADMIN_UNBLOCK_DOMAIN(
      new NextRequest(`${BASE}/api/v1/admin/domain_blocks?domain=${encodeURIComponent(domain)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${TOKEN}` },
      })
    );
  }

  async function actorState(id: string) {
    return db
      .prepare("SELECT suspended, suspension_origin, suspension_lifted_at FROM actors WHERE id = ?")
      .bind(id)
      .first<{ suspended: number; suspension_origin: string | null; suspension_lifted_at: string | null }>();
  }

  it("brings back the accounts the block suspended, and only those", async () => {
    const res = await remove("spam.example");
    expect(res.status).toBe(200);

    // Without this, removing the block left every account it had suspended
    // behind: `suspended = 1` with an origin no remote lift could ever clear,
    // and the inactivity purge would delete them a month later.
    const wave = await actorState("https://spam.example/users/wave");
    expect(wave?.suspended).toBe(0);
    expect(wave?.suspension_origin).toBeNull();
    expect(wave?.suspension_lifted_at).not.toBeNull();

    // A per-account abuse verdict is not the domain block's to lift.
    const abuser = await actorState("https://spam.example/users/abuser");
    expect(abuser?.suspended).toBe(1);
    expect(abuser?.suspension_origin).toBe("local");

    // Another domain's accounts are untouched.
    const other = await actorState("https://other.example/users/wave");
    expect(other?.suspended).toBe(1);
    expect(other?.suspension_origin).toBe("domain");

    const instanceBlocks = await db.prepare("SELECT COUNT(*) AS n FROM instance_domain_blocks").first<{ n: number }>();
    expect(instanceBlocks?.n).toBe(0);
    // The Guardian's registry row goes, so a new wave can be blocked again;
    // a user's personal block is theirs to keep.
    const left = (await db.prepare("SELECT id FROM domain_blocks ORDER BY id").all<{ id: string }>()).results;
    expect(left.map((r) => r.id)).toEqual(["user-block"]);

    const logged = await db
      .prepare("SELECT action, target_id, details FROM moderation_log WHERE target_type = 'domain' ORDER BY rowid DESC LIMIT 1")
      .first<{ action: string; target_id: string | null; details: string }>();
    expect(logged?.action).toBe("unblocked");
    expect(logged?.target_id).toBe("spam.example");
    expect(logged?.details).toContain('"restored":1');
  });
});