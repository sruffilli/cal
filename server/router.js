// Runtime-agnostic Fetch router for all /api/* endpoints.
// Zero node:* imports — runs identically on Node.js 24+ and Cloudflare Workers.

import {
  DEFAULT_LOCALE,
  DEFAULT_PREFS,
  DEFAULT_PROFILE,
  SUPPORTED_LOCALES,
  computeMacrosForGrams,
  defaultSlotForHour,
  normalizeSlot,
  numFromRaw,
  round0,
  round1,
} from '../src/core/schema.js';
import { resolveGrams } from '../src/core/parser.js';
import { checkCookedGuardrail, searchFoods } from '../src/core/search.js';
import { scaleTemplateItems, summarizeDay } from '../src/core/summary.js';
import { generateApiKeyToken, hashApiKey } from './auth.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const EAN_RE = /^\d{8,14}$/;
const MAX_SYNC_BODY_BYTES = 2 * 1024 * 1024;
const MAX_SEARCH_BODY_BYTES = 16 * 1024;
const MAX_AGENT_BODY_BYTES = 64 * 1024;
const AGENT_AUTH_FAIL_WINDOW_MS = 5 * 60 * 1000;
const AGENT_AUTH_FAIL_MAX = 10;
const AGENT_KEY_WINDOW_MS = 60 * 1000;
const AGENT_KEY_MAX_REQS = 60;

export class ValidationError extends Error {
  constructor(details) {
    super('Validation failed');
    this.name = 'ValidationError';
    this.details = details;
  }
}

export function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function formatUtcDay(ms) {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseDayUtcMs(dayStr) {
  if (!DAY_RE.test(dayStr)) return null;
  const [y, m, d] = dayStr.split('-').map(Number);
  const ms = Date.UTC(y, m - 1, d);
  return formatUtcDay(ms) === dayStr ? ms : null;
}

async function readJsonBody(request, maxBytes) {
  const raw = await request.text();
  if (raw.length > maxBytes) {
    const err = new Error('payload_too_large');
    err.code = 'PAYLOAD_TOO_LARGE';
    throw err;
  }
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('invalid_json');
    err.code = 'INVALID_JSON';
    throw err;
  }
}

function parseBearer(request) {
  const header = request.headers.get('authorization') || '';
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() : '';
}

function clientIpFromRequest(request, fallbackIp = 'unknown') {
  const cfIp = (request.headers.get('cf-connecting-ip') || '').trim();
  return cfIp || fallbackIp || 'unknown';
}

function resolveLocale(requestedLang, userPrefs) {
  if (typeof requestedLang === 'string') {
    const req = requestedLang.trim().toLowerCase();
    if (SUPPORTED_LOCALES.includes(req)) return req;
  }
  const prefLang = typeof userPrefs?.lang === 'string' ? userPrefs.lang.trim().toLowerCase() : '';
  if (SUPPORTED_LOCALES.includes(prefLang)) return prefLang;
  return DEFAULT_LOCALE;
}

function getBaseFoodsForLocale(ctx, locale) {
  const byLocale = ctx.baseFoodsByLocale;
  if (byLocale && typeof byLocale === 'object') {
    if (Array.isArray(byLocale[locale]) && byLocale[locale].length > 0) return byLocale[locale];
    if (Array.isArray(byLocale[DEFAULT_LOCALE]) && byLocale[DEFAULT_LOCALE].length > 0) return byLocale[DEFAULT_LOCALE];
    for (const loc of SUPPORTED_LOCALES) {
      if (Array.isArray(byLocale[loc]) && byLocale[loc].length > 0) return byLocale[loc];
    }
  }
  return Array.isArray(ctx.baseFoods) ? ctx.baseFoods : [];
}

function getAllBaseFoods(ctx, preferredLocale) {
  const byLocale = ctx.baseFoodsByLocale;
  if (!byLocale || typeof byLocale !== 'object') {
    return Array.isArray(ctx.baseFoods) ? ctx.baseFoods : [];
  }
  const map = new Map();
  // Load non-preferred locales first, then preferred locale overrides display names.
  for (const loc of SUPPORTED_LOCALES) {
    if (loc === preferredLocale) continue;
    for (const f of Array.isArray(byLocale[loc]) ? byLocale[loc] : []) {
      if (f && f.id) map.set(f.id, f);
    }
  }
  for (const f of Array.isArray(byLocale[preferredLocale]) ? byLocale[preferredLocale] : []) {
    if (f && f.id) map.set(f.id, f);
  }
  return [...map.values()];
}

function makeFoodMap(baseFoods, personalFoods = []) {
  const map = new Map();
  for (const f of baseFoods) map.set(f.id, f);
  for (const f of personalFoods) {
    if (f && f.deleted_at == null) map.set(f.id, f);
  }
  return map;
}

async function buildDayContext(db, baseFoods, userEmail, dayStr) {
  const state = await db.getSyncSince(userEmail, 0);
  const profiles = (state.profiles || [])
    .filter((p) => p && p.deleted_at == null)
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
  const templates = (state.templates || []).filter((t) => t && t.deleted_at == null);
  const foods = (state.foods || []).filter((f) => f && f.deleted_at == null);
  const dm = (state.day_meta || []).find((m) => m.day === dayStr);
  const activeProfile =
    (dm && profiles.find((p) => p.id === dm.profile_id)) || profiles[0] || DEFAULT_PROFILE;
  const tagDefs = Array.isArray(state.user_prefs?.tags) ? state.user_prefs.tags : [];
  const prefs = { ...DEFAULT_PREFS, ...(state.user_prefs?.prefs || {}) };
  const entries = await db.listActiveEntriesForDay(userEmail, dayStr);
  const summary = summarizeDay(entries, activeProfile, tagDefs);
  return {
    day: dayStr,
    email: userEmail,
    active_profile: activeProfile,
    summary,
    entries,
    profiles,
    templates,
    foods,
    foodMap: makeFoodMap(baseFoods, state.foods || []),
    tags: tagDefs,
    prefs,
  };
}

async function handleAgentApi(request, url, pathname, ctx) {
  const { db, auth, off, baseFoods, now, clientIp } = ctx;
  const nowMs = now();
  const ip = clientIpFromRequest(request, clientIp);

  // Layer 1: Cloudflare Access Edge JWT (accepts User JWT OR Service Token JWT).
  const edgeOk = await auth.verifyEdgeJwt(request);
  if (!edgeOk) {
    return jsonResponse({ error: 'unauthorized' }, 401);
  }

  // Layer 2: Per-IP failed-auth limit (DB-backed on D1 + SQLite).
  const failCheck = await db.checkRateLimit(
    `agent_fail:${ip}`,
    ctx.agentAuthFailMax ?? AGENT_AUTH_FAIL_MAX,
    AGENT_AUTH_FAIL_WINDOW_MS,
    nowMs,
    false,
  );
  if (!failCheck.allowed) {
    return jsonResponse({ error: 'too_many_failed_attempts', retry_after_s: failCheck.retryAfterS }, 429);
  }

  const token = parseBearer(request);
  if (!token || !token.startsWith('cal_')) {
    await db.checkRateLimit(
      `agent_fail:${ip}`,
      ctx.agentAuthFailMax ?? AGENT_AUTH_FAIL_MAX,
      AGENT_AUTH_FAIL_WINDOW_MS,
      nowMs,
      true,
    );
    return jsonResponse({ error: 'invalid_api_key' }, 401);
  }

  const keyHash = await hashApiKey(token);
  const apiKey = await db.findActiveApiKeyByHash(keyHash, nowMs);
  if (!apiKey) {
    await db.checkRateLimit(
      `agent_fail:${ip}`,
      ctx.agentAuthFailMax ?? AGENT_AUTH_FAIL_MAX,
      AGENT_AUTH_FAIL_WINDOW_MS,
      nowMs,
      true,
    );
    return jsonResponse({ error: 'invalid_api_key' }, 401);
  }

  const keyRate = await db.checkRateLimit(
    `agent_key:${apiKey.id}`,
    ctx.agentKeyMaxReqs ?? AGENT_KEY_MAX_REQS,
    AGENT_KEY_WINDOW_MS,
    nowMs,
    true,
  );
  if (!keyRate.allowed) {
    return jsonResponse({ error: 'rate_limited', retry_after_s: keyRate.retryAfterS }, 429);
  }

  const userEmail = apiKey.user_email;

  // 1. GET /api/agent/context?day=YYYY-MM-DD
  if (pathname === '/api/agent/context' && request.method === 'GET') {
    const dayParam = url.searchParams.get('day') || formatUtcDay(nowMs);
    if (parseDayUtcMs(dayParam) == null) {
      return jsonResponse({ error: 'invalid_day' }, 400);
    }
    const dayCtx = await buildDayContext(db, baseFoods, userEmail, dayParam);
    return jsonResponse({
      day: dayCtx.day,
      email: dayCtx.email,
      active_profile: dayCtx.active_profile,
      summary: dayCtx.summary,
      entries: dayCtx.entries,
      profiles: dayCtx.profiles,
      templates: dayCtx.templates.map((t) => ({
        id: t.id,
        name: t.name,
        default_slot: t.default_slot,
        tags: t.tags,
        item_count: (t.items || []).length,
        kcal: round0((t.items || []).reduce((s, i) => s + (i.kcal || 0), 0)),
        protein: round1((t.items || []).reduce((s, i) => s + (i.protein || 0), 0)),
      })),
      tags: dayCtx.tags,
      prefs: dayCtx.prefs,
    });
  }

  // 2. GET /api/agent/search?q=...&off=0|1&ean=...&limit=...&lang=en|it
  if (pathname === '/api/agent/search' && request.method === 'GET') {
    const ean = (url.searchParams.get('ean') || '').replace(/\D/g, '');
    if (ean) {
      if (!EAN_RE.test(ean)) {
        return jsonResponse({ error: 'invalid_ean' }, 400);
      }
      const offRes = await off.lookupBarcode(ean);
      return jsonResponse(offRes.body, offRes.status);
    }

    const q = (url.searchParams.get('q') || '').trim();
    const limitRaw = url.searchParams.get('limit');
    const limit = limitRaw ? Number(limitRaw) : 12;
    if (!Number.isFinite(limit) || limit < 1 || limit > 30) {
      return jsonResponse({ error: 'invalid_limit' }, 400);
    }
    const includeOff = url.searchParams.get('off') === '1';
    const state = await db.getSyncSince(userEmail, 0);
    const locale = resolveLocale(url.searchParams.get('lang'), state.user_prefs?.prefs);
    const localizedBaseFoods = getBaseFoodsForLocale(ctx, locale);
    const local = searchFoods(q, {
      personalFoods: state.foods || [],
      baseFoods: localizedBaseFoods,
      templates: state.templates || [],
      limit,
      locale,
    });

    let offResults = null;
    let offStatus = null;
    if (includeOff && q.length >= 2) {
      const offRes = await off.searchProducts(userEmail, q, Math.min(limit, 8), locale);
      offStatus = offRes.status;
      offResults = offRes.status === 200 ? offRes.body.results || [] : [];
    }

    return jsonResponse({
      query: q,
      lang: locale,
      personal: local.personal,
      base: local.base,
      templates: local.templates,
      ...(includeOff ? { off: offResults, off_status: offStatus } : {}),
    });
  }

  // 3. POST /api/agent/log
  if (pathname === '/api/agent/log' && request.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(request, MAX_AGENT_BODY_BYTES);
    } catch (err) {
      return jsonResponse(
        { error: err.code === 'PAYLOAD_TOO_LARGE' ? 'payload_too_large' : 'invalid_json' },
        err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400,
      );
    }

    const dayStr = typeof body?.day === 'string' && body.day.trim() ? body.day.trim() : formatUtcDay(nowMs);
    if (parseDayUtcMs(dayStr) == null) {
      return jsonResponse({ error: 'invalid_day' }, 400);
    }
    const rawSlot = body?.slot != null ? String(body.slot).trim() : '';
    const slot = rawSlot ? normalizeSlot(rawSlot) : defaultSlotForHour(new Date(nowMs).getUTCHours());
    if (!slot) {
      return jsonResponse({ error: 'invalid_slot' }, 400);
    }
    const items = Array.isArray(body?.items) ? body.items : null;
    if (!items || items.length === 0 || items.length > 30) {
      return jsonResponse({ error: 'items_must_be_non_empty_array' }, 400);
    }

    const state = await db.getSyncSince(userEmail, 0);
    const locale = resolveLocale(body?.lang, state.user_prefs?.prefs);
    const activeTemplates = (state.templates || []).filter((t) => t && t.deleted_at == null);
    const tplMap = new Map(activeTemplates.map((t) => [t.id, t]));
    const foodMap = makeFoodMap(getAllBaseFoods(ctx, locale), state.foods || []);

    const createdEntries = [];
    const warnings = [];
    const errors = [];

    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      if (!it || typeof it !== 'object') {
        errors.push(`items[${i}] must be an object`);
        continue;
      }
      const itemSlot = (it.slot && normalizeSlot(it.slot)) || slot;

      // Case 1: Template expansion
      if (typeof it.template_id === 'string' && it.template_id.trim()) {
        const tpl = tplMap.get(it.template_id.trim());
        if (!tpl) {
          errors.push(`items[${i}]: unknown template_id "${it.template_id}"`);
          continue;
        }
        const scale = it.scale == null ? 1 : numFromRaw(it.scale);
        if (scale == null || scale <= 0) {
          errors.push(`items[${i}]: scale must be > 0`);
          continue;
        }
        const drafts = scaleTemplateItems(tpl, scale, foodMap);
        for (const d of drafts) {
          createdEntries.push({
            ...d,
            id: `ent:${globalThis.crypto.randomUUID()}`,
            day: dayStr,
            slot: itemSlot,
            updated_at: nowMs,
            deleted_at: null,
          });
        }
        continue;
      }

      // Case 2: Catalog food_id lookup + server-side macro calc
      if (typeof it.food_id === 'string' && it.food_id.trim()) {
        const food = foodMap.get(it.food_id.trim());
        if (!food) {
          errors.push(`items[${i}]: unknown food_id "${it.food_id}"`);
          continue;
        }
        let grams;
        let unitLabel = it.unit_label ?? null;
        if (it.grams != null) {
          grams = numFromRaw(it.grams);
          if (grams == null || grams <= 0) {
            errors.push(`items[${i}]: grams must be > 0`);
            continue;
          }
        } else {
          const amount = it.amount ?? 1;
          const resolved = resolveGrams(food, amount, it.unit || null, it.serving_hint || null);
          grams = resolved.grams;
          unitLabel = unitLabel || resolved.unit_label;
        }
        const guard = checkCookedGuardrail(food, grams);
        if (guard) {
          warnings.push({ index: i, food_id: food.id, ...guard });
        }
        const macros = computeMacrosForGrams(food, grams);
        createdEntries.push({
          id: `ent:${globalThis.crypto.randomUUID()}`,
          day: dayStr,
          slot: itemSlot,
          food_id: food.id,
          name: typeof it.name === 'string' && it.name.trim() ? it.name.trim() : food.name,
          grams: round1(grams),
          unit_label: unitLabel,
          ...macros,
          tags: Array.isArray(it.tags) ? it.tags : Array.isArray(food.tags) ? food.tags : [],
          template_id: null,
          updated_at: nowMs,
          deleted_at: null,
        });
        continue;
      }

      // Case 3: Direct composite / estimated entry
      const name = typeof it.name === 'string' ? it.name.trim() : '';
      const kcal = numFromRaw(it.kcal);
      const protein = numFromRaw(it.protein);
      const carbs = numFromRaw(it.carbs);
      const fat = numFromRaw(it.fat);
      if (!name || kcal == null || kcal < 0 || protein == null || protein < 0 || carbs == null || carbs < 0 || fat == null || fat < 0) {
        errors.push(`items[${i}]: direct entry requires name and non-negative kcal/protein/carbs/fat`);
        continue;
      }
      const satFat = it.sat_fat == null ? null : numFromRaw(it.sat_fat);
      const salt = it.salt == null ? null : numFromRaw(it.salt);
      const grams = it.grams == null ? null : numFromRaw(it.grams);
      createdEntries.push({
        id: `ent:${globalThis.crypto.randomUUID()}`,
        day: dayStr,
        slot: itemSlot,
        food_id: null,
        name,
        grams: grams != null && grams >= 0 ? round1(grams) : null,
        unit_label: typeof it.unit_label === 'string' && it.unit_label.trim() ? it.unit_label.trim() : null,
        kcal: round0(kcal),
        carbs: round1(carbs),
        protein: round1(protein),
        fat: round1(fat),
        sat_fat: satFat == null ? null : round1(satFat),
        salt: salt == null ? null : round1(salt),
        tags: Array.isArray(it.tags) ? it.tags : [],
        template_id: null,
        updated_at: nowMs,
        deleted_at: null,
      });
    }

    if (errors.length > 0) {
      return jsonResponse({ error: 'validation_error', details: errors }, 400);
    }

    try {
      await db.applySync(userEmail, { entries: createdEntries });
    } catch (err) {
      if (err instanceof ValidationError || err?.name === 'ValidationError') {
        return jsonResponse({ error: 'validation_error', details: err.details }, 400);
      }
      throw err;
    }

    const dayCtx = await buildDayContext(db, baseFoods, userEmail, dayStr);
    return jsonResponse(
      { day: dayStr, slot, entries: createdEntries, warnings, summary: dayCtx.summary },
      201,
    );
  }

  // 4. PATCH /api/agent/entries/:id
  if (pathname.startsWith('/api/agent/entries/') && request.method === 'PATCH') {
    const id = decodeURIComponent(pathname.slice('/api/agent/entries/'.length));
    const existing = await db.getActiveEntryById(userEmail, id);
    if (!existing) {
      return jsonResponse({ error: 'entry_not_found' }, 404);
    }
    let body;
    try {
      body = await readJsonBody(request, MAX_AGENT_BODY_BYTES);
    } catch (err) {
      return jsonResponse(
        { error: err.code === 'PAYLOAD_TOO_LARGE' ? 'payload_too_large' : 'invalid_json' },
        err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400,
      );
    }

    const nextDay = typeof body?.day === 'string' && body.day.trim() ? body.day.trim() : existing.day;
    if (parseDayUtcMs(nextDay) == null) {
      return jsonResponse({ error: 'invalid_day' }, 400);
    }
    const nextSlot = body?.slot != null ? normalizeSlot(String(body.slot).trim()) : existing.slot;
    if (!nextSlot) {
      return jsonResponse({ error: 'invalid_slot' }, 400);
    }

    let updated = {
      ...existing,
      day: nextDay,
      slot: nextSlot,
      name: typeof body?.name === 'string' && body.name.trim() ? body.name.trim() : existing.name,
      unit_label: body?.unit_label !== undefined ? (body.unit_label || null) : existing.unit_label,
      tags: Array.isArray(body?.tags) ? body.tags : existing.tags,
      updated_at: nowMs,
    };

    const hasDirectMacros =
      body?.kcal != null || body?.protein != null || body?.carbs != null || body?.fat != null;
    if (body?.grams != null && !hasDirectMacros) {
      const newGrams = numFromRaw(body.grams);
      if (newGrams == null || newGrams <= 0) {
        return jsonResponse({ error: 'invalid_grams' }, 400);
      }
      const state = await db.getSyncSince(userEmail, 0);
      const foodMap = makeFoodMap(baseFoods, state.foods || []);
      const food = existing.food_id ? foodMap.get(existing.food_id) : null;
      if (food) {
        updated = { ...updated, grams: round1(newGrams), ...computeMacrosForGrams(food, newGrams) };
      } else if (existing.grams && existing.grams > 0) {
        const ratio = newGrams / existing.grams;
        updated = {
          ...updated,
          grams: round1(newGrams),
          kcal: round0((existing.kcal || 0) * ratio),
          carbs: round1((existing.carbs || 0) * ratio),
          protein: round1((existing.protein || 0) * ratio),
          fat: round1((existing.fat || 0) * ratio),
          sat_fat: existing.sat_fat == null ? null : round1(existing.sat_fat * ratio),
          salt: existing.salt == null ? null : round1(existing.salt * ratio),
        };
      } else {
        updated.grams = round1(newGrams);
      }
    } else {
      if (body?.grams != null) {
        const ng = numFromRaw(body.grams);
        if (ng != null && ng >= 0) updated.grams = round1(ng);
      }
      if (body?.kcal != null) updated.kcal = round0(numFromRaw(body.kcal));
      if (body?.carbs != null) updated.carbs = round1(numFromRaw(body.carbs));
      if (body?.protein != null) updated.protein = round1(numFromRaw(body.protein));
      if (body?.fat != null) updated.fat = round1(numFromRaw(body.fat));
      if (body?.sat_fat !== undefined) updated.sat_fat = body.sat_fat == null ? null : round1(numFromRaw(body.sat_fat));
      if (body?.salt !== undefined) updated.salt = body.salt == null ? null : round1(numFromRaw(body.salt));
    }

    try {
      await db.applySync(userEmail, { entries: [updated] });
    } catch (err) {
      if (err instanceof ValidationError || err?.name === 'ValidationError') {
        return jsonResponse({ error: 'validation_error', details: err.details }, 400);
      }
      throw err;
    }
    const dayCtx = await buildDayContext(db, baseFoods, userEmail, nextDay);
    return jsonResponse({ entry: updated, summary: dayCtx.summary });
  }

  // 5. DELETE /api/agent/entries/:id (soft-delete tombstone for clean PWA sync)
  if (pathname.startsWith('/api/agent/entries/') && request.method === 'DELETE') {
    const id = decodeURIComponent(pathname.slice('/api/agent/entries/'.length));
    const existing = await db.getActiveEntryById(userEmail, id);
    if (!existing) {
      return jsonResponse({ error: 'entry_not_found' }, 404);
    }
    const tombstone = { ...existing, updated_at: nowMs, deleted_at: nowMs };
    await db.applySync(userEmail, { entries: [tombstone] });
    const dayCtx = await buildDayContext(db, baseFoods, userEmail, existing.day);
    return jsonResponse({ deleted: id, day: existing.day, summary: dayCtx.summary });
  }

  // 6. PUT /api/agent/day/:day/profile
  const profMatch = /^\/api\/agent\/day\/(\d{4}-\d{2}-\d{2})\/profile$/.exec(pathname);
  if (profMatch && request.method === 'PUT') {
    const dayStr = profMatch[1];
    if (parseDayUtcMs(dayStr) == null) {
      return jsonResponse({ error: 'invalid_day' }, 400);
    }
    let body;
    try {
      body = await readJsonBody(request, MAX_AGENT_BODY_BYTES);
    } catch {
      return jsonResponse({ error: 'invalid_json' }, 400);
    }
    const profileId = typeof body?.profile_id === 'string' ? body.profile_id.trim() : '';
    if (!profileId || !(await db.getActiveProfileById(userEmail, profileId))) {
      return jsonResponse({ error: 'profile_not_found' }, 404);
    }
    await db.applySync(userEmail, {
      day_meta: [{ day: dayStr, profile_id: profileId, updated_at: nowMs }],
    });
    const dayCtx = await buildDayContext(db, baseFoods, userEmail, dayStr);
    return jsonResponse({ day: dayStr, profile_id: profileId, summary: dayCtx.summary });
  }

  // 7. GET /api/agent/days?from=YYYY-MM-DD&to=YYYY-MM-DD
  if (pathname === '/api/agent/days' && request.method === 'GET') {
    const defaultTo = formatUtcDay(nowMs);
    const defaultFrom = formatUtcDay(nowMs - 13 * 86400_000);
    const fromDay = url.searchParams.get('from') || defaultFrom;
    const toDay = url.searchParams.get('to') || defaultTo;
    const fromMs = parseDayUtcMs(fromDay);
    const toMs = parseDayUtcMs(toDay);
    if (fromMs == null || toMs == null || fromMs > toMs) {
      return jsonResponse({ error: 'invalid_date_range' }, 400);
    }
    if (Math.floor((toMs - fromMs) / 86400_000) + 1 > 366) {
      return jsonResponse({ error: 'date_range_too_large' }, 400);
    }
    return jsonResponse({ email: userEmail, days: await db.getDays(userEmail, fromDay, toDay) });
  }

  return jsonResponse({ error: 'not_found' }, 404);
}

export async function handleApi(request, ctx) {
  const { db, auth, off, now } = ctx;
  const url = new URL(request.url);
  const pathname = decodeURIComponent(url.pathname);

  // 1. Unauthenticated health endpoint
  if (pathname === '/api/health' && (request.method === 'GET' || request.method === 'HEAD')) {
    let dbOk = false;
    try {
      dbOk = await db.healthCheck();
    } catch {
      dbOk = false;
    }
    return jsonResponse({ ok: dbOk, db: dbOk, auth_mode: auth.mode }, dbOk ? 200 : 503);
  }

  // 2. Agent API (Edge JWT + revocable Bearer Personal API Key)
  if (pathname.startsWith('/api/agent/')) {
    return handleAgentApi(request, url, pathname, ctx);
  }

  // 3. Interactive routes: strictly CF Access User JWT with email
  const user = await auth.verifyRequest(request);
  if (!user) {
    return jsonResponse({ error: 'unauthorized' }, 401);
  }

  if (pathname === '/api/me' && request.method === 'GET') {
    return jsonResponse({ email: user.email, server_time: now() });
  }

  // Interactive Personal API Key management (CF Access User JWT ONLY)
  if (pathname === '/api/keys' && request.method === 'GET') {
    return jsonResponse({ keys: await db.listApiKeys(user.email) });
  }
  if (pathname === '/api/keys' && request.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(request, MAX_SEARCH_BODY_BYTES);
    } catch (err) {
      return jsonResponse({ error: 'invalid_json' }, err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400);
    }
    const label = typeof body?.label === 'string' ? body.label.trim().slice(0, 64) : '';
    if (!label) {
      return jsonResponse({ error: 'label_required' }, 400);
    }
    const minted = await generateApiKeyToken();
    const key = await db.createApiKey(user.email, {
      id: `key:${globalThis.crypto.randomUUID()}`,
      label,
      key_prefix: minted.key_prefix,
      key_hash: minted.key_hash,
      created_at: now(),
    });
    return jsonResponse({ key, token: minted.token }, 201);
  }
  if (pathname.startsWith('/api/keys/') && request.method === 'DELETE') {
    const id = decodeURIComponent(pathname.slice('/api/keys/'.length));
    if (!id) {
      return jsonResponse({ error: 'invalid_key_id' }, 400);
    }
    const revoked = await db.revokeApiKey(user.email, id, now());
    if (!revoked) {
      return jsonResponse({ error: 'key_not_found' }, 404);
    }
    return jsonResponse({ revoked: id });
  }

  if (pathname.startsWith('/api/off/barcode/') && request.method === 'GET') {
    const ean = pathname.slice('/api/off/barcode/'.length);
    if (!EAN_RE.test(ean)) {
      return jsonResponse({ error: 'invalid_ean' }, 400);
    }
    const result = await off.lookupBarcode(ean);
    return jsonResponse(result.body, result.status);
  }

  if (pathname === '/api/off/search' && request.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(request, MAX_SEARCH_BODY_BYTES);
    } catch (err) {
      return jsonResponse(
        { error: err.code === 'PAYLOAD_TOO_LARGE' ? 'payload_too_large' : 'invalid_json' },
        err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400,
      );
    }
    const q = typeof body?.q === 'string' ? body.q.trim() : '';
    if (q.length < 2) {
      return jsonResponse({ error: 'query_too_short' }, 400);
    }
    const limit = body?.limit == null ? 8 : Number(body.limit);
    if (!Number.isFinite(limit) || limit < 1 || limit > 10) {
      return jsonResponse({ error: 'invalid_limit' }, 400);
    }
    let userPrefs = null;
    if (!body?.lang) {
      const state = await db.getSyncSince(user.email, 0);
      userPrefs = state.user_prefs?.prefs || null;
    }
    const lang = resolveLocale(body?.lang, userPrefs);
    const result = await off.searchProducts(user.email, q, limit, lang);
    return jsonResponse(result.body, result.status);
  }

  if (pathname === '/api/sync' && request.method === 'GET') {
    const sinceRaw = url.searchParams.get('since');
    const since = sinceRaw == null || sinceRaw === '' ? 0 : Number(sinceRaw);
    if (!Number.isFinite(since) || since < 0) {
      return jsonResponse({ error: 'invalid_since' }, 400);
    }
    return jsonResponse(await db.getSyncSince(user.email, since));
  }

  if (pathname === '/api/sync' && request.method === 'POST') {
    let body;
    try {
      body = await readJsonBody(request, MAX_SYNC_BODY_BYTES);
    } catch (err) {
      return jsonResponse(
        { error: err.code === 'PAYLOAD_TOO_LARGE' ? 'payload_too_large' : 'invalid_json' },
        err.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400,
      );
    }
    try {
      return jsonResponse(await db.applySync(user.email, body));
    } catch (err) {
      if (err instanceof ValidationError || err?.name === 'ValidationError') {
        return jsonResponse({ error: 'validation_error', details: err.details }, 400);
      }
      throw err;
    }
  }

  if (pathname === '/api/days' && request.method === 'GET') {
    const todayMs = now();
    const defaultTo = formatUtcDay(todayMs);
    const defaultFrom = formatUtcDay(todayMs - 13 * 86400_000);
    const fromDay = url.searchParams.get('from') || defaultFrom;
    const toDay = url.searchParams.get('to') || defaultTo;
    const fromMs = parseDayUtcMs(fromDay);
    const toMs = parseDayUtcMs(toDay);
    if (fromMs == null || toMs == null || fromMs > toMs) {
      return jsonResponse({ error: 'invalid_date_range' }, 400);
    }
    if (Math.floor((toMs - fromMs) / 86400_000) + 1 > 366) {
      return jsonResponse({ error: 'date_range_too_large' }, 400);
    }
    return jsonResponse({ email: user.email, days: await db.getDays(user.email, fromDay, toDay) });
  }

  return jsonResponse({ error: 'not_found' }, 404);
}
