# Cal

A lean, local-first calorie and macro tracking PWA built with zero npm runtime dependencies and a single codebase that runs on **either** **100% Free Cloudflare Workers + D1** or **self-hosted Docker / Node.js 24**.

- Offline-first Preact/htm PWA with IndexedDB storage and last-write-wins sync
- 233 bundled generic Italian staple foods (`base:*`, derived from ANSES CIQUAL 2025 & USDA FDC)
- Barcode scanning + cached Open Food Facts proxy (`GET /api/off/barcode/:ean`, explicit `POST /api/off/search`)
- Configurable daily target profiles, custom foods, meal templates, display preferences, and daily-cap tags via `ProfileExport` JSON
- Authenticated Agent API (`/api/agent/*`) with revocable Bearer API keys (`Settings → Chiavi API`) and a zero-dep CLI (`scripts/cal-cli.mjs`)
- Multi-tenant isolation enforced strictly per verified Cloudflare Access JWT `email`

<p align="center">
  <img src="docs/oggi-dark.png" alt="Cal Oggi view (dark mode)" width="260" />
  &nbsp;&nbsp;
  <img src="docs/oggi-light.png" alt="Cal Oggi view (light mode)" width="260" />
</p>

## Option 1: 100% Free Cloudflare Workers + D1 + Cloudflare Access

No server required. Runs entirely inside Cloudflare's free tier (`Workers`, `D1`, `Static Assets`, `Zero Trust Access`).

### Prerequisites

- A Cloudflare account with a domain on Cloudflare DNS
- Node.js 24+ locally (for `npx wrangler` and `scripts/stage-assets.mjs`)

### Deploy steps

1. **Create the D1 database:**
   ```bash
   npx wrangler d1 create cal-db
   ```
   Copy the returned `database_id`.

2. **Configure `wrangler.jsonc` (gitignored):**
   ```bash
   cp wrangler.example.jsonc wrangler.jsonc
   ```
   Fill in:
   - `routes[0].pattern` (e.g. `cal.yourdomain.com`)
   - `d1_databases[0].database_id`
   - `vars.CF_ACCESS_TEAM_DOMAIN` (e.g. `your-team.cloudflareaccess.com`)
   - `vars.OFF_USER_AGENT` (e.g. `CalPWA/1.0 (+https://cal.yourdomain.com)`)
   - Keep `workers_dev: false` and `preview_urls: false` so nobody can bypass Cloudflare Access.

3. **Apply the D1 schema migration:**
   ```bash
   npx wrangler d1 migrations apply cal-db --remote
   ```

4. **Deploy:**
   ```bash
   npx wrangler deploy
   ```
   Wrangler automatically runs `node scripts/stage-assets.mjs` to bundle `web/`, `src/core/`, and `data/base-foods-it.json` into `.wrangler-assets/`.

5. **Protect with Cloudflare Access:**
   - In Cloudflare Zero Trust → **Access → Applications → Add an application → Self-hosted**.
   - Set the domain to `cal.yourdomain.com` and create an **Allow** policy for your email address(es).
   - Copy the application's **AUD tag** into `vars.CF_ACCESS_AUD` in `wrangler.jsonc` and re-run `npx wrangler deploy`.

6. **Seed your profile (optional):**
   - **Recommended (zero CLI):** open the app → **Settings → Import / Export JSON** → upload or paste a `ProfileExport` JSON (schema documented at `https://cal.yourdomain.com/AGENTS.md`).
   - **Via D1 CLI:**
     ```bash
     node scripts/import-profile.mjs --email you@example.com --file profile.json --sql > seed.sql
     npx wrangler d1 execute cal-db --remote --file=seed.sql
     ```

## Option 2: Self-Hosted Docker / Node.js 24 + Cloudflare Tunnel

Runs locally or on any VPS with zero exposed host ports — traffic enters strictly through the `cloudflared` sidecar.

1. **Create `.env` from template:**
   ```bash
   cp .env.example .env
   ```
   Set `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `TUNNEL_TOKEN`, `OFF_USER_AGENT`, and `DATA_DIR` (defaults to `./data-vol`).

2. **Start the stack:**
   ```bash
   docker compose up -d --build
   ```
   SQLite runs in WAL mode at `/data/cal.sqlite` (bind-mounted from `DATA_DIR`). Schema migrations in `migrations/` apply automatically on startup.

3. **Seed a profile (optional):**
   ```bash
   docker exec -i cal node scripts/import-profile.mjs \
     --email you@example.com --db /data/cal.sqlite --stdin < profile.json
   ```

4. **Back up SQLite safely (WAL-safe `VACUUM INTO`):**
   ```bash
   docker exec cal bash scripts/backup-sqlite.sh /data/cal.sqlite /data/backups
   ```
   Schedule nightly via cron or systemd timer and include `DATA_DIR/backups` in your backup tool.

## Connecting an AI Agent

Both deployment options share the exact same `/api/agent/*` API and zero-bypass security model.

1. Open Cal in your browser → **Settings → Chiavi API** → enter a label and tap create. Copy the one-time `cal_...` token (only its SHA-256 hash is stored). Self-hosted operators can also run `node scripts/mint-key.mjs --email you@example.com --label agent --db /data/cal.sqlite`.
2. In Cloudflare Zero Trust → **Access → Service Auth → Service Tokens**, create a token (e.g. `cal-agent`) and add a **Service Auth** policy to your `cal` Access application including that token.
3. Configure your CLI environment (or `.env`):
   ```bash
   export CAL_URL=https://cal.yourdomain.com
   export CAL_API_KEY=cal_...
   export CF_ACCESS_CLIENT_ID=...
   export CF_ACCESS_CLIENT_SECRET=...
   ```
4. Use `scripts/cal-cli.mjs` (pure JSON stdout):
   ```bash
   node scripts/cal-cli.mjs context
   node scripts/cal-cli.mjs search pasta
   node scripts/cal-cli.mjs barcode 8001234567890
   node scripts/cal-cli.mjs log --json '{"slot":"pranzo","items":[{"food_id":"base:pasta-di-semola-cruda","grams":100}]}'
   node scripts/cal-cli.mjs edit <entry_id> --json '{"grams":80}'
   node scripts/cal-cli.mjs rm <entry_id>
   node scripts/cal-cli.mjs profile prof:training
   node scripts/cal-cli.mjs days --from 2026-05-01 --to 2026-05-07
   ```

Full `ProfileExport` and API documentation is served directly from the app at `/AGENTS.md` (alias `/agents.md`), and the architecture rules live in [AGENTS.md](AGENTS.md).

## Local development & tests

Run a local dev server without Cloudflare Access:

```bash
ALLOW_DEV_AUTH=1 DEV_USER_EMAIL=demo@example.com DB_PATH=./data-vol/dev.sqlite PORT=8080 node server/index.js
```

Run the full 6-stage offline test suite (PII scan, food catalog validation, core unit tests, Node server tests, Cloudflare Worker + D1 shim tests, headless Chrome E2E):

```bash
bash tests/run.sh
```

Stage 6 exits `75` if Chrome/Chromium is not installed.

## License

[MIT](LICENSE)
