import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import vinext from "vinext";
import { defineConfig, type Plugin } from "vite";
import { loadDotenv } from "vinext/internal/config/dotenv";
import { documentedVarNames, isSecretVar } from "./scripts/worker-vars.ts";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
// Cloudflare Vite plugin 2.x emits cf Build Output, not `dist/server/wrangler.json`:
// the deployable worker config lives under `.cloudflare/output/v1/workers/<name>/`
// and is already in `cloudflare.config.ts` shape (camelCase, `env` holding typed
// bindings) — a plain variable is a `{ type: "text", value }` entry, not `vars`.
const BUILD_OUTPUT_WORKERS = path.join(ROOT, ".cloudflare", "output", "v1", "workers");

/**
 * Locate the emitted worker config. This project ships a single Worker, so the
 * directory holds one entry; anything else is a layout change we must not guess
 * at, because merging into the wrong file would deploy a worker with no vars.
 */
function emittedWorkerConfig(): string {
  const candidates = fs.existsSync(BUILD_OUTPUT_WORKERS)
    ? fs
        .readdirSync(BUILD_OUTPUT_WORKERS, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(BUILD_OUTPUT_WORKERS, entry.name, "worker.config.json"))
        .filter((file) => fs.existsSync(file))
    : [];
  if (candidates.length !== 1) {
    throw new Error(
      `[deploy] expected exactly one emitted worker config under ${BUILD_OUTPUT_WORKERS}, found ${candidates.length}.`
    );
  }
  return candidates[0];
}

/**
 * The variables the app reads come from `.env.example` via `scripts/worker-vars`
 * — the single reference of every environment variable and its default
 * (`npm run check:env` keeps it complete), shared with `cloudflare.config.ts`.
 * Only documented names are merged: a build environment also carries `PATH`,
 * `CLOUDFLARE_*`, CI tokens and a lot more, and none of that may be uploaded.
 */

/**
 * Upload `.env` at deploy time.
 *
 * `cf deploy` uploads the bindings of the Build Output it is handed, and the
 * Cloudflare Vite plugin only fills the emitted worker config with
 * `.env`/`process.env` values for names `cloudflare.config.ts` does **not**
 * already define — so a `.env` entry could never override a `bindings.text()`
 * one (`GRAPH_MAX_NODES=777` in `.env` deployed as the `1000` of the config).
 * This plugin merges `.env` into the emitted config at the end of the build,
 * with the same precedence vinext uses (`loadDotenv`: `process.env` >
 * `.env.<mode>.local` > `.env.local` > `.env.<mode>` > `.env`), so `npm run
 * deploy` honours the file.
 *
 * Secrets are never copied into the config (they would be uploaded in
 * plaintext): `*_SECRET`/`*_TOKEN`/`*_PRIVATE_KEY`/`*_API_KEY`/`*_PASSWORD` and
 * `CALLS_TURN_KEY_ID` are skipped with a warning — set those on the Worker.
 */
function dotenvIntoWorkerVars(): Plugin {
  return {
    name: "dotenv-into-worker-vars",
    apply: "build",
    enforce: "post",
    // `buildApp` (order:post) runs ONCE after every environment's closeBundle —
    // unlike closeBundle, which fires per environment and can run before the
    // Cloudflare plugin has emitted the Build Output (or never run at all on an
    // interrupted build). Merging here means the config always exists when we
    // read it, the merge happens exactly once, and a build that never got this
    // far ships nothing (the emit below fails loudly instead of silently
    // leaving the variables out — which would deploy the worker without
    // INSTANCE_URL and rebuild every actor IRI on http://localhost:3000).
    buildApp: {
      order: "post",
      async handler() {
        let emittedConfig: string;
        try {
          emittedConfig = emittedWorkerConfig();
        } catch (err) {
          this.error(
            `${(err as Error).message} Refusing to merge .env into a missing worker config.`
          );
          return;
        }
        loadDotenv({ root: ROOT, mode: "production" });
        const documented = documentedVarNames(ROOT);
        const config = JSON.parse(fs.readFileSync(emittedConfig, "utf8")) as {
          env?: Record<string, { type: string; value?: string }>;
        };
        config.env ??= {};
        const applied: string[] = [];
        const skipped: string[] = [];
        for (const key of documented) {
          const value = process.env[key];
          if (typeof value !== "string" || value === "") continue;
          if (isSecretVar(key)) {
            skipped.push(key);
            continue;
          }
          // A documented variable must never overwrite a real binding: `env`
          // holds both, and clobbering `DB`/`KV`/… with a text entry would
          // deploy a worker whose storage bindings are gone.
          const existing = config.env[key];
          if (existing && existing.type !== "text") {
            this.error(
              `[deploy] .env variable ${key} collides with the "${existing.type}" binding of the same name. Rename one of them.`
            );
            return;
          }
          if (existing?.value !== value) applied.push(key);
          config.env[key] = { type: "text", value };
        }
        fs.writeFileSync(emittedConfig, `${JSON.stringify(config, null, 2)}\n`);

        // Fail the build rather than deploy a worker with no base URL: without
        // INSTANCE_URL, getBaseUrl() falls back to http://localhost:3000 and
        // every federated IRI (actor ids, object urls, feeds) is minted wrong.
        // Loopback by any spelling counts as localhost (127.0.0.1, [::1],
        // 0.0.0.0) — the hostname boundary keeps `https://localhost.example`
        // valid.
        const instanceUrl = config.env.INSTANCE_URL?.value;
        if (!instanceUrl || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)([:/]|$)/i.test(instanceUrl)) {
          this.error(
            `[deploy] INSTANCE_URL is missing or points at a loopback address in the emitted config (${instanceUrl ?? "absent"}). ` +
              `Set it in .env before deploying — a worker built without it federates as http://localhost:3000.`
          );
          return;
        }
        if (applied.length > 0) {
          console.log(`[deploy] .env values applied to the worker vars: ${applied.sort().join(", ")}`);
        } else {
          console.log("[deploy] .env merge ran; every documented value already matched the emitted config.");
        }
        if (skipped.length > 0) {
          console.error(
            `[deploy] secrets left out of the config (set them as Worker secrets, never in .env): ${skipped.sort().join(", ")}`
          );
        }
      },
    },
  };
}

/**
 * vinext replaces the Next.js toolchain: Vite runs development and builds, and
 * the Cloudflare Vite plugin runs the app inside workerd (bindings available in
 * dev, exactly like production). The custom worker entry (`src/worker.ts`,
 * referenced by `entrypoint` in cloudflare.config.ts) wraps the vinext handler
 * and adds the Durable Objects, queue consumers, cron and the media/streaming
 * interceptions.
 */
export default defineConfig({
  // Keep the old `next dev` port; `cf dev` forwards --port to this server.
  server: { port: 3000 },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
    },
  },
  plugins: [
    vinext(),
    cloudflare({
      viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
    }),
    dotenvIntoWorkerVars(),
  ],
});
