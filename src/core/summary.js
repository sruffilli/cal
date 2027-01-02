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

function utcMsToDay(ms) {
  const dt = new Date(ms);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function weekStartMonday(dayStr) {
  const ms = dayToUtcMs(dayStr);
  const dow = new Date(ms).getUTCDay(); // 0 = Sun, 1 = Mon, ... 6 = Sat
  const offset = dow === 0 ? 6 : dow - 1;
  return utcMsToDay(ms - offset * 86400000);
}

/**
 * Pure multi-day period summary (7d, 30d, or any positive numDays).
 * Aggregates are computed STRICTLY over tracked days (entryCount > 0) so
 * untracked days never inflate calorie deficits or dilute averages.
 */
export function summarizePeriod(
  entries = [],
  dayMetaList = [],
  profiles = [],
  endDay,
  numDays = 7,
) {
  const endMs = dayToUtcMs(endDay);
  const totalDays = Number.isFinite(numDays) && numDays >= 1 ? Math.trunc(numDays) : 7;

  if (endMs == null) {
    return {
      totalDays: 0,
      trackedCount: 0,
      days: [],
      weeks: [],
      balanceKcal: 0,
      balanceProtein: 0,
      avgKcal: 0,
      avgTargetKcal: 0,
      avgDeltaKcal: 0,
      avgProtein: 0,
      avgTargetProtein: 0,
      proteinHitDays: 0,
      proteinHitRate: 0,
      avgCarbs: 0,
      avgTargetCarbs: 0,
      avgFat: 0,
      avgTargetFat: 0,
      avgSatFat: 0,
      avgSalt: 0,
    };
  }

  const activeProfiles = (Array.isArray(profiles) ? profiles : []).filter(
    (p) => p && typeof p === 'object' && p.deleted_at == null,
  );
  const profileById = new Map();
  for (const p of activeProfiles) {
    if (p.id) profileById.set(p.id, p);
  }
  const fallbackProfile = activeProfiles[0] || DEFAULT_PROFILE;

  const metaByDay = new Map();
  for (const dm of Array.isArray(dayMetaList) ? dayMetaList : []) {
    if (dm && dm.day && dm.profile_id) metaByDay.set(dm.day, dm.profile_id);
  }

  const entriesByDay = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || entry.deleted_at != null || !entry.day) continue;
    let bucket = entriesByDay.get(entry.day);
    if (!bucket) {
      bucket = [];
      entriesByDay.set(entry.day, bucket);
    }
    bucket.push(entry);
  }

  const days = [];
  let trackedCount = 0;
  let balanceKcal = 0;
  let balanceProtein = 0;
  let sumKcal = 0;
  let sumTargetKcal = 0;
  let sumProtein = 0;
  let sumTargetProtein = 0;
  let proteinHitDays = 0;
  let sumCarbs = 0;
  let sumTargetCarbs = 0;
  let sumFat = 0;
  let sumTargetFat = 0;
  let sumSatFat = 0;
  let sumSalt = 0;

  for (let i = totalDays - 1; i >= 0; i -= 1) {
    const day = utcMsToDay(endMs - i * 86400000);
    const metaProfileId = metaByDay.get(day);
    const profile = (metaProfileId && profileById.get(metaProfileId)) || fallbackProfile;
    const dayEntries = entriesByDay.get(day) || [];
    const entryCount = dayEntries.length;
    const tracked = entryCount > 0;

    let dKcal = 0;
    let dProtein = 0;
    let dCarbs = 0;
    let dFat = 0;
    let dSatFat = 0;
    let dSalt = 0;

    for (const e of dayEntries) {
      dKcal += Number.isFinite(e.kcal) ? e.kcal : 0;
      dProtein += Number.isFinite(e.protein) ? e.protein : 0;
      dCarbs += Number.isFinite(e.carbs) ? e.carbs : 0;
      dFat += Number.isFinite(e.fat) ? e.fat : 0;
      dSatFat += Number.isFinite(e.sat_fat) ? e.sat_fat : 0;
      dSalt += Number.isFinite(e.salt) ? e.salt : 0;
    }

    const kcal = round0(dKcal);
    const protein = round1(dProtein);
    const carbs = round1(dCarbs);
    const fat = round1(dFat);
    const sat_fat = round1(dSatFat);
    const salt = round1(dSalt);

    const targetKcal = round0(profile.kcal ?? DEFAULT_PROFILE.kcal);
    const targetProtein = round1(profile.protein ?? DEFAULT_PROFILE.protein);
    const targetCarbs = round1(profile.carbs ?? DEFAULT_PROFILE.carbs);
    const targetFat = round1(profile.fat ?? DEFAULT_PROFILE.fat);

    const deltaKcal = tracked ? round0(kcal - targetKcal) : 0;
    const deltaProtein = tracked ? round1(protein - targetProtein) : 0;
    const proteinHit = tracked && protein >= targetProtein;

    if (tracked) {
      trackedCount += 1;
      balanceKcal += deltaKcal;
      balanceProtein += deltaProtein;
      sumKcal += kcal;
      sumTargetKcal += targetKcal;
      sumProtein += protein;
      sumTargetProtein += targetProtein;
      if (proteinHit) proteinHitDays += 1;
      sumCarbs += carbs;
      sumTargetCarbs += targetCarbs;
      sumFat += fat;
      sumTargetFat += targetFat;
      sumSatFat += sat_fat;
      sumSalt += salt;
    }

    days.push({
      day,
      profileId: profile.id ?? DEFAULT_PROFILE.id,
      profileName: profile.name ?? DEFAULT_PROFILE.name,
      tracked,
      entryCount,
      kcal,
      protein,
      carbs,
      fat,
      sat_fat,
      salt,
      targetKcal,
      targetProtein,
      targetCarbs,
      targetFat,
      deltaKcal,
      deltaProtein,
      proteinHit,
    });
  }

  balanceKcal = round0(balanceKcal);
  balanceProtein = round1(balanceProtein);

  // Bucket into Mon–Sun ISO calendar weeks, newest week first.
  const weekBuckets = new Map();
  for (const d of days) {
    const key = weekStartMonday(d.day);
    let bucket = weekBuckets.get(key);
    if (!bucket) {
      bucket = [];
      weekBuckets.set(key, bucket);
    }
    bucket.push(d);
  }

  const weeks = [...weekBuckets.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
    .map(([, weekDays]) => {
      let wTracked = 0;
      let wKcal = 0;
      let wProtein = 0;
      let wBalKcal = 0;
      let wBalProtein = 0;
      let wHits = 0;
      for (const wd of weekDays) {
        if (!wd.tracked) continue;
        wTracked += 1;
        wKcal += wd.kcal;
        wProtein += wd.protein;
        wBalKcal += wd.deltaKcal;
        wBalProtein += wd.deltaProtein;
        if (wd.proteinHit) wHits += 1;
      }
      return {
        startDay: weekDays[0].day,
        endDay: weekDays[weekDays.length - 1].day,
        trackedCount: wTracked,
        totalDays: weekDays.length,
        avgKcal: wTracked ? round0(wKcal / wTracked) : 0,
        avgProtein: wTracked ? round1(wProtein / wTracked) : 0,
        balanceKcal: round0(wBalKcal),
        balanceProtein: round1(wBalProtein),
        proteinHitDays: wHits,
        days: weekDays,
      };
    });

  return {
    totalDays,
    trackedCount,
    days,
    weeks,
    balanceKcal,
    balanceProtein,
    avgKcal: trackedCount ? round0(sumKcal / trackedCount) : 0,
    avgTargetKcal: trackedCount ? round0(sumTargetKcal / trackedCount) : 0,
    avgDeltaKcal: trackedCount ? round0(balanceKcal / trackedCount) : 0,
    avgProtein: trackedCount ? round1(sumProtein / trackedCount) : 0,
    avgTargetProtein: trackedCount ? round1(sumTargetProtein / trackedCount) : 0,
    proteinHitDays,
    proteinHitRate: trackedCount ? round0((proteinHitDays / trackedCount) * 100) : 0,
    avgCarbs: trackedCount ? round1(sumCarbs / trackedCount) : 0,
    avgTargetCarbs: trackedCount ? round1(sumTargetCarbs / trackedCount) : 0,
    avgFat: trackedCount ? round1(sumFat / trackedCount) : 0,
    avgTargetFat: trackedCount ? round1(sumTargetFat / trackedCount) : 0,
    avgSatFat: trackedCount ? round1(sumSatFat / trackedCount) : 0,
    avgSalt: trackedCount ? round1(sumSalt / trackedCount) : 0,
  };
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
