import { bindings, defineConfig, exports, triggers } from "cf/config";
import { fileURLToPath } from "node:url";
import { workerTextVars } from "./scripts/worker-vars.ts";

const ROOT = fileURLToPath(new URL(".", import.meta.url));

/**
 * Plain variables as text bindings. Unlike Wrangler, cf does NOT turn `.env` /
 * `.dev.vars` into worker vars — those files only feed secrets — so every
 * variable the app reads has to be declared here or `env.INSTANCE_URL` is
 * undefined in dev and tests and `getBaseUrl()` falls back to localhost.
 * Values come from `.env.example`'s documented names (never secrets); the
 * `dotenv-into-worker-vars` build hook re-merges them with deploy-time
 * precedence and refuses to ship without a real INSTANCE_URL.
 */
function textVarsFor(mode: string | undefined) {
  // The workers test project runs in mode "test" and reads `.dev.vars` only —
  // the dev/test values. `.env` holds the deployment ones
  // (`MEDIA_CACHE_ENABLED=false`), which would make `enqueueMediaCache` a no-op
  // and every media-cache test assert against an empty queue.
  const files = mode === "test" ? [".dev.vars"] : undefined;
  return Object.fromEntries(
    Object.entries(workerTextVars(ROOT, files)).map(([name, value]) => [name, bindings.text(value)])
  );
}

/**
 * Cloudflare CLI (`cf`) project configuration — the typed replacement for
 * `wrangler.toml`. Same Worker, same bindings, same triggers; see
 * https://developers.cloudflare.com/cf/projects/cloudflare-config/
 *
 * `wrangler.toml` is kept alongside for now: vinext + @cloudflare/vite-plugin
 * still generate `dist/server/wrangler.json` from it, and `npm run build` /
 * `npm run deploy` go through that path. Wrangler does not read this file, so
 * the two can coexist until the cf path is confirmed end to end.
 *
 * Secrets stay OUT of this file (ADMIN_TOKEN, TURNSTILE_SECRET, VAPID_PRIVATE_KEY,
 * CALLS_TURN_KEY_ID, …): they are set on the Worker, never committed. `.env`
 * feeds the non-secret vars through the `dotenvIntoWorkerVars` build hook.
 */
export default defineConfig(({ mode }) => ({
  worker: {
    name: "cf-ap",
    // Path form on purpose: `src/worker.ts` is excluded from the app tsconfig
    // (it is checked with tsconfig.worker.json), so importing it here with the
    // `cf-worker` attribute would drag it into the wrong type graph.
    entrypoint: "./src/worker.ts",
    compatibilityDate: "2026-12-03",
    compatibilityFlags: ["nodejs_compat"],

    // Was [[routes]] pattern = "cf-ap.example" / custom_domain = true.
    domains: ["cf-ap.example"],

    // Runtime routing only — cf has no `assets.directory`: with the Vite plugin
    // the assets are the client build output (dist/client). `notFoundHandling:
    // "none"` keeps the Worker on the hook for every route, so the app answers
    // instead of a static 404 page.
    assets: { notFoundHandling: "none" },

    limits: { cpuMs: 300000 },
    observability: { enabled: false },

    env: {
      // Spread first: a real binding always wins over a same-named variable.
      ...textVarsFor(mode),
      ASSETS: bindings.assets(),

      DB: bindings.d1({ name: "cf-ap", id: "" }),
      KV: bindings.kv({ id: "" }),
      R2: bindings.r2({ name: "cf-ap" }),

      // Guardian vector memory. OPTIONAL — moderation works without it; this
      // adds semantic spam detection + RAG precedent. 1024 dims matches the
      // @cf/baai/bge-m3 embedding model used by lib/moderation/vectors.ts.
      VECTORIZE: bindings.vectorize({ name: "cf-ap-moderation-vectors" }),

      // Email Workers binding for verification/notification emails. Requires
      // Email Routing on the zone. No destination restriction, as before.
      EMAIL: bindings.sendEmail(),

      AI: bindings.ai(),

      // AP fan-out producer; the consumers are declared in `triggers` below.
      DELIVERY_QUEUE: bindings.queue({ name: "cf-ap-delivery" }),

      // Durable Objects exported by this same Worker (was
      // [[durable_objects.bindings]] name/class_name).
      TIMELINE_STREAM: bindings.durableObject({ worker: "cf-ap", exportName: "TimelineStreamDO" }),
      CALL_SIGNALING: bindings.durableObject({ worker: "cf-ap", exportName: "CallSignalingDO" }),
      GuardianAgent: bindings.durableObject({ worker: "cf-ap", exportName: "GuardianAgentDO" }),
      RATE_LIMIT: bindings.durableObject({ worker: "cf-ap", exportName: "RateLimitDO" }),
    },

    // Replaces [[migrations]] v1..v4 (new_sqlite_classes). All four classes are
    // already live with SQLite storage, so this is the steady state, not a new
    // migration. `AIChatAgent` persists the Guardian conversation in the
    // object's SQLite — that storage backend is required, never legacy-kv.
    exports: {
      TimelineStreamDO: exports.durableObject({ storage: "sqlite" }),
      CallSignalingDO: exports.durableObject({ storage: "sqlite" }),
      GuardianAgentDO: exports.durableObject({ storage: "sqlite" }),
      RateLimitDO: exports.durableObject({ storage: "sqlite" }),
    },

    triggers: [
      // Maintenance + Guardian patrol. The trigger fires every minute; each
      // stage declares its own cadence (see AGENTS.md, "Cron phases drift").
      triggers.scheduled({ schedule: "* * * * *" }),

      triggers.queue({
        name: "cf-ap-delivery",
        maxBatchSize: 20,
        maxBatchTimeout: 5,
        maxRetries: 16,
        deadLetterQueue: "cf-ap-delivery-dlq",
      }),

      // Failures past max_retries land here. The Worker records them (KV,
      // 30 days) and acks so the DLQ does not grow unbounded.
      triggers.queue({
        name: "cf-ap-delivery-dlq",
        maxBatchSize: 20,
        maxBatchTimeout: 5,
        maxRetries: 0,
      }),
    ],

    // Was [dev] port = 3000 / local_protocol = "http". cf takes the dev server
    // port on the command line (`cf dev --port 3000`); there is no config field.
  },
}));
