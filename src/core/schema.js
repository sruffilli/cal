export const MEAL_SLOTS = ['breakfast', 'lunch', 'dinner', 'snacks'];
export const SLOT_ALIASES = Object.freeze({
  colazione: 'breakfast',
  pranzo: 'lunch',
  cena: 'dinner',
  spuntini: 'snacks',
  breakfast: 'breakfast',
  lunch: 'lunch',
  dinner: 'dinner',
  snacks: 'snacks',
});
export const FOOD_STATES = ['raw', 'dry', 'cooked', 'ready'];
export const FOOD_SOURCES = ['base', 'custom', 'off', 'off_override'];
export const PER_UNITS = ['100g', '100ml'];
export const SUPPORTED_LOCALES = ['en', 'it'];
export const DEFAULT_LOCALE = 'en';

export const DEFAULT_PREFS = Object.freeze({
  proteinFirst: false,
  neutralColors: true,
  showSatSalt: false,
  defaultMealByClock: true,
  lang: 'auto',
});

export function normalizeSlot(s) {
  if (typeof s !== 'string') return null;
  const key = s.trim().toLowerCase();
  return Object.hasOwn(SLOT_ALIASES, key) ? SLOT_ALIASES[key] : null;
}

export function normalizeLangPref(val) {
  if (typeof val !== 'string') return 'auto';
  const key = val.trim().toLowerCase();
  if (key === 'auto' || SUPPORTED_LOCALES.includes(key)) return key;
  return 'auto';
}

export const DEFAULT_PROFILE = Object.freeze({
  id: 'default',
  name: 'Standard',
  kcal: 2000,
  protein: 120,
  carbs: 220,
  fat: 70,
});

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const NULL_TOKENS = new Set(['', 'none', 'null', 'nan', 'n/a', 'na', '-', 'undefined']);

export function round0(n) {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n) || 0;
}

export function round1(n) {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10) / 10 || 0;
}

export function formatUnitLabel(grams, unitLabel) {
  const hasGrams = grams != null && Number.isFinite(Number(grams));
  const rawLabel = unitLabel == null ? '' : String(unitLabel).trim();
  if (!hasGrams && !rawLabel) return '';
  if (!hasGrams) return rawLabel;

  const g0 = round0(Number(grams));
  if (!rawLabel) return `${g0}g`;

  const norm = rawLabel.replace(/\s+/g, '').toLowerCase();
  if (norm === 'ml' || norm === `${g0}ml`) return `${g0}ml`;
  if (norm === 'g' || norm === `${g0}g`) return `${g0}g`;
  return `${g0}g · ${rawLabel}`;
}

export function numFromRaw(val) {
  if (val == null || typeof val === 'boolean' || typeof val === 'object') {
    return null;
  }
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val !== 'string') {
    return null;
  }
  let s = val.trim();
  if (NULL_TOKENS.has(s.toLowerCase())) {
    return null;
  }
  // Remove internal whitespace (e.g. "1 234,5").
  s = s.replace(/\s+/g, '');

  const hasComma = s.includes(',');
  const hasDot = s.includes('.');
  if (hasComma && hasDot) {
    // Whichever separator appears last is the decimal separator.
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  } else if (hasComma) {
    // Single comma -> decimal separator (Italian style "1,5"); multiple commas -> thousands.
    const commaCount = (s.match(/,/g) || []).length;
    s = commaCount === 1 ? s.replace(',', '.') : s.replace(/,/g, '');
  }

  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s)) {
    return null;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function defaultSlotForHour(hour) {
  const h = Number.isFinite(hour) ? hour : 12;
  if (h < 10.5) return 'breakfast';
  if (h < 15) return 'lunch';
  if (h < 18.5) return 'snacks';
  return 'dinner';
}

export function computeMacrosForGrams(food, grams) {
  const g = numFromRaw(grams);
  const factor = g != null && g >= 0 ? g / 100 : 0;
  const kcal = numFromRaw(food?.kcal) ?? 0;
  const carbs = numFromRaw(food?.carbs) ?? 0;
  const protein = numFromRaw(food?.protein) ?? 0;
  const fat = numFromRaw(food?.fat) ?? 0;
  const satFat = food?.sat_fat == null ? null : numFromRaw(food.sat_fat);
  const salt = food?.salt == null ? null : numFromRaw(food.salt);

  return {
    kcal: round0(kcal * factor),
    carbs: round1(carbs * factor),
    protein: round1(protein * factor),
    fat: round1(fat * factor),
    sat_fat: satFat == null ? null : round1(satFat * factor),
    salt: salt == null ? null : round1(salt * factor),
  };
}

export function checkMacroSanity(per100) {
  const warnings = [];
  const kcal = numFromRaw(per100?.kcal);
  const carbs = numFromRaw(per100?.carbs);
  const protein = numFromRaw(per100?.protein);
  const fat = numFromRaw(per100?.fat);
  const satFat = per100?.sat_fat == null ? null : numFromRaw(per100.sat_fat);
  const salt = per100?.salt == null ? null : numFromRaw(per100.salt);

  if (kcal == null || carbs == null || protein == null || fat == null) {
    warnings.push('missing_macro');
    return { ok: false, warnings };
  }
  if (kcal < 0 || carbs < 0 || protein < 0 || fat < 0 || (satFat != null && satFat < 0) || (salt != null && salt < 0)) {
    warnings.push('negative_value');
  }
  if (carbs + protein + fat > 105) {
    warnings.push('macro_sum_exceeds_105');
  }
  if (satFat != null && satFat > fat + 0.5) {
    warnings.push('sat_fat_exceeds_fat');
  }
  const atwater = 4 * carbs + 4 * protein + 9 * fat;
  if (Math.abs(kcal - atwater) / Math.max(kcal, 50) > 0.35) {
    warnings.push('atwater_mismatch');
  }
  return { ok: warnings.length === 0, warnings };
}

function asStringArray(val) {
  if (!Array.isArray(val)) return [];
  return val
    .filter((item) => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean);
}

function asNullableString(val) {
  if (val == null) return null;
  if (typeof val !== 'string') return null;
  const s = val.trim();
  return s === '' ? null : s;
}

function asTimestamp(val, fallback = 0) {
  if (val == null) return fallback;
  const n = numFromRaw(val);
  if (n == null || !Number.isFinite(n)) return null;
  return Math.trunc(n);
}

export function validateFood(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['food must be an object'], food: null };
  }

  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) errors.push('id is required');

  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) errors.push('name is required');

  const source = raw.source ?? 'custom';
  if (!FOOD_SOURCES.includes(source)) errors.push(`invalid source: ${source}`);

  const state = raw.state ?? 'ready';
  if (!FOOD_STATES.includes(state)) errors.push(`invalid state: ${state}`);

  const perUnit = raw.per_unit ?? '100g';
  if (!PER_UNITS.includes(perUnit)) errors.push(`invalid per_unit: ${perUnit}`);

  const kcal = numFromRaw(raw.kcal);
  const carbs = numFromRaw(raw.carbs);
  const protein = numFromRaw(raw.protein);
  const fat = numFromRaw(raw.fat);
  if (kcal == null || kcal < 0) errors.push('kcal must be a non-negative number');
  if (carbs == null || carbs < 0) errors.push('carbs must be a non-negative number');
  if (protein == null || protein < 0) errors.push('protein must be a non-negative number');
  if (fat == null || fat < 0) errors.push('fat must be a non-negative number');

  let satFat = null;
  if (raw.sat_fat != null && raw.sat_fat !== '') {
    satFat = numFromRaw(raw.sat_fat);
    if (satFat == null || satFat < 0) errors.push('sat_fat must be a non-negative number or null');
  }

  let salt = null;
  if (raw.salt != null && raw.salt !== '') {
    salt = numFromRaw(raw.salt);
    if (salt == null || salt < 0) errors.push('salt must be a non-negative number or null');
  }

  const servings = [];
  if (raw.servings != null) {
    if (!Array.isArray(raw.servings)) {
      errors.push('servings must be an array');
    } else {
      for (const s of raw.servings) {
        if (!s || typeof s !== 'object') {
          errors.push('serving entry must be an object');
          continue;
        }
        const label = typeof s.label === 'string' ? s.label.trim() : '';
        const grams = numFromRaw(s.grams);
        if (!label || grams == null || grams <= 0) {
          errors.push('serving requires non-empty label and positive grams');
          continue;
        }
        servings.push({ label, grams: round1(grams) });
      }
    }
  }

  let lastGrams = null;
  if (raw.last_grams != null && raw.last_grams !== '') {
    lastGrams = numFromRaw(raw.last_grams);
    if (lastGrams == null || lastGrams <= 0) {
      errors.push('last_grams must be a positive number or null');
    }
  }

  const useCountRaw = raw.use_count == null ? 0 : numFromRaw(raw.use_count);
  if (useCountRaw == null || useCountRaw < 0) {
    errors.push('use_count must be a non-negative integer');
  }

  const updatedAt = asTimestamp(raw.updated_at, 0);
  if (updatedAt == null) errors.push('updated_at must be an integer timestamp');

  const deletedAt = raw.deleted_at == null ? null : asTimestamp(raw.deleted_at, null);
  if (raw.deleted_at != null && deletedAt == null) {
    errors.push('deleted_at must be an integer timestamp or null');
  }

  if (errors.length > 0) {
    return { ok: false, errors, food: null };
  }

  const food = {
    id,
    name,
    brand: asNullableString(raw.brand),
    aliases: asStringArray(raw.aliases),
    category: asNullableString(raw.category),
    barcode: asNullableString(raw.barcode),
    source,
    state,
    per_unit: perUnit,
    kcal: round1(kcal),
    carbs: round1(carbs),
    protein: round1(protein),
    fat: round1(fat),
    sat_fat: satFat == null ? null : round1(satFat),
    salt: salt == null ? null : round1(salt),
    servings,
    tags: asStringArray(raw.tags),
    last_grams: lastGrams == null ? null : round1(lastGrams),
    use_count: Math.trunc(useCountRaw ?? 0),
    updated_at: updatedAt,
    deleted_at: deletedAt,
  };
  return { ok: true, errors: [], food };
}

export function validateEntry(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['entry must be an object'], entry: null };
  }

  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) errors.push('id is required');

  const day = typeof raw.day === 'string' ? raw.day.trim() : '';
  if (!DAY_RE.test(day)) errors.push('day must be YYYY-MM-DD');

  const slot = normalizeSlot(raw.slot);
  if (!slot) errors.push(`invalid slot: ${raw.slot}`);

  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) errors.push('name is required');

  let grams = null;
  if (raw.grams != null && raw.grams !== '') {
    grams = numFromRaw(raw.grams);
    if (grams == null || grams < 0) errors.push('grams must be a non-negative number or null');
  }

  const kcal = numFromRaw(raw.kcal);
  const carbs = numFromRaw(raw.carbs);
  const protein = numFromRaw(raw.protein);
  const fat = numFromRaw(raw.fat);
  if (kcal == null || kcal < 0) errors.push('kcal must be a non-negative number');
  if (carbs == null || carbs < 0) errors.push('carbs must be a non-negative number');
  if (protein == null || protein < 0) errors.push('protein must be a non-negative number');
  if (fat == null || fat < 0) errors.push('fat must be a non-negative number');

  let satFat = null;
  if (raw.sat_fat != null && raw.sat_fat !== '') {
    satFat = numFromRaw(raw.sat_fat);
    if (satFat == null || satFat < 0) errors.push('sat_fat must be a non-negative number or null');
  }

  let salt = null;
  if (raw.salt != null && raw.salt !== '') {
    salt = numFromRaw(raw.salt);
    if (salt == null || salt < 0) errors.push('salt must be a non-negative number or null');
  }

  const updatedAt = asTimestamp(raw.updated_at, 0);
  if (updatedAt == null) errors.push('updated_at must be an integer timestamp');

  const deletedAt = raw.deleted_at == null ? null : asTimestamp(raw.deleted_at, null);
  if (raw.deleted_at != null && deletedAt == null) {
    errors.push('deleted_at must be an integer timestamp or null');
  }

  if (errors.length > 0) {
    return { ok: false, errors, entry: null };
  }

  return {
    ok: true,
    errors: [],
    entry: {
      id,
      day,
      slot,
      food_id: asNullableString(raw.food_id),
      name,
      grams: grams == null ? null : round1(grams),
      unit_label: asNullableString(raw.unit_label),
      kcal: round0(kcal),
      carbs: round1(carbs),
      protein: round1(protein),
      fat: round1(fat),
      sat_fat: satFat == null ? null : round1(satFat),
      salt: salt == null ? null : round1(salt),
      tags: asStringArray(raw.tags),
      template_id: asNullableString(raw.template_id),
      updated_at: updatedAt,
      deleted_at: deletedAt,
    },
  };
}

export function validateTemplate(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['template must be an object'], template: null };
  }

  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) errors.push('id is required');

  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) errors.push('name is required');

  let defaultSlot = null;
  if (raw.default_slot != null && raw.default_slot !== '') {
    const normalized = normalizeSlot(raw.default_slot);
    if (!normalized) {
      errors.push(`invalid default_slot: ${raw.default_slot}`);
    } else {
      defaultSlot = normalized;
    }
  }

  const items = [];
  if (!Array.isArray(raw.items)) {
    errors.push('items must be an array');
  } else {
    for (let i = 0; i < raw.items.length; i += 1) {
      const it = raw.items[i];
      if (!it || typeof it !== 'object') {
        errors.push(`items[${i}] must be an object`);
        continue;
      }
      const itemName = typeof it.name === 'string' ? it.name.trim() : '';
      const grams = numFromRaw(it.grams);
      const kcal = numFromRaw(it.kcal);
      const carbs = numFromRaw(it.carbs);
      const protein = numFromRaw(it.protein);
      const fat = numFromRaw(it.fat);
      if (!itemName) errors.push(`items[${i}].name is required`);
      if (grams == null || grams < 0) errors.push(`items[${i}].grams must be non-negative`);
      if (kcal == null || kcal < 0) errors.push(`items[${i}].kcal must be non-negative`);
      if (carbs == null || carbs < 0) errors.push(`items[${i}].carbs must be non-negative`);
      if (protein == null || protein < 0) errors.push(`items[${i}].protein must be non-negative`);
      if (fat == null || fat < 0) errors.push(`items[${i}].fat must be non-negative`);
      const satFat = it.sat_fat == null || it.sat_fat === '' ? null : numFromRaw(it.sat_fat);
      const salt = it.salt == null || it.salt === '' ? null : numFromRaw(it.salt);
      if (satFat != null && satFat < 0) errors.push(`items[${i}].sat_fat must be non-negative`);
      if (salt != null && salt < 0) errors.push(`items[${i}].salt must be non-negative`);

      items.push({
        food_id: asNullableString(it.food_id),
        name: itemName,
        grams: grams == null ? 0 : round1(grams),
        unit_label: asNullableString(it.unit_label),
        kcal: kcal == null ? 0 : round0(kcal),
        carbs: carbs == null ? 0 : round1(carbs),
        protein: protein == null ? 0 : round1(protein),
        fat: fat == null ? 0 : round1(fat),
        sat_fat: satFat == null ? null : round1(satFat),
        salt: salt == null ? null : round1(salt),
        tags: asStringArray(it.tags),
      });
    }
  }

  const updatedAt = asTimestamp(raw.updated_at, 0);
  if (updatedAt == null) errors.push('updated_at must be an integer timestamp');

  const deletedAt = raw.deleted_at == null ? null : asTimestamp(raw.deleted_at, null);
  if (raw.deleted_at != null && deletedAt == null) {
    errors.push('deleted_at must be an integer timestamp or null');
  }

  if (errors.length > 0) {
    return { ok: false, errors, template: null };
  }

  return {
    ok: true,
    errors: [],
    template: {
      id,
      name,
      default_slot: defaultSlot,
      items,
      tags: asStringArray(raw.tags),
      updated_at: updatedAt,
      deleted_at: deletedAt,
    },
  };
}

export function validateProfile(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['profile must be an object'], profile: null };
  }
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const kcal = numFromRaw(raw.kcal);
  const protein = numFromRaw(raw.protein);
  const carbs = numFromRaw(raw.carbs);
  const fat = numFromRaw(raw.fat);
  if (!id) errors.push('id is required');
  if (!name) errors.push('name is required');
  if (kcal == null || kcal < 0) errors.push('kcal must be non-negative');
  if (protein == null || protein < 0) errors.push('protein must be non-negative');
  if (carbs == null || carbs < 0) errors.push('carbs must be non-negative');
  if (fat == null || fat < 0) errors.push('fat must be non-negative');

  let stretchProtein = null;
  if (raw.stretch_protein != null && raw.stretch_protein !== '') {
    stretchProtein = numFromRaw(raw.stretch_protein);
    if (stretchProtein == null || stretchProtein < 0) {
      errors.push('stretch_protein must be non-negative or null');
    }
  }
  const sortOrder = raw.sort_order == null ? 0 : numFromRaw(raw.sort_order);
  if (sortOrder == null) errors.push('sort_order must be numeric');

  const updatedAt = asTimestamp(raw.updated_at, 0);
  if (updatedAt == null) errors.push('updated_at must be an integer timestamp');
  const deletedAt = raw.deleted_at == null ? null : asTimestamp(raw.deleted_at, null);
  if (raw.deleted_at != null && deletedAt == null) {
    errors.push('deleted_at must be an integer timestamp or null');
  }

  if (errors.length > 0) {
    return { ok: false, errors, profile: null };
  }
  return {
    ok: true,
    errors: [],
    profile: {
      id,
      name,
      kcal: round0(kcal),
      protein: round1(protein),
      carbs: round1(carbs),
      fat: round1(fat),
      stretch_protein: stretchProtein == null ? null : round1(stretchProtein),
      sort_order: Math.trunc(sortOrder),
      updated_at: updatedAt,
      deleted_at: deletedAt,
    },
  };
}

export function validateDayMeta(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['day_meta must be an object'], day_meta: null };
  }
  const day = typeof raw.day === 'string' ? raw.day.trim() : '';
  const profileId = typeof raw.profile_id === 'string' ? raw.profile_id.trim() : '';
  if (!DAY_RE.test(day)) errors.push('day must be YYYY-MM-DD');
  if (!profileId) errors.push('profile_id is required');
  const updatedAt = asTimestamp(raw.updated_at, 0);
  if (updatedAt == null) errors.push('updated_at must be an integer timestamp');
  if (errors.length > 0) {
    return { ok: false, errors, day_meta: null };
  }
  return { ok: true, errors: [], day_meta: { day, profile_id: profileId, updated_at: updatedAt } };
}

export function validateTags(rawTags) {
  if (rawTags == null) return { ok: true, errors: [], tags: [] };
  if (!Array.isArray(rawTags)) return { ok: false, errors: ['tags must be an array'], tags: [] };
  const errors = [];
  const tags = [];
  for (let i = 0; i < rawTags.length; i += 1) {
    const t = rawTags[i];
    if (!t || typeof t !== 'object') {
      errors.push(`tags[${i}] must be an object`);
      continue;
    }
    const id = typeof t.id === 'string' ? t.id.trim() : '';
    const label = typeof t.label === 'string' ? t.label.trim() : '';
    if (!id) errors.push(`tags[${i}].id is required`);
    if (!label) errors.push(`tags[${i}].label is required`);
    let dailyMax = null;
    if (t.dailyMax != null && t.dailyMax !== '') {
      const dm = numFromRaw(t.dailyMax);
      if (dm == null || dm < 0) errors.push(`tags[${i}].dailyMax must be non-negative or null`);
      else dailyMax = Math.trunc(dm);
    }
    tags.push({
      id,
      label,
      icon: typeof t.icon === 'string' ? t.icon : '',
      dailyMax,
    });
  }
  return { ok: errors.length === 0, errors, tags };
}

export function validateUserPrefs(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['user_prefs must be an object'], user_prefs: null };
  }
  const p = raw.prefs && typeof raw.prefs === 'object' ? raw.prefs : {};
  const prefs = {
    proteinFirst: Boolean(p.proteinFirst ?? DEFAULT_PREFS.proteinFirst),
    neutralColors: Boolean(p.neutralColors ?? DEFAULT_PREFS.neutralColors),
    showSatSalt: Boolean(p.showSatSalt ?? DEFAULT_PREFS.showSatSalt),
    defaultMealByClock: Boolean(p.defaultMealByClock ?? DEFAULT_PREFS.defaultMealByClock),
    lang: normalizeLangPref(p.lang ?? DEFAULT_PREFS.lang),
  };
  const tagRes = validateTags(raw.tags);
  if (!tagRes.ok) errors.push(...tagRes.errors);
  const updatedAt = asTimestamp(raw.updated_at, 0);
  if (updatedAt == null) errors.push('updated_at must be an integer timestamp');
  if (errors.length > 0) return { ok: false, errors, user_prefs: null };
  return { ok: true, errors: [], user_prefs: { prefs, tags: tagRes.tags, updated_at: updatedAt } };
}

export function validateProfileExport(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['profile export must be an object'], data: null };
  }
  if (raw.version !== 1) {
    errors.push('unsupported version (expected 1)');
  }
  const exportedAt = asTimestamp(raw.exported_at, 0);
  if (exportedAt == null) errors.push('exported_at must be an integer timestamp');

  const prefs = {
    ...DEFAULT_PREFS,
    ...(raw.prefs && typeof raw.prefs === 'object'
      ? {
          proteinFirst: Boolean(raw.prefs.proteinFirst ?? DEFAULT_PREFS.proteinFirst),
          neutralColors: Boolean(raw.prefs.neutralColors ?? DEFAULT_PREFS.neutralColors),
          showSatSalt: Boolean(raw.prefs.showSatSalt ?? DEFAULT_PREFS.showSatSalt),
          defaultMealByClock: Boolean(raw.prefs.defaultMealByClock ?? DEFAULT_PREFS.defaultMealByClock),
          lang: normalizeLangPref(raw.prefs.lang ?? DEFAULT_PREFS.lang),
        }
      : {}),
  };

  const tagRes = validateTags(raw.tags);
  if (!tagRes.ok) errors.push(...tagRes.errors);

  const profiles = [];
  if (raw.profiles != null) {
    if (!Array.isArray(raw.profiles)) {
      errors.push('profiles must be an array');
    } else {
      for (let i = 0; i < raw.profiles.length; i += 1) {
        const res = validateProfile(raw.profiles[i]);
        if (!res.ok) errors.push(...res.errors.map((e) => `profiles[${i}]: ${e}`));
        else profiles.push(res.profile);
      }
    }
  }

  const foods = [];
  if (raw.foods != null) {
    if (!Array.isArray(raw.foods)) {
      errors.push('foods must be an array');
    } else {
      for (let i = 0; i < raw.foods.length; i += 1) {
        const res = validateFood(raw.foods[i]);
        if (!res.ok) errors.push(...res.errors.map((e) => `foods[${i}]: ${e}`));
        else foods.push(res.food);
      }
    }
  }

  const templates = [];
  if (raw.templates != null) {
    if (!Array.isArray(raw.templates)) {
      errors.push('templates must be an array');
    } else {
      for (let i = 0; i < raw.templates.length; i += 1) {
        const res = validateTemplate(raw.templates[i]);
        if (!res.ok) errors.push(...res.errors.map((e) => `templates[${i}]: ${e}`));
        else templates.push(res.template);
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors, data: null };
  }
  return {
    ok: true,
    errors: [],
    data: {
      version: 1,
      exported_at: exportedAt,
      prefs,
      tags: tagRes.tags,
      profiles,
      foods,
      templates,
    },
  };
}
