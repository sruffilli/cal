# AGENTS.md — Cal operating rules

> Constitution for any agent or human modifying this repository.

## 1. What this repository is

`cal` is a generic, local-first, bilingual (`en` + `it`) calorie and macro tracking PWA with zero npm runtime dependencies and a unified dual-runtime backend:

- **Cloudflare Workers + D1** (`worker/index.js`, `worker/db-d1.js`, `wrangler.example.jsonc`)
- **Node.js 24 + Docker** (`server/index.js`, `server/http.js`, `server/db-node.js`, `Dockerfile`, `docker-compose.yml`)

Both runtimes share the exact same business logic, schema migrations, authentication verifier, Open Food Facts client, HTTP router, pure core math, base food catalog, and zero-build Preact/htm frontend.

## 2. Constitutional scope gates

- **Zero npm runtime dependencies.** `package.json` ships no `dependencies` or `devDependencies`. Use Web Standards (`fetch`, `Request`/`Response`, `crypto.subtle`) and Node 24 built-ins (`node:sqlite`, `node:http`, `node:fs`, `node:test`) only.
- **Calm single-screen UI.** `Oggi` stays clean with no bottom tab bar; multi-day balance, averages, and pure inline SVG bar charts (`7d` / `30d`) live in the slide-over `Progress` drawer (`web/ui/Progress.js`, backed by `summarizePeriod` in `src/core/summary.js`) opened from the header chart icon. No external chart libraries or non-goal trackers.
- **Zero PII, brands, or medical assumptions.** Keep all personal targets, meal templates, custom foods, brands, and cap tags strictly in user data (`ProfileExport` JSON), never in source code, docs, tests, or `data/base-foods-it.json`. `scripts/check-no-pii.mjs` runs as Stage 0 of `tests/run.sh`.
- **Single-tenant isolation per verified email.** Every user-data SQL query and sync transaction must scope strictly by `user_email` taken from a verified Cloudflare Access JWT (`email` claim) or a verified revocable API key hash lookup. Never trust `Cf-Access-Authenticated-User-Email` or a client-supplied email field.
- **Fail-closed authentication.** Both runtimes refuse to start/serve authenticated API traffic without `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` unless `ALLOW_DEV_AUTH=1` with a valid `DEV_USER_EMAIL` is explicitly set for local development.
- **Never commit secrets or live config.** `.env`, `wrangler.jsonc`, `.wrangler/`, `.wrangler-assets/`, `data-vol/`, `seed.sql`, and `*.sqlite*` stay gitignored.

## 3. Repository layout & layer contracts

| Path | Runtime | Rules |
|---|---|---|
| `src/core/` | Browser, Node, Worker | Pure ESM only. Zero `node:*` imports, zero DOM access, zero network calls. |
| `web/` | Browser PWA | Zero-build Preact/htm ES modules. `web/AGENTS.md` documents the `ProfileExport` and API contracts. |
| `data/base-foods-{en,it}.json` | Browser, Node, Worker | 233 matched generic staples per locale (`source: "base"`, `brand: null`, `barcode: null`), `< 120 KB` each. |
| `migrations/` | Node & D1 | Canonical 9-table DDL (`0001_init.sql`) + idempotent legacy slot normalization (`0002_normalize_slots.sql`). |
| `server/auth.js` | Node & Worker | Web Crypto only (`globalThis.crypto.subtle`), zero `node:crypto`. Exports `resolveAuthConfig`, `createAuthVerifier`, `hashApiKey`, `generateApiKeyToken`, `timingSafeEqualHex`. |
| `server/off.js` | Node & Worker | Async Open Food Facts v2 barcode + Search-a-licious client backed by `db.getOffCache`, `db.setOffCache`, and `db.checkRateLimit`. |
| `server/sync-validate.js` | Node & Worker | Shared pure row mappers, payload validation, and day rollup aggregation. |
| `server/router.js` | Node & Worker | Runtime-agnostic Fetch router `handleApi(request, ctx) -> Promise<Response>` for all `/api/*` endpoints. Never duplicate route logic in adapters. |
| `server/db-node.js` | Node only | `node:sqlite` (`DatabaseSync`, WAL mode) adapter applying `migrations/*.sql` behind the async Store interface. |
| `server/http.js`, `server/index.js` | Node only | Thin `node:http` ↔ Fetch bridge, static mounts with `Cache-Control`, traversal `403`, JSON stdout logging, `SIGTERM` shutdown. |
| `worker/db-d1.js` | Worker only | D1 adapter using `env.DB.prepare().bind()`, atomic conditional LWW `env.DB.batch()`, and D1-backed `rate_limits`. |
| `worker/index.js` | Worker only | Delegates `/api/*` to `server/router.js`; serves static assets via `env.ASSETS.fetch()` with strict `Cache-Control` headers and static imports of `base-foods-{en,it}.json`. |
| `scripts/` | Node CLI / Bash | `check-no-pii.mjs`, `validate-foods.mjs`, `validate-i18n.mjs`, `stage-assets.mjs`, `import-profile.mjs` (`--sql` for D1), `mint-key.mjs`, `cal-cli.mjs`, `backup-sqlite.sh`, `make-icons.mjs`. |

## 4. Async Store interface

Both `server/db-node.js` and `worker/db-d1.js` implement the exact same async methods:

- `healthCheck() -> Promise<boolean>`
- `getSyncSince(userEmail, since) -> Promise<{ server_time, foods, entries, templates, profiles, day_meta, user_prefs }>`
- `applySync(userEmail, payload) -> Promise<{ server_time, applied, skipped }>` (atomic LWW where `excluded.updated_at >= existing.updated_at`)
- `getDays(userEmail, fromDay, toDay) -> Promise<Array>`
- `getOffCache(ean) -> Promise<{ payload, status, fetched_at } | null>`
- `setOffCache(ean, payload, status, fetchedAt?) -> Promise<void>`
- `listApiKeys(userEmail) -> Promise<Array>`
- `createApiKey(userEmail, { id, label, key_prefix, key_hash, created_at? }) -> Promise<object>`
- `revokeApiKey(userEmail, id, nowMs?) -> Promise<boolean>`
- `findActiveApiKeyByHash(keyHash, nowMs?) -> Promise<object | null>`
- `listActiveEntriesForDay(userEmail, day) -> Promise<Array>`
- `getActiveEntryById(userEmail, id) -> Promise<object | null>`
- `getActiveProfileById(userEmail, id) -> Promise<object | null>`
- `checkRateLimit(bucketKey, maxHits, windowMs, nowMs?, increment?) -> Promise<{ allowed, retryAfterS }>`

## 5. Auth & API contract

- `GET /api/health` is the only unauthenticated API endpoint.
- User endpoints (`/api/me`, `/api/days`, `/api/sync`, `/api/off/*`, `/api/keys`) require a **User JWT** with an `email` claim (`verifyRequest`). Cloudflare Service Tokens (which carry `common_name`, no `email`) and Bearer API keys are strictly rejected on these endpoints.
- Agent endpoints (`/api/agent/*`) require **both** a valid Edge JWT (`verifyEdgeJwt`, accepting User JWT or Service Token JWT) **and** a revocable `Authorization: Bearer cal_...` key whose SHA-256 hash matches an active row in `api_keys`. Failed-auth attempts are rate-limited per `CF-Connecting-IP` (`10 / 5 min`), and authenticated agent calls are limited per key (`60 / min`).
- Static caching headers prevent service worker cache poisoning: `/` uses `no-store`, `/sw.js` uses `no-store, no-cache, must-revalidate`, `/manifest.webmanifest` uses `private`, `/icons/*` uses `private, max-age=86400`, and all unhashed JS/CSS/JSON/MD assets use `private, no-cache`.

## 6. Environment contract

Server variables (documented in `.env.example` and `wrangler.example.jsonc`):

- `CF_ACCESS_TEAM_DOMAIN` (required in production)
- `CF_ACCESS_AUD` (required in production)
- `OFF_USER_AGENT` (optional; defaults to `CalPWA/1.0 (+https://cal.example.com)`)
- `PORT`, `HOST`, `DB_PATH`, `DATA_DIR`, `TUNNEL_TOKEN` (Node / Docker only)
- `ALLOW_DEV_AUTH`, `DEV_USER_EMAIL` (local dev only)

CLI variables (`scripts/cal-cli.mjs`):

- `CAL_URL`, `CAL_API_KEY` (required)
- `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` (optional; required when behind Cloudflare Access)
- `CAL_ENV_FILE` (optional; defaults to repo-root `.env`)

## 7. Testing before committing

Always run the full 6-stage offline test suite:

```bash
bash tests/run.sh
```

Stages:
1. `scripts/check-no-pii.mjs` (zero PII & secrets gate)
2. `scripts/validate-foods.mjs` (base catalog structural & Atwater checks)
3. `tests/test_core.mjs` (schema, parser, search, summary)
4. `tests/test_server.mjs` (Node adapter, RS256 JWKS, sync LWW, OFF proxy, static mounts, Agent API, CLI)
5. `tests/test_worker.mjs` (real `worker/index.js` + `d1-sqlite.mjs` shim, static headers, sync LWW, Agent API, D1 rate limits)
6. `tests/test_e2e.mjs` (headless Chrome CDP end-to-end UI flow; exits `75` if Chrome is unavailable)
