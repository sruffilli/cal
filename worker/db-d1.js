// Cloudflare D1 adapter implementing the unified async Store interface.
// Zero node:* imports — uses D1 prepare/bind/first/all/run and atomic batch().

import { timingSafeEqualHex } from '../server/auth.js';
import {
  aggregateDays,
  rowToEntry,
  rowToFood,
  rowToProfile,
  rowToTemplate,
  safeJsonParse,
  validateSyncPayload,
} from '../server/sync-validate.js';

export function createD1Store(d1, { now = () => Date.now() } = {}) {
  async function healthCheck() {
    const row = await d1.prepare('SELECT 1 AS ok').first();
    return row?.ok === 1;
  }

  async function getSyncSince(userEmail, since = 0) {
    const sinceMs = Number.isFinite(since) ? Math.trunc(since) : 0;
    const [foodsRes, entriesRes, templatesRes, profilesRes, dayMetaRes, prefsRow] = await Promise.all([
      d1.prepare('SELECT * FROM foods WHERE user_email = ? AND updated_at > ? ORDER BY updated_at ASC').bind(userEmail, sinceMs).all(),
      d1.prepare('SELECT * FROM entries WHERE user_email = ? AND updated_at > ? ORDER BY updated_at ASC').bind(userEmail, sinceMs).all(),
      d1.prepare('SELECT * FROM templates WHERE user_email = ? AND updated_at > ? ORDER BY updated_at ASC').bind(userEmail, sinceMs).all(),
      d1.prepare('SELECT * FROM profiles WHERE user_email = ? AND updated_at > ? ORDER BY updated_at ASC').bind(userEmail, sinceMs).all(),
      d1.prepare('SELECT * FROM day_meta WHERE user_email = ? AND updated_at > ? ORDER BY updated_at ASC').bind(userEmail, sinceMs).all(),
      d1.prepare('SELECT * FROM user_prefs WHERE user_email = ? AND updated_at > ?').bind(userEmail, sinceMs).first(),
    ]);

    return {
      server_time: now(),
      foods: (foodsRes?.results || []).map(rowToFood),
      entries: (entriesRes?.results || []).map(rowToEntry),
      templates: (templatesRes?.results || []).map(rowToTemplate),
      profiles: (profilesRes?.results || []).map(rowToProfile),
      day_meta: (dayMetaRes?.results || []).map((r) => ({
        day: r.day,
        profile_id: r.profile_id,
        updated_at: r.updated_at,
      })),
      user_prefs: prefsRow
        ? {
            prefs: safeJsonParse(prefsRow.prefs_json, {}),
            tags: safeJsonParse(prefsRow.tags_json, []),
            updated_at: prefsRow.updated_at,
          }
        : null,
    };
  }

  async function applySync(userEmail, payload) {
    const clean = validateSyncPayload(payload);
    const applied = { foods: 0, entries: 0, templates: 0, profiles: 0, day_meta: 0, user_prefs: 0 };
    const skipped = { foods: 0, entries: 0, templates: 0, profiles: 0, day_meta: 0, user_prefs: 0 };

    // Conditional LWW upsert via WHERE excluded.updated_at >= table.updated_at
    // executes atomically inside a single D1 batch() transaction.
    const stmts = [];
    const meta = [];

    for (const f of clean.foods) {
      meta.push('foods');
      stmts.push(
        d1.prepare(`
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
          WHERE excluded.updated_at >= foods.updated_at
        `).bind(
          userEmail, f.id, f.name, f.brand, f.barcode, f.source, f.state, f.per_unit,
          f.kcal, f.carbs, f.protein, f.fat, f.sat_fat, f.salt,
          JSON.stringify(f.servings), JSON.stringify(f.tags), f.last_grams, f.use_count, f.updated_at, f.deleted_at,
        ),
      );
    }

    for (const e of clean.entries) {
      meta.push('entries');
      stmts.push(
        d1.prepare(`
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
          WHERE excluded.updated_at >= entries.updated_at
        `).bind(
          userEmail, e.id, e.day, e.slot, e.food_id, e.name, e.grams, e.unit_label,
          e.kcal, e.carbs, e.protein, e.fat, e.sat_fat, e.salt,
          JSON.stringify(e.tags), e.template_id, e.updated_at, e.deleted_at,
        ),
      );
    }

    for (const t of clean.templates) {
      meta.push('templates');
      stmts.push(
        d1.prepare(`
          INSERT INTO templates (
            user_email, id, name, default_slot, items_json, tags_json, updated_at, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_email, id) DO UPDATE SET
            name = excluded.name, default_slot = excluded.default_slot,
            items_json = excluded.items_json, tags_json = excluded.tags_json,
            updated_at = excluded.updated_at, deleted_at = excluded.deleted_at
          WHERE excluded.updated_at >= templates.updated_at
        `).bind(
          userEmail, t.id, t.name, t.default_slot, JSON.stringify(t.items), JSON.stringify(t.tags), t.updated_at, t.deleted_at,
        ),
      );
    }

    for (const p of clean.profiles) {
      meta.push('profiles');
      stmts.push(
        d1.prepare(`
          INSERT INTO profiles (
            user_email, id, name, kcal, protein, carbs, fat, stretch_protein, sort_order, updated_at, deleted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_email, id) DO UPDATE SET
            name = excluded.name, kcal = excluded.kcal, protein = excluded.protein,
            carbs = excluded.carbs, fat = excluded.fat, stretch_protein = excluded.stretch_protein,
            sort_order = excluded.sort_order, updated_at = excluded.updated_at, deleted_at = excluded.deleted_at
          WHERE excluded.updated_at >= profiles.updated_at
        `).bind(
          userEmail, p.id, p.name, p.kcal, p.protein, p.carbs, p.fat, p.stretch_protein, p.sort_order, p.updated_at, p.deleted_at,
        ),
      );
    }

    for (const dm of clean.dayMeta) {
      meta.push('day_meta');
      stmts.push(
        d1.prepare(`
          INSERT INTO day_meta (user_email, day, profile_id, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(user_email, day) DO UPDATE SET
            profile_id = excluded.profile_id, updated_at = excluded.updated_at
          WHERE excluded.updated_at >= day_meta.updated_at
        `).bind(userEmail, dm.day, dm.profile_id, dm.updated_at),
      );
    }

    if (clean.userPrefs) {
      meta.push('user_prefs');
      stmts.push(
        d1.prepare(`
          INSERT INTO user_prefs (user_email, prefs_json, tags_json, updated_at)
          VALUES (?, ?, ?, ?)
          ON CONFLICT(user_email) DO UPDATE SET
            prefs_json = excluded.prefs_json, tags_json = excluded.tags_json, updated_at = excluded.updated_at
          WHERE excluded.updated_at >= user_prefs.updated_at
        `).bind(
          userEmail, JSON.stringify(clean.userPrefs.prefs), JSON.stringify(clean.userPrefs.tags), clean.userPrefs.updated_at,
        ),
      );
    }

    if (stmts.length > 0) {
      const results = await d1.batch(stmts);
      for (let i = 0; i < results.length; i += 1) {
        const changes = Number(results[i]?.meta?.changes || 0);
        if (changes > 0) applied[meta[i]] += 1;
        else skipped[meta[i]] += 1;
      }
    }

    return { server_time: now(), applied, skipped };
  }

  async function getDays(userEmail, fromDay, toDay) {
    const [entryRes, metaRes] = await Promise.all([
      d1.prepare(`
        SELECT * FROM entries
        WHERE user_email = ? AND deleted_at IS NULL AND day >= ? AND day <= ?
        ORDER BY day ASC, updated_at ASC
      `).bind(userEmail, fromDay, toDay).all(),
      d1.prepare(`
        SELECT day, profile_id FROM day_meta
        WHERE user_email = ? AND day >= ? AND day <= ?
      `).bind(userEmail, fromDay, toDay).all(),
    ]);
    return aggregateDays(entryRes?.results || [], metaRes?.results || []);
  }

  async function getOffCache(ean) {
    const row = await d1.prepare('SELECT payload_json, status, fetched_at FROM off_cache WHERE ean = ?').bind(ean).first();
    if (!row) return null;
    return { payload: safeJsonParse(row.payload_json, null), status: row.status, fetched_at: row.fetched_at };
  }

  async function setOffCache(ean, payload, status, fetchedAt = now()) {
    await d1.prepare(`
      INSERT INTO off_cache (ean, payload_json, status, fetched_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(ean) DO UPDATE SET
        payload_json = excluded.payload_json, status = excluded.status, fetched_at = excluded.fetched_at
    `).bind(ean, JSON.stringify(payload), status, Math.trunc(fetchedAt)).run();
  }

  async function listApiKeys(userEmail) {
    const res = await d1.prepare(`
      SELECT id, label, key_prefix, created_at, last_used_at, revoked_at
      FROM api_keys WHERE user_email = ? ORDER BY created_at DESC
    `).bind(userEmail).all();
    return (res?.results || []).map((r) => ({
      id: r.id,
      label: r.label,
      key_prefix: r.key_prefix,
      created_at: r.created_at,
      last_used_at: r.last_used_at,
      revoked_at: r.revoked_at,
    }));
  }

  async function createApiKey(userEmail, { id, label, key_prefix, key_hash, created_at = now() }) {
    await d1.prepare(`
      INSERT INTO api_keys (id, user_email, label, key_prefix, key_hash, created_at, last_used_at, revoked_at)
      VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)
    `).bind(id, userEmail, label, key_prefix, key_hash, Math.trunc(created_at)).run();
    return { id, label, key_prefix, created_at: Math.trunc(created_at), last_used_at: null, revoked_at: null };
  }

  async function revokeApiKey(userEmail, id, nowMs = now()) {
    const res = await d1.prepare(`
      UPDATE api_keys SET revoked_at = ? WHERE user_email = ? AND id = ? AND revoked_at IS NULL
    `).bind(Math.trunc(nowMs), userEmail, id).run();
    return Number(res?.meta?.changes || 0) > 0;
  }

  async function findActiveApiKeyByHash(keyHash, nowMs = now()) {
    if (typeof keyHash !== 'string' || !/^[a-f0-9]{64}$/i.test(keyHash)) return null;
    const row = await d1.prepare(`
      SELECT id, user_email, label, key_prefix, key_hash, created_at, last_used_at, revoked_at
      FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL LIMIT 1
    `).bind(keyHash.toLowerCase()).first();
    if (!row || !timingSafeEqualHex(row.key_hash, keyHash)) return null;
    if (row.last_used_at == null || nowMs - row.last_used_at >= 60_000) {
      await d1.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').bind(Math.trunc(nowMs), row.id).run();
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
    const res = await d1.prepare(`
      SELECT * FROM entries WHERE user_email = ? AND day = ? AND deleted_at IS NULL ORDER BY updated_at ASC
    `).bind(userEmail, day).all();
    return (res?.results || []).map(rowToEntry);
  }

  async function getActiveEntryById(userEmail, id) {
    const row = await d1.prepare(`
      SELECT * FROM entries WHERE user_email = ? AND id = ? AND deleted_at IS NULL LIMIT 1
    `).bind(userEmail, id).first();
    return row ? rowToEntry(row) : null;
  }

  async function getActiveProfileById(userEmail, id) {
    const row = await d1.prepare(`
      SELECT * FROM profiles WHERE user_email = ? AND id = ? AND deleted_at IS NULL LIMIT 1
    `).bind(userEmail, id).first();
    return row ? rowToProfile(row) : null;
  }

  async function checkRateLimit(bucketKey, maxHits, windowMs, nowMs = now(), increment = true) {
    const row = await d1.prepare('SELECT count, window_start FROM rate_limits WHERE bucket_key = ?').bind(bucketKey).first();
    if (!row || nowMs - row.window_start >= windowMs) {
      if (increment) {
        await d1.prepare(`
          INSERT INTO rate_limits (bucket_key, count, window_start)
          VALUES (?, ?, ?)
          ON CONFLICT(bucket_key) DO UPDATE SET
            count = excluded.count, window_start = excluded.window_start
        `).bind(bucketKey, 1, Math.trunc(nowMs)).run();
      }
      return { allowed: true, retryAfterS: 0 };
    }
    if (row.count >= maxHits) {
      const retryAfterS = Math.max(1, Math.ceil((row.window_start + windowMs - nowMs) / 1000));
      return { allowed: false, retryAfterS };
    }
    if (increment) {
      await d1.prepare(`
        UPDATE rate_limits SET count = ? WHERE bucket_key = ?
      `).bind(row.count + 1, bucketKey).run();
    }
    return { allowed: true, retryAfterS: 0 };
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
  };
}
