# Cal — Agent Configuration & ProfileExport JSON Guide

Cal is a generic, local-first calorie and macro tracking Progressive Web App (PWA) designed for fast daily logging on mobile and desktop. Personalization (macro targets, day profiles, custom foods, meal templates, display preferences, and custom cap tags) lives entirely in user data rather than hardcoded rules.

Use this guide when authoring or updating a `ProfileExport` JSON configuration for a user.

## 1. Quick Workflow

1. **Fetch a bundled base catalog** (`GET /data/base-foods-en.json` or `GET /data/base-foods-it.json`) to reuse verified `base:*` food IDs instead of duplicating common raw ingredients. Both catalogs share identical IDs, macros, categories, and serving weights.
2. **Build a `ProfileExport` v1 JSON object** following the exact contract below.
3. **Validate macro sanity** before handing the file to the user (use `null` for unknown `sat_fat` / `salt`; never fabricate values).
4. **Import the JSON:**
   - **Browser / PWA UI:** `Settings → Import / Export JSON → Carica .json` (or paste into the textarea and tap `Importa profilo JSON`). Imports merge idempotently by `id` (`mergeProfileImport`) and **never delete logged diary entries**.
   - **Self-hosted CLI (server operator):**
     ```bash
     docker exec -i cal node scripts/import-profile.mjs \
       --email user@example.com --db /data/cal.sqlite --stdin < profile.json
     ```
     Also supports `--file <path>`. Email is normalized to lowercase. Re-running with the same IDs updates those records idempotently without duplicating rows.

## 2. `ProfileExport` v1 Schema

Top-level JSON object:

| Field | Type | Required | Description |
|---|---|---|---|
| `version` | `1` | Yes | Schema version; must be integer `1`. |
| `exported_at` | `integer` | Yes | Epoch timestamp in milliseconds (e.g. `1798761600000`). |
| `prefs` | `object` | No | Display and UX preferences (defaults apply when omitted). |
| `tags` | `TagDef[]` | No | Optional custom tag definitions with optional daily count limits. |
| `profiles` | `Profile[]` | No | Daily target profiles (`>= 2` active profiles enables the day-profile selector in `Oggi`). |
| `foods` | `Food[]` | No | Custom/packaged foods added to the user's personal catalog. |
| `templates` | `Template[]` | No | Saved multi-item meals or single-item presets (supports `½×`, `1×`, `2×` logging). |

### Enums & Formatting Conventions

- **`MEAL_SLOTS`:** `'breakfast' | 'lunch' | 'dinner' | 'snacks'` (legacy Italian aliases `'colazione' | 'pranzo' | 'cena' | 'spuntini'` are accepted and normalized transparently on read/write/sync/import)
- **`SUPPORTED_LOCALES`:** `'en' | 'it'` (default `'en'`)
- **`FOOD_STATES`:** `'raw' | 'dry' | 'cooked' | 'ready'`
- **`FOOD_SOURCES`:** `'base' | 'custom' | 'off' | 'off_override'` (use `'custom'` for user-authored foods; `'base'` is reserved for the bundled catalog)
- **`PER_UNITS`:** `'100g' | '100ml'`
- **Timestamps (`exported_at`, `updated_at`, `deleted_at`):** integer epoch milliseconds. Set `deleted_at: null` for active records (non-null acts as a sync tombstone).
- **Dates (`day`):** local calendar date `'YYYY-MM-DD'`.
- **Numbers:** JSON numbers are preferred. The validator also accepts defensive decimal strings (including Italian comma decimals like `"1,5"`).

### `prefs`

| Field | Type | Default | Description |
|---|---|---|---|
| `proteinFirst` | `boolean` | `false` | Makes **Proteine** the primary ring in the `Oggi` HUD (with Calorie secondary). |
| `neutralColors` | `boolean` | `true` | Uses calm neutral colors when exceeding calorie target instead of red. |
| `showSatSalt` | `boolean` | `false` | Exposes saturated fat & salt detail in the expandable HUD panel. |
| `defaultMealByClock` | `boolean` | `true` | Pre-selects meal slot by clock hour (`<10:30` breakfast, `<15:00` lunch, `<18:30` snacks, else dinner). |
| `lang` | `'auto' \| 'en' \| 'it'` | `'auto'` | UI language and base food catalog locale (`'auto'` follows browser language, picking `'it'` for `it*` else `'en'`). |

### `tags[]` (`TagDef`)

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Unique slug (e.g. `'caffeine'`, `'high-salt'`). |
| `label` | `string` | Yes | Short display name. |
| `icon` | `string` | No | Optional emoji or short symbol (defaults to `''`). |
| `dailyMax` | `integer \| null` | No | Optional daily item-count limit (non-negative integer or `null` for unlimited). |

### `profiles[]` (`Profile`)

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Stable unique ID (e.g. `'prof:rest'`, `'prof:training'`). |
| `name` | `string` | Yes | Display name shown in the `Oggi` profile switcher. |
| `kcal` | `number` | Yes | Daily calorie target (non-negative; rounded to integer). |
| `protein` | `number` | Yes | Daily protein target in grams (non-negative; rounded to 1 decimal). |
| `carbs` | `number` | Yes | Daily carbohydrate target in grams. |
| `fat` | `number` | Yes | Daily fat target in grams. |
| `stretch_protein` | `number \| null` | No | Optional secondary protein tick mark on the protein ring. |
| `sort_order` | `integer` | No | Display order ascending (defaults to `0`). |
| `updated_at` | `integer` | Yes | Epoch ms. |
| `deleted_at` | `integer \| null` | No | `null` when active. |

### `foods[]` (`Food`)

All macro values on `Food` are **per `100g` (or `100ml`)**.

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Stable unique ID (prefix custom items with `custom:`). |
| `name` | `string` | Yes | Food display name. |
| `brand` | `string \| null` | No | Brand name or `null`. |
| `aliases` | `string[]` | No | Extra search keywords / synonyms. |
| `category` | `string \| null` | No | Optional category label. |
| `barcode` | `string \| null` | No | EAN-8/EAN-13/UPC-A digits or `null`. |
| `source` | `string` | No | `'custom'` (default), `'off'`, `'off_override'`, or `'base'`. |
| `state` | `string` | No | `'ready'` (default), `'raw'`, `'dry'`, or `'cooked'`. |
| `per_unit` | `string` | No | `'100g'` (default) or `'100ml'`. |
| `kcal` | `number` | Yes | Energy per `100g`/`100ml` (non-negative). |
| `carbs` | `number` | Yes | Carbohydrates per `100g`/`100ml`. |
| `protein` | `number` | Yes | Protein per `100g`/`100ml`. |
| `fat` | `number` | Yes | Fat per `100g`/`100ml`. |
| `sat_fat` | `number \| null` | No | Saturated fat per `100g`/`100ml`, or `null` if unknown. |
| `salt` | `number \| null` | No | Salt (not sodium) in grams per `100g`/`100ml`, or `null` if unknown. |
| `servings` | `{ label: string, grams: number }[]` | No | Quick portion chips (`grams > 0`). |
| `tags` | `string[]` | No | Tag IDs referencing `tags[].id`. |
| `last_grams` | `number \| null` | No | Default pre-filled quantity (`> 0` or `null`). |
| `use_count` | `integer` | No | Frecency counter (non-negative integer, default `0`). |
| `updated_at` | `integer` | Yes | Epoch ms. |
| `deleted_at` | `integer \| null` | No | `null` when active. |

### `templates[]` (`Template`)

Template items store **snapshotted macros for the specified `grams`**, not per-100g densities. When logging a template, if `food_id` resolves in the local catalog (`base:*` or `custom:*`), Cal recalculates scaled macros from that food record; otherwise it scales the snapshotted item macros directly.

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | `string` | Yes | Stable unique ID (prefix with `tpl:`). |
| `name` | `string` | Yes | Meal name (natural numeric sorting handles prefixes like `1 · ...`, `2 · ...`, `10 · ...`). |
| `default_slot` | `string \| null` | No | One of `MEAL_SLOTS` or `null`. |
| `items` | `TemplateItem[]` | Yes | Array of meal items (see below). |
| `tags` | `string[]` | No | Tags applied to every logged entry from this template. |
| `updated_at` | `integer` | Yes | Epoch ms. |
| `deleted_at` | `integer \| null` | No | `null` when active. |

Each `TemplateItem`:

| Field | Type | Required | Description |
|---|---|---|---|
| `food_id` | `string \| null` | No | Linked `base:*` or `custom:*` food ID, or `null` for standalone snapshot. |
| `name` | `string` | Yes | Item display name. |
| `grams` | `number` | Yes | Portion weight in grams (or ml for `100ml` items). |
| `unit_label` | `string \| null` | No | Human serving label (e.g. `'1 cup'`, `'2 slices'`) or `null` (avoid repeating `"80 g"` when `grams` is already `80`). |
| `kcal`, `carbs`, `protein`, `fat` | `number` | Yes | Total macros **for this portion** (`grams`), non-negative. |
| `sat_fat`, `salt` | `number \| null` | No | Portion saturated fat / salt, or `null` if unknown. |
| `tags` | `string[]` | No | Item-level tag IDs merged with template-level tags on log. |

## 3. Macro Sanity Bounds (`checkMacroSanity`)

Verify every `Food` (per `100g`/`100ml`) against these bounds:

- No missing or negative `kcal`, `carbs`, `protein`, `fat`, `sat_fat`, or `salt`.
- `carbs + protein + fat <= 105` (`macro_sum_exceeds_105`).
- If `sat_fat != null`: `sat_fat <= fat + 0.5` (`sat_fat_exceeds_fat`).
- Atwater consistency: `|kcal - (4*carbs + 4*protein + 9*fat)| / max(kcal, 50) <= 0.35` (`atwater_mismatch`).
- **Never fabricate missing micronutrients:** use `null` for unknown `sat_fat` or `salt` rather than guessing `0`.

## 4. Bundled Base Foods & Raw/Dry Conventions

- `GET /data/base-foods-en.json` and `GET /data/base-foods-it.json` return `{ version: 1, source_attribution, foods: [...] }` containing **233 verified staples** derived from ANSES CIQUAL 2025 (Etalab) and USDA FoodData Central (CC0), keyed with identical `base:*` IDs (e.g. `base:pasta-di-semola-cruda`, `base:riso-basmati-crudo`, `base:petto-di-pollo-crudo`, `base:olio-extra-vergine-di-oliva`).
- **Default kitchen convention:** log pasta, rice, and grains **dry (`state: 'dry'`)**, and fresh meat/fish **raw (`state: 'raw'`)**, unless a food is explicitly precooked (`state: 'cooked'` or `'ready'`).
- **Avoid duplicating `base:*` items** in `foods[]`. Reference `base:*` IDs directly inside `templates[].items[].food_id`, and add `foods[]` entries only for packaged/custom items or custom label overrides.
- When importing an updated JSON, keep existing `id` values stable so Cal updates records in place rather than creating duplicates.

## 5. Minimal Valid `ProfileExport` Example

```json
{
  "version": 1,
  "exported_at": 1798761600000,
  "prefs": {
    "proteinFirst": true,
    "neutralColors": true,
    "showSatSalt": false,
    "defaultMealByClock": true,
    "lang": "en"
  },
  "tags": [
    {
      "id": "high-salt",
      "label": "High salt",
      "icon": "🧂",
      "dailyMax": 1
    }
  ],
  "profiles": [
    {
      "id": "prof:rest",
      "name": "Rest",
      "kcal": 2000,
      "protein": 130,
      "carbs": 210,
      "fat": 70,
      "stretch_protein": 145,
      "sort_order": 0,
      "updated_at": 1798761600000,
      "deleted_at": null
    },
    {
      "id": "prof:active",
      "name": "Active",
      "kcal": 2400,
      "protein": 130,
      "carbs": 295,
      "fat": 78,
      "stretch_protein": 145,
      "sort_order": 1,
      "updated_at": 1798761600000,
      "deleted_at": null
    }
  ],
  "foods": [
    {
      "id": "custom:protein-yogurt",
      "name": "Protein yogurt",
      "brand": null,
      "aliases": ["yogurt", "high protein"],
      "category": "latticini",
      "barcode": null,
      "source": "custom",
      "state": "ready",
      "per_unit": "100g",
      "kcal": 98,
      "carbs": 4.0,
      "protein": 10.0,
      "fat": 4.5,
      "sat_fat": 2.9,
      "salt": 0.12,
      "servings": [
        { "label": "1 cup", "grams": 150 }
      ],
      "tags": [],
      "last_grams": 150,
      "use_count": 0,
      "updated_at": 1798761600000,
      "deleted_at": null
    }
  ],
  "templates": [
    {
      "id": "tpl:pasta-chicken",
      "name": "1 · Pasta and chicken",
      "default_slot": "lunch",
      "items": [
        {
          "food_id": "base:pasta-di-semola-cruda",
          "name": "Pasta di semola (cruda)",
          "grams": 80,
          "unit_label": null,
          "kcal": 282,
          "carbs": 57.8,
          "protein": 10.0,
          "fat": 1.2,
          "sat_fat": 0.2,
          "salt": 0.0,
          "tags": []
        },
        {
          "food_id": "base:petto-di-pollo-crudo",
          "name": "Petto di pollo (crudo)",
          "grams": 150,
          "unit_label": null,
          "kcal": 165,
          "carbs": 0.0,
          "protein": 34.7,
          "fat": 2.7,
          "sat_fat": 0.8,
          "salt": 0.2,
          "tags": []
        }
      ],
      "tags": [],
      "updated_at": 1798761600000,
      "deleted_at": null
    }
  ]
}
```

## 6. Authenticated HTTP API Overview

All `/api/*` endpoints (except `GET /api/health`) require a valid Cloudflare Access session (`Cf-Access-Jwt-Assertion`). Tenant isolation is enforced strictly per verified JWT `email`.

| Endpoint | Purpose |
|---|---|
| `GET /api/health` | Unauthenticated internal health check (`{ ok, db, auth_mode }`). |
| `GET /api/me` | Returns verified `{ email, server_time }`. |
| `GET /api/days?from=YYYY-MM-DD&to=YYYY-MM-DD` | Per-day macro totals, `profile_id`, and `by_slot` breakdown (default 14 days, max 366). |
| `GET /api/sync?since=<ms>` | Delta sync pull of all user records with `updated_at > since`. |
| `POST /api/sync` | Validated last-write-wins (`updated_at >= existing`) upsert transaction. |
| `GET /api/off/barcode/:ean` | Cached Open Food Facts barcode proxy (`ean` = 8–14 digits). |
| `POST /api/off/search` | Explicit packaged-product search (`{ q, limit?: 1..10, lang?: 'en' \| 'it' }`, rate-limited ≤ 8 req/min/user; `lang` falls back to user `prefs.lang` → `'en'`). |
| `GET /api/keys` / `POST /api/keys` / `DELETE /api/keys/:id` | Interactive Personal API Key management (CF Access User JWT **only**; never Bearer). |

## 7. Agent Logging API (`/api/agent/*`)

Agents can search, read daily context, log meals, edit entries, delete entries, and switch day profiles using a **revocable Personal API Key** (`Authorization: Bearer cal_...`), generated in `Settings → API keys` (or via `scripts/mint-key.mjs`). When the deployment sits behind Cloudflare Access without bypasses, also send `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers from a Cloudflare Service Token.

| Endpoint | Purpose |
|---|---|
| `GET /api/agent/context?day=YYYY-MM-DD` | One-call orientation: `active_profile`, `summary` (`totals`, `targets`, `remaining`, `by_slot`, `tagCounts`), `entries[]`, `profiles[]`, `templates[]`, `tags[]`, `prefs`. |
| `GET /api/agent/search?q=...&off=0\|1&ean=...&limit=...&lang=en\|it` | Instant local search across user foods, localized `base:*` foods, and templates. Pass `ean=` for OFF barcode lookup, or `off=1` for explicit rate-limited OFF text search. |
| `POST /api/agent/log` | `{ day?, slot?, items: [...], lang? }` — resolves macros server-side via `src/core/` (accepts canonical EN slots and legacy IT aliases, resolves `base:*` across both catalogs), returns structured dry/cooked warnings, writes atomically, returns `201 { day, slot, entries, warnings, summary }`. |
| `PATCH /api/agent/entries/:id` | Updates `grams` (recomputes macros via `food_id` or ratio), `slot`, `day`, `name`, `unit_label`, or direct macros; returns `{ entry, summary }`. |
| `DELETE /api/agent/entries/:id` | Soft-delete tombstone (`deleted_at = now()`) so installed PWAs sync removal cleanly; returns `{ deleted, day, summary }`. |
| `PUT /api/agent/day/:day/profile` | `{ profile_id }` switches the day target profile; returns `{ day, profile_id, summary }`. |
| `GET /api/agent/days?from=YYYY-MM-DD&to=YYYY-MM-DD` | Multi-day macro rollups (default 14 days, max 366). |

### Three-Case Meal Logging Rule

1. **Undivided restaurant / composite dish** (e.g. *"1 generous plate of carbonara"*, *"pizza margherita"*): log **1 single composite entry** (`{ name, kcal, protein, carbs, fat, sat_fat?, salt?, unit_label }`) with an honest estimate.
2. **Explicitly stated ingredients** (e.g. *"120g pasta, 50g guanciale, 2 eggs"*): log **N entries** using `{ food_id, grams }` (or `{ food_id, amount, unit }`) so the server calculates exact macros and keeps each ingredient individually editable.
3. **Saved template match** (e.g. *"usual breakfast"*): log `{ template_id, scale? }` so the server expands the template cleanly and the UI groups it.

**Auto-log rule:** When the user states they ate something, log immediately and reply concisely with (1) what was logged + key assumptions, (2) updated day totals & protein remaining from `summary`, and (3) a quick adjust/undo offer. Skip logging only for hypothetical nutrition questions.

Static documentation and catalog endpoints: `GET /AGENTS.md` (alias `/agents.md`), `GET /data/base-foods-en.json`, and `GET /data/base-foods-it.json`.
