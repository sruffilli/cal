// Node.js node:sqlite adapter implementing the unified async Store interface.
// Applies canonical migrations/*.sql and uses WAL mode.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { timingSafeEqualHex } from './auth.js';
import {
  aggregateDays,
  rowToEntry,
  rowToFood,
  rowToProfile,
  rowToTemplate,
  safeJsonParse,
  validateSyncPayload,
} from './sync-validate.js';

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

export function openDatabase(dbPath = '/data/cal.sqlite', { now = () => Date.now() } = {}) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
  }

  const stmts = {
    ping: db.prepare('SELECT 1 AS ok'),

    selectFoodsSince: db.prepare('SELECT * FROM foods WHERE user_email = ? AND updated_at > ? ORDER BY updated_at ASC'),
    selectEntriesSince: db.prepare('SELECT * FROM entries WHERE user_email = ? AND updated_at > ? ORDER BY updated_at ASC'),
    selectTemplatesSince: db.prepare('SELECT * FROM templates WHERE user_email = ? AND updated_at > ? ORDER BY updated_at ASC'),
    selectProfilesSince: db.prepare('SELECT * FROM profiles WHERE user_email = ? AND updated_at > ? ORDER BY updated_at ASC'),
    selectDayMetaSince: db.prepare('SELECT * FROM day_meta WHERE user_email = ? AND updated_at > ? ORDER BY updated_at ASC'),
    selectUserPrefsSince: db.prepare('SELECT * FROM user_prefs WHERE user_email = ? AND updated_at > ?'),

    getFoodTs: db.prepare('SELECT updated_at FROM foods WHERE user_email = ? AND id = ?'),
    getEntryTs: db.prepare('SELECT updated_at FROM entries WHERE user_email = ? AND id = ?'),
    getTemplateTs: db.prepare('SELECT updated_at FROM templates WHERE user_email = ? AND id = ?'),
    getProfileTs: db.prepare('SELECT updated_at FROM profiles WHERE user_email = ? AND id = ?'),
    getDayMetaTs: db.prepare('SELECT updated_at FROM day_meta WHERE user_email = ? AND day = ?'),
    getUserPrefsTs: db.prepare('SELECT updated_at FROM user_prefs WHERE user_email = ?'),

    upsertFood: db.prepare(`
      INSERT INTO foods (
        user_email, id, name, brand, barcode, source, state, per_unit,
        kcal, carbs, protein, fat, sat_fat, salt,
        servings_json, tags_json, last_grams, use_count, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_email, id) DO UPDATE SET
        name = excluded.name, brand = excluded.brand, barcode = excluded.barcode,
        source = excluded.source, state = excluded.state, per_unit = excluded.per_unit,
        kcal = excluded.kcal, carbs = excluded.carbs, protein = excluded.protein,
        fat = excluded.fat, sat_fat = excluded.sat_fat, salt = excluded.salt,
        servings_json = excluded.servings_json, tags_json = excluded.tags_json,
        last_grams = excluded.last_grams, use_count = excluded.use_count,
        updated_at = excluded.updated_at, deleted_at = excluded.deleted_at
    `),
    upsertEntry: db.prepare(`
      INSERT INTO entries (
        user_email, id, day, slot, food_id, name, grams, unit_label,
        kcal, carbs, protein, fat, sat_fat, salt,
        tags_json, template_id, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_email, id) DO UPDATE SET
        day = excluded.day, slot = excluded.slot, food_id = excluded.food_id,
        name = excluded.name, grams = excluded.grams, unit_label = excluded.unit_label,
        kcal = excluded.kcal, carbs = excluded.carbs, protein = excluded.protein,
        fat = excluded.fat, sat_fat = excluded.sat_fat, salt = excluded.salt,
        tags_json = excluded.tags_json, template_id = excluded.template_id,
        updated_at = excluded.updated_at, deleted_at = excluded.deleted_at
    `),
    upsertTemplate: db.prepare(`
      INSERT INTO templates (
        user_email, id, name, default_slot, items_json, tags_json, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_email, id) DO UPDATE SET
        name = excluded.name, default_slot = excluded.default_slot,
        items_json = excluded.items_json, tags_json = excluded.tags_json,
        updated_at = excluded.updated_at, deleted_at = excluded.deleted_at
    `),
    upsertProfile: db.prepare(`
      INSERT INTO profiles (
        user_email, id, name, kcal, protein, carbs, fat, stretch_protein, sort_order, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_email, id) DO UPDATE SET
        name = excluded.name, kcal = excluded.kcal, protein = excluded.protein,
        carbs = excluded.carbs, fat = excluded.fat, stretch_protein = excluded.stretch_protein,
        sort_order = excluded.sort_order, updated_at = excluded.updated_at, deleted_at = excluded.deleted_at
    `),
    upsertDayMeta: db.prepare(`
      INSERT INTO day_meta (user_email, day, profile_id, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_email, day) DO UPDATE SET
        profile_id = excluded.profile_id, updated_at = excluded.updated_at
    `),
    upsertUserPrefs: db.prepare(`
      INSERT INTO user_prefs (user_email, prefs_json, tags_json, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_email) DO UPDATE SET
        prefs_json = excluded.prefs_json, tags_json = excluded.tags_json, updated_at = excluded.updated_at
    `),

    selectActiveEntriesRange: db.prepare(`
      SELECT * FROM entries
      WHERE user_email = ? AND deleted_at IS NULL AND day >= ? AND day <= ?
      ORDER BY day ASC, updated_at ASC
    `),
    selectDayMetaRange: db.prepare(`
      SELECT day, profile_id FROM day_meta
      WHERE user_email = ? AND day >= ? AND day <= ?
    `),

    getOffCache: db.prepare('SELECT payload_json, status, fetched_at FROM off_cache WHERE ean = ?'),
    upsertOffCache: db.prepare(`
      INSERT INTO off_cache (ean, payload_json, status, fetched_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(ean) DO UPDATE SET
        payload_json = excluded.payload_json, status = excluded.status, fetched_at = excluded.fetched_at
    `),

    listApiKeys: db.prepare(`
      SELECT id, label, key_prefix, created_at, last_used_at, revoked_at
      FROM api_keys WHERE user_email = ? ORDER BY created_at DESC
    `),
    insertApiKey: db.prepare(`
      INSERT INTO api_keys (id, user_email, label, key_prefix, key_hash, created_at, last_used_at, revoked_at)
      VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)
    `),
    revokeApiKey: db.prepare(`
      UPDATE api_keys SET revoked_at = ? WHERE user_email = ? AND id = ? AND revoked_at IS NULL
    `),
    findActiveApiKeyByHash: db.prepare(`
      SELECT id, user_email, label, key_prefix, key_hash, created_at, last_used_at, revoked_at
      FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL LIMIT 1
    `),
    touchApiKeyLastUsed: db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?'),

    selectActiveEntriesForDay: db.prepare(`
      SELECT * FROM entries WHERE user_email = ? AND day = ? AND deleted_at IS NULL ORDER BY updated_at ASC
    `),
    selectActiveEntryById: db.prepare(`
      SELECT * FROM entries WHERE user_email = ? AND id = ? AND deleted_at IS NULL LIMIT 1
    `),
    selectActiveProfileById: db.prepare(`
      SELECT * FROM profiles WHERE user_email = ? AND id = ? AND deleted_at IS NULL LIMIT 1
    `),

    getRateLimit: db.prepare('SELECT count, window_start FROM rate_limits WHERE bucket_key = ?'),
    upsertRateLimit: db.prepare(`
      INSERT INTO rate_limits (bucket_key, count, window_start)
      VALUES (?, ?, ?)
      ON CONFLICT(bucket_key) DO UPDATE SET
        count = excluded.count, window_start = excluded.window_start
    `),
  };

  async function healthCheck() {
    return stmts.ping.get()?.ok === 1;
  }

  async function getSyncSince(userEmail, since = 0) {
    const sinceMs = Number.isFinite(since) ? Math.trunc(since) : 0;
    const foods = stmts.selectFoodsSince.all(userEmail, sinceMs).map(rowToFood);
    const entries = stmts.selectEntriesSince.all(userEmail, sinceMs).map(rowToEntry);
    const templates = stmts.selectTemplatesSince.all(userEmail, sinceMs).map(rowToTemplate);
    const profiles = stmts.selectProfilesSince.all(userEmail, sinceMs).map(rowToProfile);
    const day_meta = stmts.selectDayMetaSince.all(userEmail, sinceMs).map((r) => ({
      day: r.day,
      profile_id: r.profile_id,
      updated_at: r.updated_at,
    }));
    const prefsRow = stmts.selectUserPrefsSince.get(userEmail, sinceMs);
    const user_prefs = prefsRow
      ? {
          prefs: safeJsonParse(prefsRow.prefs_json, {}),
          tags: safeJsonParse(prefsRow.tags_json, []),
          updated_at: prefsRow.updated_at,
        }
      : null;
    return { server_time: now(), foods, entries, templates, profiles, day_meta, user_prefs };
  }

  async function applySync(userEmail, payload) {
    const clean = validateSyncPayload(payload);
    const applied = { foods: 0, entries: 0, templates: 0, profiles: 0, day_meta: 0, user_prefs: 0 };
    const skipped = { foods: 0, entries: 0, templates: 0, profiles: 0, day_meta: 0, user_prefs: 0 };

    db.exec('BEGIN IMMEDIATE;');
    try {
      for (const f of clean.foods) {
        const existing = stmts.getFoodTs.get(userEmail, f.id);
        if (existing && f.updated_at < existing.updated_at) { skipped.foods += 1; continue; }
        stmts.upsertFood.run(
          userEmail, f.id, f.name, f.brand, f.barcode, f.source, f.state, f.per_unit,
          f.kcal, f.carbs, f.protein, f.fat, f.sat_fat, f.salt,
          JSON.stringify(f.servings), JSON.stringify(f.tags), f.last_grams, f.use_count, f.updated_at, f.deleted_at,
        );
        applied.foods += 1;
      }
      for (const e of clean.entries) {
        const existing = stmts.getEntryTs.get(userEmail, e.id);
        if (existing && e.updated_at < existing.updated_at) { skipped.entries += 1; continue; }
        stmts.upsertEntry.run(
          userEmail, e.id, e.day, e.slot, e.food_id, e.name, e.grams, e.unit_label,
          e.kcal, e.carbs, e.protein, e.fat, e.sat_fat, e.salt,
          JSON.stringify(e.tags), e.template_id, e.updated_at, e.deleted_at,
        );
        applied.entries += 1;
      }
      for (const t of clean.templates) {
        const existing = stmts.getTemplateTs.get(userEmail, t.id);
        if (existing && t.updated_at < existing.updated_at) { skipped.templates += 1; continue; }
        stmts.upsertTemplate.run(
          userEmail, t.id, t.name, t.default_slot, JSON.stringify(t.items), JSON.stringify(t.tags), t.updated_at, t.deleted_at,
        );
        applied.templates += 1;
      }
      for (const p of clean.profiles) {
        const existing = stmts.getProfileTs.get(userEmail, p.id);
        if (existing && p.updated_at < existing.updated_at) { skipped.profiles += 1; continue; }
        stmts.upsertProfile.run(
          userEmail, p.id, p.name, p.kcal, p.protein, p.carbs, p.fat, p.stretch_protein, p.sort_order, p.updated_at, p.deleted_at,
        );
        applied.profiles += 1;
      }
      for (const dm of clean.dayMeta) {
        const existing = stmts.getDayMetaTs.get(userEmail, dm.day);
        if (existing && dm.updated_at < existing.updated_at) { skipped.day_meta += 1; continue; }
        stmts.upsertDayMeta.run(userEmail, dm.day, dm.profile_id, dm.updated_at);
        applied.day_meta += 1;
      }
      if (clean.userPrefs) {
        const existing = stmts.getUserPrefsTs.get(userEmail);
        if (existing && clean.userPrefs.updated_at < existing.updated_at) {
          skipped.user_prefs += 1;
        } else {
          stmts.upsertUserPrefs.run(
            userEmail, JSON.stringify(clean.userPrefs.prefs), JSON.stringify(clean.userPrefs.tags), clean.userPrefs.updated_at,
          );
          applied.user_prefs += 1;
        }
      }
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
    return { server_time: now(), applied, skipped };
  }

  async function getDays(userEmail, fromDay, toDay) {
    const entryRows = stmts.selectActiveEntriesRange.all(userEmail, fromDay, toDay);
    const metaRows = stmts.selectDayMetaRange.all(userEmail, fromDay, toDay);
    return aggregateDays(entryRows, metaRows);
  }

  async function getOffCache(ean) {
    const row = stmts.getOffCache.get(ean);
    if (!row) return null;
    return { payload: safeJsonParse(row.payload_json, null), status: row.status, fetched_at: row.fetched_at };
  }

  async function setOffCache(ean, payload, status, fetchedAt = now()) {
    stmts.upsertOffCache.run(ean, JSON.stringify(payload), status, Math.trunc(fetchedAt));
  }

  async function listApiKeys(userEmail) {
    return stmts.listApiKeys.all(userEmail).map((r) => ({
      id: r.id,
      label: r.label,
      key_prefix: r.key_prefix,
      created_at: r.created_at,
      last_used_at: r.last_used_at,
      revoked_at: r.revoked_at,
    }));
  }

  async function createApiKey(userEmail, { id, label, key_prefix, key_hash, created_at = now() }) {
    stmts.insertApiKey.run(id, userEmail, label, key_prefix, key_hash, Math.trunc(created_at));
    return { id, label, key_prefix, created_at: Math.trunc(created_at), last_used_at: null, revoked_at: null };
  }

  async function revokeApiKey(userEmail, id, nowMs = now()) {
    const info = stmts.revokeApiKey.run(Math.trunc(nowMs), userEmail, id);
    return (info?.changes || 0) > 0;
  }

  async function findActiveApiKeyByHash(keyHash, nowMs = now()) {
    if (typeof keyHash !== 'string' || !/^[a-f0-9]{64}$/i.test(keyHash)) return null;
    const row = stmts.findActiveApiKeyByHash.get(keyHash.toLowerCase());
    if (!row || !timingSafeEqualHex(row.key_hash, keyHash)) return null;
    if (row.last_used_at == null || nowMs - row.last_used_at >= 60_000) {
      stmts.touchApiKeyLastUsed.run(Math.trunc(nowMs), row.id);
      row.last_used_at = Math.trunc(nowMs);
    }
    return {
      id: row.id,
      user_email: row.user_email,
      label: row.label,
      key_prefix: row.key_prefix,
      created_at: row.created_at,
      last_used_at: row.last_used_at,
      revoked_at: row.revoked_at,
    };
  }

  async function listActiveEntriesForDay(userEmail, day) {
    return stmts.selectActiveEntriesForDay.all(userEmail, day).map(rowToEntry);
  }

  async function getActiveEntryById(userEmail, id) {
    const row = stmts.selectActiveEntryById.get(userEmail, id);
    return row ? rowToEntry(row) : null;
  }

  async function getActiveProfileById(userEmail, id) {
    const row = stmts.selectActiveProfileById.get(userEmail, id);
    return row ? rowToProfile(row) : null;
  }

  async function checkRateLimit(bucketKey, maxHits, windowMs, nowMs = now(), increment = true) {
    const row = stmts.getRateLimit.get(bucketKey);
    if (!row || nowMs - row.window_start >= windowMs) {
      if (increment) {
        stmts.upsertRateLimit.run(bucketKey, 1, Math.trunc(nowMs));
      }
      return { allowed: true, retryAfterS: 0 };
    }
    if (row.count >= maxHits) {
      const retryAfterS = Math.max(1, Math.ceil((row.window_start + windowMs - nowMs) / 1000));
      return { allowed: false, retryAfterS };
    }
    if (increment) {
      stmts.upsertRateLimit.run(bucketKey, row.count + 1, row.window_start);
    }
    return { allowed: true, retryAfterS: 0 };
  }

  function close() {
    db.close();
  }

  return {
    healthCheck,
    getSyncSince,
    applySync,
    getDays,
    getOffCache,
    setOffCache,
    listApiKeys,
    createApiKey,
    revokeApiKey,
    findActiveApiKeyByHash,
    listActiveEntriesForDay,
    getActiveEntryById,
    getActiveProfileById,
    checkRateLimit,
    close,
  };
}
