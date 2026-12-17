import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyTestSchema, resetTestStorage } from "./helpers/db";
import { NextRequest } from "next/server";
import { GET as BOOKMARKS } from "@/app/api/v1/bookmarks/route";
import { GET as FAVOURITES } from "@/app/api/v1/favourites/route";
import { decodeStatusId } from "@/lib/mastodon/statusId";

const db = env.DB;
const BASE = env.INSTANCE_URL ?? "https://local.example.test";
const ME = `${BASE}/users/me`;
const TOKEN = "bookmarks-token";
const AUTHOR = "https://remote.example/users/writer";
const POST = "https://remote.example/users/writer/statuses/1";

beforeAll(async () => {
  await applyTestSchema();
});

beforeEach(async () => {
  await resetTestStorage();
  await db
    .prepare(
      `INSERT INTO actors (id, username, domain, public_key_pem, private_key_pem, is_local, email_verified, discoverable)
       VALUES (?, 'me', ?, 'pub', 'priv', 1, 1, 1)`
    )
    .bind(ME, new URL(BASE).hostname)
    .run();
  await db
    .prepare(
      "INSERT INTO oauth_tokens (id, actor_id, app_id, access_token, scope, created_at) VALUES ('bt1', ?, NULL, ?, 'read write', datetime('now'))"
    )
    .bind(ME, TOKEN)
    .run();
  await db
    .prepare(
      `INSERT INTO actors (id, username, domain, public_key_pem, is_local, display_name, discoverable)
       VALUES (?, 'writer', 'remote.example', 'pub', 0, 'Writer', 1)`
    )
    .bind(AUTHOR)
    .run();
  await db
    .prepare(
      `INSERT INTO objects (id, type, actor_id, content, visibility, published, updated_at, is_local)
       VALUES (?, 'Note', ?, '<p>hola</p>', 'public', '2026-10-01T10:00:00Z', '2026-10-01T10:00:00Z', 0)`
    )
    .bind(POST, AUTHOR)
    .run();
  await db
    .prepare(
      `INSERT INTO attachments (id, object_id, type, url, mime_type)
       VALUES ('att1', ?, 'image', 'https://remote.example/media/a.png', 'image/png')`
    )
    .bind(POST)
    .run();
});

function get(handler: typeof BOOKMARKS): Promise<Response> {
  return handler(
    new NextRequest(`${BASE}/api/v1/${handler === BOOKMARKS ? "bookmarks" : "favourites"}`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
    })
  );
}

type Status = {
  id: string;
  bookmarked: boolean;
  favourited: boolean;
  reblogged: boolean;
  media_attachments: { id: string }[];
};

describe("bookmarks and favourites (batched lookups)", () => {
  it("returns an empty list without a per-id query on empty pages", async () => {
    expect(await (await get(BOOKMARKS)).json()).toEqual([]);
    expect(await (await get(FAVOURITES)).json()).toEqual([]);
  });

  it("serializes a bookmark with its viewer flags and attachments", async () => {
    await db
      .prepare("INSERT INTO bookmarks (id, actor_id, object_id, created_at) VALUES ('bm1', ?, ?, datetime('now'))")
      .bind(ME, POST)
      .run();
    const list = (await (await get(BOOKMARKS)).json()) as Status[];
    expect(list).toHaveLength(1);
    // Status ids are encoded on the wire (Mastodon semantics), not raw IRIs.
    expect(decodeStatusId(list[0].id, new URL(BASE).hostname)).toBe(POST);
    expect(list[0].bookmarked).toBe(true);
    expect(list[0].favourited).toBe(false);
    expect(list[0].reblogged).toBe(false);
    expect(list[0].media_attachments.map((a) => a.id)).toEqual(["att1"]);
  });

  it("serializes a favourite with favourited true and the bookmarked flag from the other table", async () => {
    await db
      .prepare("INSERT INTO likes (id, actor_id, object_id, created_at) VALUES ('lk1', ?, ?, datetime('now'))")
      .bind(ME, POST)
      .run();
    await db
      .prepare("INSERT INTO bookmarks (id, actor_id, object_id, created_at) VALUES ('bm1', ?, ?, datetime('now'))")
      .bind(ME, POST)
      .run();
    const list = (await (await get(FAVOURITES)).json()) as Status[];
    expect(list).toHaveLength(1);
    expect(list[0].favourited).toBe(true);
    expect(list[0].bookmarked).toBe(true);
    expect(list[0].reblogged).toBe(false);
  });
});