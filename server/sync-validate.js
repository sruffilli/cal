// Shared sync payload validation, row mappers, and day-rollup helpers.
// Zero node:* imports — reused identically by server/db-node.js and worker/db-d1.js.

import {
  MEAL_SLOTS,
  normalizeSlot,
  round0,
  round1,
  validateDayMeta,
  validateEntry,
  validateFood,
  validateProfile,
  validateTemplate,
  validateUserPrefs,
} from '../src/core/schema.js';
import { ValidationError } from './router.js';

export function safeJsonParse(str, fallback) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

export function rowToFood(row) {
  return {
    id: row.id,
    name: row.name,
    brand: row.brand,
    barcode: row.barcode,
    source: row.source,
    state: row.state,
    per_unit: row.per_unit,
    kcal: row.kcal,
    carbs: row.carbs,
    protein: row.protein,
    fat: row.fat,
    sat_fat: row.sat_fat,
    salt: row.salt,
    servings: safeJsonParse(row.servings_json, []),
    tags: safeJsonParse(row.tags_json, []),
    last_grams: row.last_grams,
    use_count: row.use_count,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at,
  };
}

export function rowToEntry(row) {
  return {
    id: row.id,
    day: row.day,
    slot: normalizeSlot(row.slot) || 'snacks',
    food_id: row.food_id,
    name: row.name,
    grams: row.grams,
    unit_label: row.unit_label,
    kcal: row.kcal,
    carbs: row.carbs,
    protein: row.protein,
    fat: row.fat,
    sat_fat: row.sat_fat,
    salt: row.salt,
    tags: safeJsonParse(row.tags_json, []),
    template_id: row.template_id,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at,
  };
}

export function rowToTemplate(row) {
  return {
    id: row.id,
    name: row.name,
    default_slot: row.default_slot ? (normalizeSlot(row.default_slot) || null) : null,
    items: safeJsonParse(row.items_json, []),
    tags: safeJsonParse(row.tags_json, []),
    updated_at: row.updated_at,
    deleted_at: row.deleted_at,
  };
}

export function rowToProfile(row) {
  return {
    id: row.id,
    name: row.name,
    kcal: row.kcal,
    protein: row.protein,
    carbs: row.carbs,
    fat: row.fat,
    stretch_protein: row.stretch_protein,
    sort_order: row.sort_order,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at,
  };
}

export function validateSyncPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ValidationError(['sync payload must be a JSON object']);
  }
  const errors = [];
  const foods = [];
  const entries = [];
  const templates = [];
  const profiles = [];
  const dayMeta = [];
  let userPrefs = null;

  const validateList = (rawList, field, validator, outKey, target) => {
    if (rawList == null) return;
    if (!Array.isArray(rawList)) {
      errors.push(`${field} must be an array`);
      return;
    }
    for (let i = 0; i < rawList.length; i += 1) {
      const res = validator(rawList[i]);
      if (!res.ok) errors.push(...res.errors.map((e) => `${field}[${i}]: ${e}`));
      else target.push(res[outKey]);
    }
  };

  validateList(payload.foods, 'foods', validateFood, 'food', foods);
  validateList(payload.entries, 'entries', validateEntry, 'entry', entries);
  validateList(payload.templates, 'templates', validateTemplate, 'template', templates);
  validateList(payload.profiles, 'profiles', validateProfile, 'profile', profiles);
  validateList(payload.day_meta, 'day_meta', validateDayMeta, 'day_meta', dayMeta);

  if (payload.user_prefs != null) {
    const res = validateUserPrefs(payload.user_prefs);
    if (!res.ok) errors.push(...res.errors.map((e) => `user_prefs: ${e}`));
    else userPrefs = res.user_prefs;
  }

  if (errors.length > 0) {
    throw new ValidationError(errors);
  }
  return { foods, entries, templates, profiles, dayMeta, userPrefs };
}

export function aggregateDays(entryRows, metaRows) {
  const profileByDay = new Map((metaRows || []).map((r) => [r.day, r.profile_id]));
  const daysMap = new Map();

  const ensureDay = (day) => {
    if (!daysMap.has(day)) {
      const by_slot = {};
      for (const s of MEAL_SLOTS) {
        by_slot[s] = { kcal: 0, carbs: 0, protein: 0, fat: 0, entry_count: 0 };
      }
      daysMap.set(day, {
        day,
        profile_id: profileByDay.get(day) || 'default',
        entry_count: 0,
        kcal: 0,
        carbs: 0,
        protein: 0,
        fat: 0,
        sat_fat: 0,
        salt: 0,
        by_slot,
      });
    }
    return daysMap.get(day);
  };

  for (const row of entryRows || []) {
    const bucket = ensureDay(row.day);
    const slot = normalizeSlot(row.slot) || 'snacks';
    bucket.entry_count += 1;
    bucket.kcal += row.kcal || 0;
    bucket.carbs += row.carbs || 0;
    bucket.protein += row.protein || 0;
    bucket.fat += row.fat || 0;
    bucket.sat_fat += row.sat_fat || 0;
    bucket.salt += row.salt || 0;

    bucket.by_slot[slot].entry_count += 1;
    bucket.by_slot[slot].kcal += row.kcal || 0;
    bucket.by_slot[slot].carbs += row.carbs || 0;
    bucket.by_slot[slot].protein += row.protein || 0;
    bucket.by_slot[slot].fat += row.fat || 0;
  }

  const days = [...daysMap.values()].sort((a, b) => a.day.localeCompare(b.day));
  for (const d of days) {
    d.kcal = round0(d.kcal);
    d.carbs = round1(d.carbs);
    d.protein = round1(d.protein);
    d.fat = round1(d.fat);
    d.sat_fat = round1(d.sat_fat);
    d.salt = round1(d.salt);
    for (const s of MEAL_SLOTS) {
      d.by_slot[s].kcal = round0(d.by_slot[s].kcal);
      d.by_slot[s].carbs = round1(d.by_slot[s].carbs);
      d.by_slot[s].protein = round1(d.by_slot[s].protein);
      d.by_slot[s].fat = round1(d.by_slot[s].fat);
    }
  }
  return days;
}
