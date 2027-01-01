import { DEFAULT_PREFS, DEFAULT_PROFILE, MEAL_SLOTS, computeMacrosForGrams, normalizeSlot, round0, round1 } from './schema.js';

export function summarizeDay(entries = [], profile = DEFAULT_PROFILE, tagDefs = []) {
  const safeProfile = profile && typeof profile === 'object' ? profile : DEFAULT_PROFILE;
  const bySlot = {};
  for (const slot of MEAL_SLOTS) {
    bySlot[slot] = { kcal: 0, carbs: 0, protein: 0, fat: 0, items: [] };
  }

  let totalKcal = 0;
  let totalCarbs = 0;
  let totalProtein = 0;
  let totalFat = 0;
  let totalSatFat = 0;
  let totalSalt = 0;

  const tagCounts = {};
  for (const def of Array.isArray(tagDefs) ? tagDefs : []) {
    if (!def || !def.id) continue;
    tagCounts[def.id] = {
      label: def.label || def.id,
      icon: def.icon || '',
      count: 0,
      max: def.dailyMax ?? null,
      exceeded: false,
    };
  }

  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || entry.deleted_at != null) continue;
    const slot = normalizeSlot(entry.slot) || 'snacks';
    const kcal = Number.isFinite(entry.kcal) ? entry.kcal : 0;
    const carbs = Number.isFinite(entry.carbs) ? entry.carbs : 0;
    const protein = Number.isFinite(entry.protein) ? entry.protein : 0;
    const fat = Number.isFinite(entry.fat) ? entry.fat : 0;
    const satFat = Number.isFinite(entry.sat_fat) ? entry.sat_fat : 0;
    const salt = Number.isFinite(entry.salt) ? entry.salt : 0;

    totalKcal += kcal;
    totalCarbs += carbs;
    totalProtein += protein;
    totalFat += fat;
    totalSatFat += satFat;
    totalSalt += salt;

    bySlot[slot].kcal += kcal;
    bySlot[slot].carbs += carbs;
    bySlot[slot].protein += protein;
    bySlot[slot].fat += fat;
    bySlot[slot].items.push(entry);

    if (Array.isArray(entry.tags)) {
      const seen = new Set();
      for (const tagId of entry.tags) {
        if (!tagId || seen.has(tagId)) continue;
        seen.add(tagId);
        if (!tagCounts[tagId]) {
          tagCounts[tagId] = { label: tagId, icon: '', count: 0, max: null, exceeded: false };
        }
        tagCounts[tagId].count += 1;
      }
    }
  }

  for (const slot of MEAL_SLOTS) {
    bySlot[slot].kcal = round0(bySlot[slot].kcal);
    bySlot[slot].carbs = round1(bySlot[slot].carbs);
    bySlot[slot].protein = round1(bySlot[slot].protein);
    bySlot[slot].fat = round1(bySlot[slot].fat);
  }

  for (const info of Object.values(tagCounts)) {
    info.exceeded = info.max != null && info.count > info.max;
  }

  const totals = {
    kcal: round0(totalKcal),
    carbs: round1(totalCarbs),
    protein: round1(totalProtein),
    fat: round1(totalFat),
    sat_fat: round1(totalSatFat),
    salt: round1(totalSalt),
  };

  const targets = {
    kcal: round0(safeProfile.kcal ?? DEFAULT_PROFILE.kcal),
    protein: round1(safeProfile.protein ?? DEFAULT_PROFILE.protein),
    carbs: round1(safeProfile.carbs ?? DEFAULT_PROFILE.carbs),
    fat: round1(safeProfile.fat ?? DEFAULT_PROFILE.fat),
  };

  const remaining = {
    kcal: round0(targets.kcal - totals.kcal),
    protein: round1(targets.protein - totals.protein),
    carbs: round1(targets.carbs - totals.carbs),
    fat: round1(targets.fat - totals.fat),
  };

  return { totals, bySlot, targets, remaining, tagCounts };
}

function dayToUtcMs(dayStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayStr || ''));
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function getYesterdaySlotItems(allEntries = [], targetDay, slot) {
  const targetMs = dayToUtcMs(targetDay);
  const canonSlot = normalizeSlot(slot);
  if (targetMs == null || !canonSlot) return [];
  const minMs = targetMs - 7 * 86400000;

  let bestDay = null;
  for (const entry of Array.isArray(allEntries) ? allEntries : []) {
    if (!entry || entry.deleted_at != null || normalizeSlot(entry.slot) !== canonSlot) continue;
    const entryMs = dayToUtcMs(entry.day);
    if (entryMs == null || entryMs >= targetMs || entryMs < minMs) continue;
    if (bestDay === null || entry.day > bestDay) {
      bestDay = entry.day;
    }
  }

  if (!bestDay) return [];
  return allEntries.filter(
    (entry) => entry && entry.deleted_at == null && normalizeSlot(entry.slot) === canonSlot && entry.day === bestDay,
  );
}

function lookupFood(foodMap, foodId) {
  if (!foodMap || !foodId) return null;
  if (typeof foodMap.get === 'function') return foodMap.get(foodId) || null;
  return Object.hasOwn(foodMap, foodId) ? foodMap[foodId] : null;
}

export function scaleTemplateItems(template, factor = 1, foodMap = new Map()) {
  if (!template || !Array.isArray(template.items)) return [];
  const scale = Number.isFinite(factor) && factor > 0 ? factor : 1;
  const templateTags = Array.isArray(template.tags) ? template.tags : [];

  return template.items.map((item) => {
    const grams = round1((Number.isFinite(item.grams) ? item.grams : 0) * scale);
    const food = item.food_id ? lookupFood(foodMap, item.food_id) : null;
    const macros = food
      ? computeMacrosForGrams(food, grams)
      : {
          kcal: round0((item.kcal ?? 0) * scale),
          carbs: round1((item.carbs ?? 0) * scale),
          protein: round1((item.protein ?? 0) * scale),
          fat: round1((item.fat ?? 0) * scale),
          sat_fat: item.sat_fat == null ? null : round1(item.sat_fat * scale),
          salt: item.salt == null ? null : round1(item.salt * scale),
        };
    const itemTags = Array.isArray(item.tags) ? item.tags : [];
    const tags = [...new Set([...itemTags, ...templateTags])];

    return {
      food_id: item.food_id ?? null,
      name: item.name,
      grams,
      unit_label: scale === 1 ? (item.unit_label || null) : null,
      ...macros,
      tags,
      template_id: template.id ?? null,
    };
  });
}

function mergeById(existing = [], incoming = [], nowMs) {
  const map = new Map();
  for (const item of Array.isArray(existing) ? existing : []) {
    if (item && item.id) map.set(item.id, item);
  }
  for (const item of Array.isArray(incoming) ? incoming : []) {
    if (!item || !item.id) continue;
    map.set(item.id, {
      ...item,
      updated_at: nowMs,
      deleted_at: item.deleted_at ?? null,
    });
  }
  return [...map.values()];
}

function mergeTags(existing = [], incoming = []) {
  const map = new Map();
  for (const tag of Array.isArray(existing) ? existing : []) {
    if (tag && tag.id) map.set(tag.id, tag);
  }
  for (const tag of Array.isArray(incoming) ? incoming : []) {
    if (tag && tag.id) map.set(tag.id, tag);
  }
  return [...map.values()];
}

export function mergeProfileImport(current = {}, importData = {}, nowMs = Date.now()) {
  const ts = Number.isFinite(nowMs) ? Math.trunc(nowMs) : Date.now();
  return {
    profiles: mergeById(current.profiles, importData.profiles, ts),
    templates: mergeById(current.templates, importData.templates, ts),
    foods: mergeById(current.foods, importData.foods, ts),
    tags: mergeTags(current.tags, importData.tags),
    prefs: {
      ...DEFAULT_PREFS,
      ...(current.prefs && typeof current.prefs === 'object' ? current.prefs : {}),
      ...(importData.prefs && typeof importData.prefs === 'object' ? importData.prefs : {}),
    },
  };
}
