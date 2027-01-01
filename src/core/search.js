const PASTA_RE = /\b(?:pasta|spaghetti|penne|fusilli|rigatoni|farfalle|tagliatelle|maccheroni|bucatini|linguine|lasagne|orecchiette|trofie|paccheri|mezze maniche|cous\s?cous)\b/;
const RICE_RE = /\b(?:riso|rice|basmati|carnaroli|arborio|vialone)\b/;

export function normalizeText(str) {
  if (str == null) return '';
  return String(str)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’\-_/.,;:()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreItem(normQuery, queryTokens, fields) {
  const name = fields.name;
  const nameWords = name ? name.split(' ') : [];
  const aliases = fields.aliases;
  const extra = fields.extra;

  let score = 0;
  const exactAlias = aliases.some((a) => a === normQuery);
  if (name === normQuery) score += 1000;
  else if (exactAlias) score += 650;
  else if (name.startsWith(normQuery)) score += 500;
  else if (nameWords.some((w) => w.startsWith(normQuery))) score += 300;
  else if (aliases.some((a) => a.startsWith(normQuery))) score += 250;
  else if (name.includes(normQuery)) score += 150;

  let aliasWords = null;
  let extraWords = null;

  for (const tok of queryTokens) {
    if (nameWords.some((w) => w.startsWith(tok))) {
      score += 80;
      continue;
    }
    if (name.includes(tok)) {
      score += 40;
      continue;
    }
    if (aliasWords === null) {
      aliasWords = aliases.flatMap((a) => a.split(' ')).filter(Boolean);
    }
    if (aliasWords.some((w) => w.startsWith(tok))) {
      score += 65;
      continue;
    }
    if (aliases.some((a) => a.includes(tok))) {
      score += 30;
      continue;
    }
    if (extraWords === null) {
      extraWords = extra ? extra.split(' ') : [];
    }
    if (extraWords.some((w) => w.startsWith(tok))) {
      score += 25;
      continue;
    }
    if (extra.includes(tok)) {
      score += 15;
      continue;
    }
    // Token did not match anywhere -> exclude item.
    return 0;
  }

  return score;
}

function foodFields(food) {
  return {
    name: normalizeText(food.name),
    aliases: Array.isArray(food.aliases) ? food.aliases.map(normalizeText).filter(Boolean) : [],
    extra: normalizeText([food.brand, food.category, ...(Array.isArray(food.tags) ? food.tags : [])].filter(Boolean).join(' ')),
  };
}

function templateFields(tpl) {
  const itemNames = Array.isArray(tpl.items) ? tpl.items.map((i) => i?.name || '').join(' ') : '';
  return {
    name: normalizeText(tpl.name),
    aliases: [],
    extra: normalizeText([itemNames, ...(Array.isArray(tpl.tags) ? tpl.tags : [])].filter(Boolean).join(' ')),
  };
}

const naturalSort = (locale = 'en') => (a, b) =>
  String(a || '').localeCompare(String(b || ''), locale, { numeric: true, sensitivity: 'base' });

function rankList(items, normQuery, queryTokens, limit, fieldFn, frecencyFn, locale = 'en') {
  const cmp = naturalSort(locale);
  const active = items.filter((item) => item && item.deleted_at == null);
  if (!normQuery) {
    return active
      .slice()
      .sort((a, b) => {
        const fa = frecencyFn ? frecencyFn(a) : 0;
        const fb = frecencyFn ? frecencyFn(b) : 0;
        if (fb !== fa) return fb - fa;
        return cmp(a.name, b.name);
      })
      .slice(0, limit);
  }

  const scored = [];
  for (const item of active) {
    const baseScore = scoreItem(normQuery, queryTokens, fieldFn(item));
    if (baseScore <= 0) continue;
    const bonus = frecencyFn ? frecencyFn(item) : 0;
    scored.push({ item, score: baseScore + bonus, nameLen: String(item.name || '').length });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.nameLen !== b.nameLen) return a.nameLen - b.nameLen;
    return cmp(a.item.name, b.item.name);
  });

  return scored.slice(0, limit).map((s) => s.item);
}

export function searchFoods(
  query,
  {
    personalFoods = [],
    baseFoods = [],
    templates = [],
    limit = 20,
    templatesLimit,
    personalLimit,
    baseLimit,
    locale = 'en',
  } = {},
) {
  const normQuery = normalizeText(query);
  const queryTokens = normQuery ? normQuery.split(' ') : [];
  const cap = Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : 20;
  const tplCap = Number.isFinite(templatesLimit) && templatesLimit >= 0
    ? Math.trunc(templatesLimit)
    : normQuery
    ? Math.min(cap, 5)
    : cap;
  const persCap = Number.isFinite(personalLimit) && personalLimit >= 0
    ? Math.trunc(personalLimit)
    : normQuery
    ? Math.min(cap, 8)
    : cap;
  const baseCap = Number.isFinite(baseLimit) && baseLimit >= 0
    ? Math.trunc(baseLimit)
    : normQuery
    ? Math.min(cap, 8)
    : cap;

  const personal = rankList(
    personalFoods,
    normQuery,
    queryTokens,
    persCap,
    foodFields,
    (f) => Math.min((f.use_count || 0) * 10, 200),
    locale,
  );
  const base = rankList(baseFoods, normQuery, queryTokens, baseCap, foodFields, null, locale);
  const matchedTemplates = rankList(templates, normQuery, queryTokens, tplCap, templateFields, null, locale);

  return { personal, base, templates: matchedTemplates };
}

export function checkCookedGuardrail(food, grams) {
  if (!food || food.state !== 'dry' || !Number.isFinite(grams) || grams < 180) {
    return null;
  }
  const hay = normalizeText(
    [food.name, ...(Array.isArray(food.aliases) ? food.aliases : [])].filter(Boolean).join(' '),
  );

  let factor = null;
  if (PASTA_RE.test(hay)) {
    factor = 0.36;
  } else if (RICE_RE.test(hay)) {
    factor = 0.35;
  }
  if (factor == null) return null;

  const roundedGrams = Math.round(grams);
  const suggestedGrams = Math.round(grams * factor);
  return {
    warn: true,
    code: 'cooked_pasta_rice',
    factor,
    grams: roundedGrams,
    suggestedGrams,
  };
}
