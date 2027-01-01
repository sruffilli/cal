-- Canonical SQLite / Cloudflare D1 schema for Cal (zero-dependency dual-runtime).
-- Applied identically by server/db-node.js (node:sqlite WAL) and Wrangler D1 migrations.

CREATE TABLE IF NOT EXISTS foods (
  user_email TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  brand TEXT,
  barcode TEXT,
  source TEXT NOT NULL,
  state TEXT NOT NULL,
  per_unit TEXT NOT NULL,
  kcal REAL NOT NULL,
  carbs REAL NOT NULL,
  protein REAL NOT NULL,
  fat REAL NOT NULL,
  sat_fat REAL,
  salt REAL,
  servings_json TEXT NOT NULL,
  tags_json TEXT NOT NULL,
  last_grams REAL,
  use_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  PRIMARY KEY (user_email, id)
);
CREATE INDEX IF NOT EXISTS idx_foods_user_updated ON foods (user_email, updated_at);
CREATE INDEX IF NOT EXISTS idx_foods_user_barcode ON foods (user_email, barcode);

CREATE TABLE IF NOT EXISTS entries (
  user_email TEXT NOT NULL,
  id TEXT NOT NULL,
  day TEXT NOT NULL,
  slot TEXT NOT NULL,
  food_id TEXT,
  name TEXT NOT NULL,
  grams REAL,
  unit_label TEXT,
  kcal REAL NOT NULL,
  carbs REAL NOT NULL,
  protein REAL NOT NULL,
  fat REAL NOT NULL,
  sat_fat REAL,
  salt REAL,
  tags_json TEXT NOT NULL,
  template_id TEXT,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  PRIMARY KEY (user_email, id)
);
CREATE INDEX IF NOT EXISTS idx_entries_user_day ON entries (user_email, day);
CREATE INDEX IF NOT EXISTS idx_entries_user_updated ON entries (user_email, updated_at);

CREATE TABLE IF NOT EXISTS templates (
  user_email TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  default_slot TEXT,
  items_json TEXT NOT NULL,
  tags_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  PRIMARY KEY (user_email, id)
);
CREATE INDEX IF NOT EXISTS idx_templates_user_updated ON templates (user_email, updated_at);

CREATE TABLE IF NOT EXISTS profiles (
  user_email TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  kcal REAL NOT NULL,
  protein REAL NOT NULL,
  carbs REAL NOT NULL,
  fat REAL NOT NULL,
  stretch_protein REAL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  PRIMARY KEY (user_email, id)
);
CREATE INDEX IF NOT EXISTS idx_profiles_user_updated ON profiles (user_email, updated_at);

CREATE TABLE IF NOT EXISTS day_meta (
  user_email TEXT NOT NULL,
  day TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_email, day)
);
CREATE INDEX IF NOT EXISTS idx_day_meta_user_updated ON day_meta (user_email, updated_at);

CREATE TABLE IF NOT EXISTS user_prefs (
  user_email TEXT PRIMARY KEY,
  prefs_json TEXT NOT NULL,
  tags_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS off_cache (
  ean TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  user_email TEXT NOT NULL,
  label TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_api_keys_user_created ON api_keys (user_email, created_at);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);
