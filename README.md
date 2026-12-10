# CF ActivityPub

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Version](https://img.shields.io/github/v/tag/manalejandro/cf-activitypub-next?label=version)](https://github.com/manalejandro/cf-activitypub-next/releases)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/manalejandro/cf-activitypub-next/pulls)

> A Mastodon-compatible ActivityPub server built for the edge — powered by Cloudflare Workers, D1, and the open web.

## Overview

**CF ActivityPub** is a fully functional social server implementing the [ActivityPub](https://www.w3.org/TR/activitypub/) protocol with [Mastodon REST API](https://docs.joinmastodon.org/api/) compatibility. It runs entirely on [Cloudflare Workers](https://workers.cloudflare.com/) — no traditional servers, no Docker.

- **Zero cold starts** — Cloudflare's V8 isolate model starts instantly in 300+ edge locations
- **Mastodon client compatible** — works with Ivory, Elk, Tusky, Megalodon, and any Mastodon app
- **Federated** — follows, boosts, likes and mentions across the fediverse
- **Cryptographically secure** — HTTP Signatures via Web Crypto API
- **Web Push notifications** — native push to mobile/desktop via VAPID + AES-128-GCM
- **AI-powered** — automatic image alt-text via Workers AI (LLaVA)
- **AI moderation (Guardian)** — a fully autonomous moderator keeps the instance safe from spam and toxicity, with a complete audit trail
- **Account expiration** — inactive accounts are warned by email and removed automatically (configurable window, on by default at 12 months)
- **Fully open source** — MIT licensed

## Architecture

| Layer | Technology |
|---|---|
| Runtime | Cloudflare Workers |
| Framework | Next.js 16 App Router via vinext + @vinext/cloudflare (Vite) |
| Database | Cloudflare D1 (SQLite) |
| Cache / Sessions | Cloudflare KV |
| Media storage | Cloudflare R2 |
| Async delivery | Cloudflare Queues |
| Realtime streaming | Cloudflare Durable Objects (TimelineStreamDO) |
| WebRTC signaling | Cloudflare Durable Objects (CallSignalingDO) |
| WebRTC ICE | Cloudflare STUN + optional Cloudflare Calls TURN |
| AI inference | Cloudflare Workers AI (LLaVA for media descriptions; clef-flash + clef decisions + BGE-M3 embeddings for moderation) |
| Semantic memory | Cloudflare Vectorize (moderation abuse memory + RAG precedent) |
| Email | Cloudflare Email Workers (via `send_email` binding) |
| Crypto | Web Crypto API (RSASSA-PKCS1-v1_5 + PBKDF2 + ECDH + AES-128-GCM) |
| Styling | Tailwind CSS v4 |

## Environment variables

### Secrets (`cf workers secrets update`)

```bash
# Cloudflare Turnstile (bot protection for registration)
cf workers secrets update TURNSTILE_SECRET --worker cf-ap

# Cloudflare Calls TURN (optional — for WebRTC relay behind symmetric NAT)
cf workers secrets update CALLS_TURN_KEY_ID --worker cf-ap
cf workers secrets update CALLS_API_TOKEN --worker cf-ap

# Web Push VAPID private key (generate with the script below)
cf workers secrets update VAPID_PRIVATE_KEY --worker cf-ap

# Admin API token (optional — if set, admin endpoints require a Bearer token)
cf workers secrets update ADMIN_TOKEN --worker cf-ap
```

### VAPID key generation

Web Push notifications require a VAPID key pair. Generate one with:

```bash
node scripts/generate-vapid-keys.mjs
```

This outputs `VAPID_PUBLIC_KEY` (safe as a plain variable in `.env` / `cloudflare.config.ts`) and `VAPID_PRIVATE_KEY` (must be set as a secret). Set `VAPID_EMAIL` to a contact address like `mailto:admin@yourdomain.com`.

### Admin token generation

The Guardian admin API is protected by a shared secret when `ADMIN_TOKEN` is set. Generate a strong random token with:

```bash
openssl rand -hex 64
```

Then set it as a Cloudflare secret:

```bash
cf workers secrets update ADMIN_TOKEN --worker cf-ap
```

For local development, put it in `.env` instead (or `.dev.vars`, which is read in dev and in the tests):

```
ADMIN_TOKEN=your-generated-token
```

When configured, every request to `/api/v1/admin/*` must send `Authorization: Bearer <token>`. Without it, admin routes stay open (default behaviour).

### Vectorize index (optional)

The AI moderation ("Guardian") gets a semantic memory of confirmed abuse via [Cloudflare Vectorize](https://developers.cloudflare.com/vectorize/): near-duplicates of known spam are blocked without a fresh AI call, and similar past cases are shown to the reasoning model as precedent.

Create the index (dimensions must match the `@cf/baai/bge-m3` embedding model):

```bash
npx cf vectorize create --name moderation-vectors   # 1024 dimensions, cosine metric
```

Then enable the `VECTORIZE` binding in `cloudflare.config.ts`. Without a binding, moderation keeps working unchanged — the vector memory simply stays off.

### Plain-text vars (documented in `.env.example`)

Every variable is documented with its default in **[`.env.example`](.env.example)**: copy it to `.env` (gitignored) to change anything — `.env` values are merged into the deployed worker config at build time (`cloudflare.config.ts` holds bindings and resource IDs only), and `npm run check:env` keeps the list complete. The table below is just the handful needed during the deploy steps:

| Variable | Description |
|---|---|
| `INSTANCE_URL` | Your public domain (e.g. `https://social.example.com`) |
| `INSTANCE_TITLE` | Instance display name |
| `INSTANCE_DESCRIPTION` | Short instance description |
| `INSTANCE_VERSION` | Version string |
| `VAPID_PUBLIC_KEY` | Web Push VAPID public key (from `generate-vapid-keys.mjs`) |
| `VAPID_EMAIL` | Contact email for VAPID (`mailto:...`) |
| `TURNSTILE_SITE_KEY` | Cloudflare Turnstile public site key |
| `FROM_EMAIL` | Sender address for transactional emails (must belong to a domain with Cloudflare Email Routing) |
| `LIBRETRANSLATE_URL` | LibreTranslate instance URL (set empty to disable translation) |
| `NODE_ENV` | `production` |

## Deploy

### Prerequisites

- Node.js 18+, npm
- A [Cloudflare](https://dash.cloudflare.com) account
- [Cloudflare CLI (`cf`)](https://developers.cloudflare.com/cf/)

### 1. Clone and install

```bash
git clone https://github.com/manalejandro/cf-activitypub-next.git
cd cf-activitypub-next
npm install
```

### 2. Create Cloudflare resources

```bash
cf auth login
cf d1 create --name cf-ap
cf kv namespaces create --title cf-ap
cf r2 buckets create --name cf-ap
cf queues create --queue-name cf-ap-delivery
cf queues create --queue-name cf-ap-delivery-dlq
```

The delivery queue (`cf-ap-delivery`) fans out ActivityPub activities to remote inboxes.
Its consumer retries transient failures (`max_retries = 16`, exponential backoff up to 24h, `Retry-After` honoured); messages that still fail
after all retries are moved to the dead-letter queue `cf-ap-delivery-dlq` instead of
being silently dropped. Inspect or replay them with:

```bash
cf queues get <queue-id>   # find the id with `cf queues list`
```

Copy the generated IDs into `cloudflare.config.ts`:
- `id` in `bindings.d1({ name, id })`
- `id` in `bindings.kv({ id })`

cf identifies every resource by ID, never by name (`cf d1 list`, `cf kv namespaces list`, `cf r2 buckets list`).

### 3. Configure your domain

Set:
- `INSTANCE_URL` in `.env` — your public domain (e.g. `https://social.example.com`)
- `domains` in `cloudflare.config.ts` — your custom domain

### 4. Generate VAPID keys for Web Push

```bash
node scripts/generate-vapid-keys.mjs
```

Add `VAPID_PUBLIC_KEY` and `VAPID_EMAIL` to `.env`, then:

```bash
cf workers secrets update VAPID_PRIVATE_KEY --worker cf-ap
```

### 5. Set remaining secrets

```bash
cf workers secrets update TURNSTILE_SECRET --worker cf-ap
```

Optional — only needed if you want TURN relay for WebRTC calling:
```bash
cf workers secrets update CALLS_TURN_KEY_ID --worker cf-ap
cf workers secrets update CALLS_API_TOKEN --worker cf-ap
```

Optional — only needed if you want to protect the admin API:
```bash
# Generate the token first: openssl rand -hex 64
cf workers secrets update ADMIN_TOKEN --worker cf-ap
```

### 6. Run database migrations

`cf` identifies the database by UUID, never by name, so export it once (find it with `cf d1 list`):

```bash
export CF_D1_DATABASE_ID=<uuid>
npm run db:migrate
```

On an instance that already has data, `node scripts/upgrade-schema.mjs` re-applies the schema and runs the idempotent migrations (new columns, indexes and backfills) instead:

```bash
CF_D1_DATABASE_ID=<uuid> node scripts/upgrade-schema.mjs
```

To reset the database:
```bash
npm run db:drop   # needs CF_D1_DATABASE_ID
npm run db:migrate
```

### 7. Deploy

```bash
npm run deploy
```

`npm run deploy` builds and deploys. Copy `.env.example` to `.env` to override any variable from `cloudflare.config.ts` for the deployment (the build merges `.env` into the uploaded worker configuration); secrets still go through `cf workers secrets update <NAME> --worker cf-ap`.

### Preview locally

```bash
npm run preview
```

Runs the Cloudflare Workers runtime locally via `vite preview` (Miniflare bindings from `cloudflare.config.ts`, variables from `.env`).

## Features

### ActivityPub Federation
- WebFinger actor discovery
- Actor profiles, Inbox/Outbox, Followers/Following collections
- Shared inbox for efficient fan-out
- HTTP Signatures on all federated requests
- Handles: Create, Follow, Accept, Reject, Undo, Like, Announce, Delete, Update, Move, Flag, Add/Remove
- Quotes ([FEP-044f](https://w3id.org/fep/044f) authorizations), polls, events and geolocated statuses
- Pinned statuses and featured hashtags (federated collections), relays (ActivityPub relay subscriptions)
- [FEP-7aa9](https://w3id.org/fep/7aa9) collections of accounts
- RSS/Atom feeds per profile (`/@user.rss`, `/@user.atom`) and [Markdown for agents](https://developers.cloudflare.com/fundamentals/reference/markdown-for-agents/) (`Accept: text/markdown`)
- NodeInfo support

### Mastodon API
- OAuth 2.0 (password + authorization code + PKCE + client_credentials + refresh tokens)
- Account registration, profile management, follow/unfollow
- Status create/delete, favourite, reblog, polls, quotes, bookmarks
- Home and public timelines, hashtag timelines, lists, filtered notifications
- Notifications (follow, mention, favourite, reblog, poll, update, moderation)
- Media uploads (R2-backed) with automatic alt-text, plus PDF and plain-text documents (Mastodon's `unknown` attachment type, federated as an AP `Document`)
- Blocks, domain blocks, follow requests, mutes, endorsements, private notes
- Scheduled statuses, E2EE (MLS) messaging, WebRTC calls

### Realtime
- Streaming timelines via Durable Objects

### Web Push Notifications
- VAPID-authenticated push to all major push services (Apple, Google, Mozilla)
- AES-128-GCM encrypted payloads
- Subscription lifecycle management (auto-cleanup on 410/404)
- Fires for: follow, favourite, reblog, mention, poll results, status edits

### AI Image Descriptions
- Automatic alt-text generation via Cloudflare Workers AI (LLaVA model)
- Triggered on media upload when no description is provided

### AI Moderation (Guardian)
Fully autonomous moderation — there is no human admin, the AI runs the instance's safety. The instance is bilingual (English + Spanish); prompts and notification emails are language-aware.

- **Report auto-resolution** — incoming Mastodon reports are evaluated and resolved (dismiss / warn / delete / suspend), with the reporter notified of the outcome
- **Pre-publish screening** — every new status is filtered by clef-flash; flagged content is escalated to the clef reasoning model (allow / mark_sensitive / delete / escalate)
- **Registration screening** — new sign-ups are reviewed for abuse before approval
- **Account patrol** — a scheduled cycle scans recent statuses, suspicious accounts, duplicate spam and spam domains
- **Deterministic heuristics** — rule-based signals (link-only posts, caps/emoji abuse, scam keywords in English and Spanish, posting floods, mass-following) feed every AI decision, so spam is caught even if the LLM is unavailable
- **Vector memory (Cloudflare Vectorize)** — confirmed abuse is embedded and stored; near-duplicates of known spam are blocked immediately without a fresh AI call, and similar past cases are injected into the decision prompt as RAG precedent
- **Complete audit trail** — every decision is written to a `moderation_log` table with the action, reason and confidence
- **Action engine** — warned / deleted / suspended / rejected accounts are notified by email, and suspensions purge the account's content
- **Admin API** — read the moderation log via `GET /api/v1/admin/moderation_log`; optionally protected by `ADMIN_TOKEN` (Bearer)
- **Guardian agent** — an admin chat (`/admin/guardian`, Cloudflare Agents SDK) that answers with the instance's real state through tools and proposes moderation actions (suspend, silence, warn, delete, re-run a report) that only run once an administrator approves them

### WebRTC Calling
- Voice and video calls between users on the same instance or across federated instances
- Per-call `CallSignalingDO` Durable Object relays SDP offer/answer and ICE candidates
- Cross-instance signaling via ActivityPub (`CallOffer`, `CallAnswer`, `CallIceCandidate`, `CallHangup`)
- Incoming call overlay with accept/decline, active call panel with mute/camera/hangup controls
- ICE server configuration: Cloudflare STUN (`stun:stun.cloudflare.com:3478`) by default; optional TURN via Cloudflare Calls API

#### Optional TURN (Cloudflare Calls)
To enable TURN relay for users behind symmetric NAT:
```bash
cf workers secrets update CALLS_TURN_KEY_ID --worker cf-ap
cf workers secrets update CALLS_API_TOKEN --worker cf-ap
```
Credentials at [dash.cloudflare.com](https://dash.cloudflare.com) → Realtime → Calls → TURN.

### Frontend caching
- HTML shells are cached in the Workers Cache API: 60 s fresh and up to 10 min served stale while revalidating in the background (`PAGE_CACHE_TTL` / `PAGE_CACHE_SWR`, `0` disables). Nothing personalised is cached — RSC payloads, `/api/*`, authenticated requests and `Set-Cookie` responses always render fresh — and content-hashed static assets keep Cloudflare's immutable one-year caching

### Instance status
- Public status page at `/status` (linked from the landing footer): component states (web, database, federation, delivery, media cache, streaming, maintenance), public counters and an automatic refresh every minute, served by `GET /api/v1/status`
- Admin statistics at `/admin/stats`: the same status plus database size and row counts, storage retention, the federation registry, delivery failures, the media cache with its effective limits, moderation counters and which optional features are configured
- Nothing is invented: every figure is something the instance measures itself, and a component without data says "unknown" instead of a made-up green

### Scheduled tasks
- Cron trigger runs every minute so scheduled posts go out on time; background maintenance is spread over 2–30 minute intervals (per-stage cadence, one KV read per tick)
- Includes the Guardian patrol cycle (spam/abuse sweeps with AI review)
- Media cache maintenance (R2 retention, eviction, orphan cleanup), link-preview crawling and instance-registry refreshes
- Opt-in federated-history retention: delete remote public/unlisted statuses older than N days and/or keep the database under a byte budget (`DB_RETENTION_*`)

## Disclaimer

The author is not responsible for the use of this instance, nor for any charges Cloudflare may apply for its use.

## License

MIT
