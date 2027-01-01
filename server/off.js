import { DEFAULT_LOCALE, SUPPORTED_LOCALES, checkMacroSanity, numFromRaw, round1 } from '../src/core/schema.js';
import { normalizeText } from '../src/core/search.js';

export const DEFAULT_OFF_USER_AGENT = 'CalPWA/1.0 (+https://cal.example.com)';
export const OFF_HIT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const OFF_MISS_TTL_MS = 24 * 60 * 60 * 1000;
export const SEARCH_RATE_LIMIT_PER_MIN = 8;

function resolveOffLang(lang) {
  if (typeof lang !== 'string') return DEFAULT_LOCALE;
  const k = lang.trim().toLowerCase();
  return SUPPORTED_LOCALES.includes(k) ? k : DEFAULT_LOCALE;
}

const OFF_PRODUCT_FIELDS = [
  'code',
  'product_name',
  'product_name_en',
  'product_name_it',
  'brands',
  'quantity',
  'serving_size',
  'serving_quantity',
  'nutrition_data_per',
  'nutriments',
].join(',');

const OFF_SEARCH_FIELDS = [
  'code',
  'product_name',
  'product_name_en',
  'product_name_it',
  'brands',
  'quantity',
  'serving_size',
  'serving_quantity',
  'nutrition_data_per',
  'nutriments',
];

function parsePerUnit(product) {
  const per = String(product?.nutrition_data_per || '').toLowerCase();
  if (per.includes('ml')) return '100ml';
  const qty = String(product?.quantity || '').toLowerCase();
  if (/\b\d+(?:[.,]\d+)?\s*(?:ml|cl|dl|l)\b/.test(qty)) return '100ml';
  return '100g';
}

function parseKcal(nutriments) {
  const kcal = numFromRaw(nutriments?.['energy-kcal_100g'] ?? nutriments?.['energy-kcal']);
  if (kcal != null && kcal >= 0) return round1(kcal);

  const kj = numFromRaw(nutriments?.['energy-kj_100g'] ?? nutriments?.energy_100g ?? nutriments?.energy);
  if (kj != null && kj >= 0) {
    return round1(kj / 4.184);
  }
  return null;
}

function parseSalt(nutriments) {
  const salt = numFromRaw(nutriments?.salt_100g ?? nutriments?.salt);
  if (salt != null && salt >= 0) return round1(salt);
  const sodium = numFromRaw(nutriments?.sodium_100g ?? nutriments?.sodium);
  if (sodium != null && sodium >= 0) return round1(sodium * 2.5);
  return null;
}

export function normalizeOffProduct(product, fallbackEan = null, nowMs = Date.now(), lang = DEFAULT_LOCALE) {
  if (!product || typeof product !== 'object') return null;
  const safeLang = resolveOffLang(lang);
  const ean = String(product.code || fallbackEan || '').trim();
  const localizedName = safeLang === 'it'
    ? (product.product_name_it || product.product_name || product.product_name_en)
    : (product.product_name_en || product.product_name || product.product_name_it);
  const name = String(localizedName || '').trim();
  if (!name) return null;

  const nutriments = product.nutriments && typeof product.nutriments === 'object' ? product.nutriments : {};
  const kcal = parseKcal(nutriments);
  const carbs = numFromRaw(nutriments.carbohydrates_100g ?? nutriments.carbohydrates);
  const protein = numFromRaw(nutriments.proteins_100g ?? nutriments.proteins);
  const fat = numFromRaw(nutriments.fat_100g ?? nutriments.fat);
  const satFat = numFromRaw(nutriments['saturated-fat_100g'] ?? nutriments['saturated-fat']);
  const salt = parseSalt(nutriments);

  if (kcal == null || carbs == null || protein == null || fat == null) {
    return null;
  }

  const brandRaw = typeof product.brands === 'string' ? product.brands.split(',')[0].trim() : '';
  const perUnit = parsePerUnit(product);
  const servings = [];
  const servingQty = numFromRaw(product.serving_quantity);
  if (servingQty != null && servingQty > 0) {
    const label = typeof product.serving_size === 'string' && product.serving_size.trim()
      ? product.serving_size.trim()
      : (safeLang === 'it' ? '1 porzione' : '1 serving');
    servings.push({ label, grams: round1(servingQty) });
  }

  const food = {
    id: ean ? `off:${ean}` : `off:${normalizeText(name).replace(/\s+/g, '-')}`,
    name,
    brand: brandRaw || null,
    aliases: [],
    category: null,
    barcode: ean || null,
    source: 'off',
    state: 'ready',
    per_unit: perUnit,
    kcal: round1(Math.max(0, kcal)),
    carbs: round1(Math.max(0, carbs)),
    protein: round1(Math.max(0, protein)),
    fat: round1(Math.max(0, fat)),
    sat_fat: satFat != null && satFat >= 0 ? round1(satFat) : null,
    salt,
    servings,
    tags: [],
    last_grams: servings[0]?.grams ?? null,
    use_count: 0,
    updated_at: Math.trunc(nowMs),
    deleted_at: null,
  };

  const sanity = checkMacroSanity(food);
  return { food, warnings: sanity.warnings };
}

function parseRetryAfterSeconds(res) {
  const header = res?.headers?.get?.('retry-after');
  const parsed = header ? Number(header) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? Math.ceil(parsed) : 60;
}

export function createOffClient({
  db,
  offFetch = globalThis.fetch,
  userAgent = DEFAULT_OFF_USER_AGENT,
  now = () => Date.now(),
  searchLimitPerMin = SEARCH_RATE_LIMIT_PER_MIN,
} = {}) {
  async function lookupBarcode(ean) {
    const ts = now();
    const cached = await db.getOffCache(ean);
    if (cached) {
      const ttl = cached.status === 'hit' ? OFF_HIT_TTL_MS : OFF_MISS_TTL_MS;
      if (ts - cached.fetched_at < ttl) {
        if (cached.status === 'hit' && cached.payload?.food) {
          return {
            status: 200,
            body: {
              found: true,
              cached: true,
              food: cached.payload.food,
              warnings: cached.payload.warnings || [],
            },
          };
        }
        return { status: 404, body: { found: false, ean } };
      }
    }

    const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(ean)}.json?fields=${OFF_PRODUCT_FIELDS}`;
    let res;
    try {
      res = await offFetch(url, {
        method: 'GET',
        headers: {
          'User-Agent': userAgent,
          Accept: 'application/json',
        },
      });
    } catch {
      return { status: 502, body: { error: 'upstream_error' } };
    }

    if (res.status === 429) {
      return { status: 429, body: { error: 'rate_limited', retry_after_s: parseRetryAfterSeconds(res) } };
    }
    if (res.status === 404) {
      await db.setOffCache(ean, { found: false, ean }, 'miss', ts);
      return { status: 404, body: { found: false, ean } };
    }
    if (!res.ok) {
      return { status: 502, body: { error: 'upstream_error' } };
    }

    let data;
    try {
      data = await res.json();
    } catch {
      return { status: 502, body: { error: 'upstream_error' } };
    }

    if (!data || data.status !== 1 || !data.product) {
      await db.setOffCache(ean, { found: false, ean }, 'miss', ts);
      return { status: 404, body: { found: false, ean } };
    }

    const normalized = normalizeOffProduct(data.product, ean, ts);
    if (!normalized) {
      await db.setOffCache(ean, { found: false, ean }, 'miss', ts);
      return { status: 404, body: { found: false, ean } };
    }

    await db.setOffCache(ean, normalized, 'hit', ts);
    return {
      status: 200,
      body: {
        found: true,
        cached: false,
        food: normalized.food,
        warnings: normalized.warnings,
      },
    };
  }

  async function searchProducts(userEmail, query, limit = 8, lang = DEFAULT_LOCALE) {
    const safeLang = resolveOffLang(lang);
    const ts = now();
    const rate = await db.checkRateLimit(`off_search:${userEmail}`, searchLimitPerMin, 60_000, ts, true);
    if (!rate.allowed) {
      return {
        status: 429,
        body: { error: 'rate_limited', retry_after_s: rate.retryAfterS },
      };
    }

    const cappedLimit = Math.max(1, Math.min(10, Math.trunc(Number(limit) || 8)));
    const pageSize = Math.min(25, Math.max(cappedLimit * 2, 10));

    let res;
    try {
      res = await offFetch('https://search.openfoodfacts.org/search', {
        method: 'POST',
        headers: {
          'User-Agent': userAgent,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          q: query,
          langs: [safeLang],
          page_size: pageSize,
          fields: OFF_SEARCH_FIELDS,
        }),
      });
    } catch {
      return { status: 502, body: { error: 'upstream_error' } };
    }

    if (res.status === 429) {
      return { status: 429, body: { error: 'rate_limited', retry_after_s: parseRetryAfterSeconds(res) } };
    }
    if (!res.ok) {
      return { status: 502, body: { error: 'upstream_error' } };
    }

    let data;
    try {
      data = await res.json();
    } catch {
      return { status: 502, body: { error: 'upstream_error' } };
    }

    const rawHits = Array.isArray(data?.hits)
      ? data.hits
      : Array.isArray(data?.products)
        ? data.products
        : [];

    const seen = new Set();
    const results = [];

    for (const hit of rawHits) {
      const normalized = normalizeOffProduct(hit, null, now(), safeLang);
      if (!normalized) continue;
      if (normalized.food.kcal <= 0) continue;
      const dedupeKey = `${normalizeText(normalized.food.name)}|${normalizeText(normalized.food.brand || '')}|${Math.round(normalized.food.kcal)}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      results.push(normalized);
      if (results.length >= cappedLimit) break;
    }

    return { status: 200, body: { results } };
  }

  return {
    lookupBarcode,
    searchProducts,
  };
}
