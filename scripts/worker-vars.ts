/**
 * The Worker's plain variables, shared by `cloudflare.config.ts` (which must
 * declare them as text bindings — cf does not turn `.env`/`.dev.vars` into
 * worker vars the way Wrangler did) and by the `dotenv-into-worker-vars` build
 * hook in `vite.config.ts` (which re-merges them with deploy-time precedence and
 * refuses to ship without INSTANCE_URL).
 *
 * `.env.example` is the single reference of every variable and its default;
 * `npm run check:env` keeps it complete. Only documented names are considered:
 * a build environment also carries PATH, CLOUDFLARE_*, CI tokens and a lot more,
 * and none of that may be uploaded.
 */
import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

/** Names that must never land in the config in plaintext. */
const SECRET_NAME = /(^|_)(SECRET|TOKEN|PRIVATE_KEY|API_KEY|PASSWORD)(_|$)/;
const EXTRA_SECRETS = new Set(["CALLS_TURN_KEY_ID"]);

export function isSecretVar(name: string) {
  return SECRET_NAME.test(name) || EXTRA_SECRETS.has(name);
}

/** Every documented variable name, from `.env.example`. */
export function documentedVarNames(root: string): string[] {
  const file = path.join(root, ".env.example");
  if (!fs.existsSync(file)) return [];
  return [
    ...new Set(
      fs
        .readFileSync(file, "utf8")
        .split("\n")
        .map((line) => line.replace(/^#\s*/, "").trim())
        .filter((line) => line.includes("="))
        .map((line) => line.split("=")[0].trim())
    ),
  ];
}

/**
 * Local values, weakest first: `.dev.vars` then `.env`, so `.env` wins — the
 * same order the deploy hook ends up applying. Both use `KEY = "value"`, which
 * `parseEnv` handles. Missing files are simply skipped.
 *
 * `files` is narrowed to `[".dev.vars"]` for the workers test project: that file
 * holds the dev/test values (`MEDIA_CACHE_ENABLED=true`), while `.env` holds the
 * deployment ones (`false`). Loading `.env` there would silently disable the
 * media cache under every test.
 */
export function loadLocalWorkerEnv(
  root: string,
  files: string[] = [".dev.vars", ".env"]
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const name of files) {
    const file = path.join(root, name);
    if (!fs.existsSync(file)) continue;
    Object.assign(values, parseEnv(fs.readFileSync(file, "utf8")));
  }
  return values;
}

/**
 * The non-secret documented variables that have a value, ready to become
 * `bindings.text()` entries. Empty values are left out so an absent `.env`
 * does not deploy 34 empty strings over the app's defaults.
 */
export function workerTextVars(root: string, files?: string[]): Record<string, string> {
  const local = loadLocalWorkerEnv(root, files);
  const out: Record<string, string> = {};
  for (const name of documentedVarNames(root)) {
    if (isSecretVar(name)) continue;
    const value = process.env[name] ?? local[name];
    if (typeof value !== "string" || value === "") continue;
    out[name] = value;
  }
  return out;
}
