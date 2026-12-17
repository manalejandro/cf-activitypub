import { type NextRequest } from "next/server";
import { json, unauthorized } from "@/lib/cf";
import { getAuthenticatedActor } from "@/lib/auth";
import { getObjectsByIds, getActorsByIds, getAttachmentsByObjectIds, getAnnouncedObjectIds, getLastStatusAtMap, getBookmarkedObjectIds, getMutedActorIds, getActorFieldsMap } from "@/lib/db";
import { loadSerializedPolls, serializeStatus } from "@/lib/mastodon/serializers";
import { clampLimit, resolveLimits } from "@/lib/constants";
import { getFilterResultsForStatuses } from "@/lib/mastodon/filters";
import { getStatusAuthorExtras } from "@/lib/mastodon/account-extras";
import { env } from "cloudflare:workers";

export async function GET(request: NextRequest): Promise<Response> {
  const limits = resolveLimits(env as unknown as Record<string, unknown>);
  const domain = new URL(request.url).hostname;

  const actor = await getAuthenticatedActor(request, env.DB);
  if (!actor) return unauthorized();

  const limit = clampLimit(request.nextUrl.searchParams.get("limit"), limits.defaultTimelinePage, limits.maxPageSize);

  const rows = await env.DB
    .prepare("SELECT object_id FROM likes WHERE actor_id = ? ORDER BY created_at DESC LIMIT ?")
    .bind(actor.id, limit)
    .all<{ object_id: string }>();
  const objectIds = rows.results.map((r) => r.object_id);

  // One batched lookup per concern, never a round trip per status (AGENTS).
  const objectMap = await getObjectsByIds(env.DB, objectIds);
  const objs = objectIds.map((oid) => objectMap.get(oid)).filter((o): o is NonNullable<typeof o> => o !== null);
  const ids = objs.map((o) => o.id);
  const authorIds = objs.map((o) => o.actorId);
  const filteredMap = await getFilterResultsForStatuses(env.DB, actor.id, objs);
  const lastStatusAtMap = await getLastStatusAtMap(env.DB, authorIds);
  const bookmarkedIds = await getBookmarkedObjectIds(env.DB, actor.id, ids);
  const mutedIds = new Set(await getMutedActorIds(env.DB, actor.id));
  const authorExtras = await getStatusAuthorExtras(env.DB, authorIds, domain);
  const authorFieldsMap = await getActorFieldsMap(env.DB, authorIds);
  const pollMap = await loadSerializedPolls(env.DB, actor.id, ids);
  const attachmentMap = await getAttachmentsByObjectIds(env.DB, ids);
  const authors = await getActorsByIds(env.DB, authorIds);
  const announcedIds = await getAnnouncedObjectIds(env.DB, actor.id, ids);

  const serialized = objs.map((obj) => {
    const author = authors.get(obj.actorId);
    if (!author) return null;
    return serializeStatus(obj, author, domain, {
      favourited: true,
      reblogged: announcedIds.has(obj.id),
      attachments: attachmentMap.get(obj.id) ?? [],
        poll: pollMap.get(obj.id) ?? null,
        filtered: filteredMap.get(obj.id) ?? [],
        authorLastStatusAt: lastStatusAtMap.get(obj.actorId) ?? null,
        authorSupportsCalls: authorExtras.get(obj.actorId)?.supportsCalls,
        authorMoved: authorExtras.get(obj.actorId)?.moved ?? null,
        bookmarked: bookmarkedIds.has(obj.id),
        muted: mutedIds.has(obj.actorId),
        authorFields: authorFieldsMap.get(obj.actorId) ?? [],
    });
  });

  return json(serialized.filter(Boolean));
}
