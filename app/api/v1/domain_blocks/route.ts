import { type NextRequest } from "next/server";
import { json, unauthorized, getDomain } from "@/lib/cf";
import { getDomainBlocks, createDomainBlock, deleteDomainBlock, getInstanceDomainBlocks } from "@/lib/db";
import { normalizeDomain } from "@/lib/activitypub/instances";
import { getAuthenticatedActor } from "@/lib/auth";
import { generateId } from "@/lib/activitypub/utils";
import { env } from "cloudflare:workers";

// GET /api/v1/domain_blocks — the user's own blocks plus the instance-wide
// domain blocks (so clients see every domain this instance rejects).
export async function GET(request: NextRequest): Promise<Response> {
  const actor = await getAuthenticatedActor(request, env.DB);
  if (!actor) return unauthorized();

  const [domains, instanceBlocks] = await Promise.all([
    getDomainBlocks(env.DB, actor.id),
    getInstanceDomainBlocks(env.DB),
  ]);

  const merged = new Set<string>([...domains, ...instanceBlocks.map((b) => b.domain)]);
  return json([...merged]);
}

// POST /api/v1/domain_blocks  (body: { domain: string })
export async function POST(request: NextRequest): Promise<Response> {
  const actor = await getAuthenticatedActor(request, env.DB);
  if (!actor) return unauthorized();

  let raw: string | undefined;
  try {
    raw = ((await request.json()) as { domain?: string }).domain;
  } catch {
    return json({ error: "domain is required", error_code: "domain_block_error_invalid" }, 422);
  }
  // The same normalizer the admin route uses: a scheme, a path, a port or a
  // trailing dot would otherwise be stored verbatim, never match an
  // `actors.domain`, and silently do nothing — while still slipping past the
  // own-instance guard below.
  const domain = normalizeDomain(raw);
  if (!domain) {
    return json({ error: "domain is required", error_code: "domain_block_error_invalid" }, 422);
  }
  // Blocking our own domain would hide every local account from this caller —
  // home timeline, mentions and the call policy all consult `domain_blocks` —
  // with nothing on screen to explain why. `blockDomain`, the Guardian's
  // instance-wide variant, has always refused this case.
  if (domain === getDomain(env).toLowerCase()) {
    return json(
      { error: "You cannot block your own instance.", error_code: "domain_block_error_own_instance" },
      422
    );
  }

  await createDomainBlock(env.DB, generateId(), actor.id, domain);
  return json({}, 200);
}

// DELETE /api/v1/domain_blocks  (body or query: { domain: string })
export async function DELETE(request: NextRequest): Promise<Response> {
  const actor = await getAuthenticatedActor(request, env.DB);
  if (!actor) return unauthorized();

  const url = new URL(request.url);
  let raw = url.searchParams.get("domain") ?? undefined;
  if (!raw) {
    try {
      raw = ((await request.json()) as { domain?: string }).domain;
    } catch { /* no body */ }
  }
  // Normalized exactly like POST: otherwise a block stored from a URL-shaped
  // string could never be removed again.
  const domain = normalizeDomain(raw);
  if (!domain) return json({ error: "domain is required", error_code: "domain_block_error_invalid" }, 422);

  await deleteDomainBlock(env.DB, actor.id, domain);
  return json({}, 200);
}
