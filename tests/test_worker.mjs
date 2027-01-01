import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';

import { createWorkerHandler } from '../worker/index.js';
import { createSqliteD1 } from './lib/d1-sqlite.mjs';

const TEAM_DOMAIN = 'worker-team.cloudflareaccess.com';
const ISSUER = `https://${TEAM_DOMAIN}`;
const AUD = 'worker-test-aud-123';
const ORIGIN = 'https://cal.example.com';

function base64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function generateRsaKey(kid) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' };
  return { kid, publicKey, privateKey, jwk };
}

function signJwt(payload, privateKey, kid) {
  const h = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }));
  const p = base64Url(JSON.stringify(payload));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${h}.${p}`);
  signer.end();
  return `${h}.${p}.${base64Url(signer.sign(privateKey))}`;
}

function createMockAssets() {
  const files = new Map([
    ['/', { body: '<!doctype html><title>cal</title>', type: 'text/html; charset=utf-8' }],
    ['/sw.js', { body: '// sw', type: 'application/javascript; charset=utf-8' }],
    ['/manifest.webmanifest', { body: '{"name":"Cal"}', type: 'application/manifest+json' }],
    ['/AGENTS.md', { body: '# Cal Guide', type: 'text/markdown' }],
    ['/data/base-foods-en.json', { body: '{"version":1,"foods":[]}', type: 'application/json' }],
    ['/data/base-foods-it.json', { body: '{"version":1,"foods":[]}', type: 'application/json' }],
    ['/icons/icon-192.png', { body: 'png', type: 'image/png' }],
    ['/styles.css', { body: 'body{}', type: 'text/css' }],
  ]);
  return {
    async fetch(req) {
      const p = new URL(req.url).pathname;
      const hit = files.get(p);
      if (!hit) return new Response('Not found', { status: 404 });
      return new Response(hit.body, {
        status: 200,
        headers: { 'Content-Type': hit.type },
      });
    },
  };
}

describe('Cloudflare Workers + D1 adapter (real worker/index.js)', () => {
  it('serves static headers, maps /agents.md, blocks traversal, and handles full API + D1 lifecycle', async () => {
    const key = generateRsaKey('wkid-1');
    let fakeNowMs = Date.UTC(2026, 6, 1, 12, 0, 0);
    let jwksFetchCount = 0;
    let offFetchCount = 0;

    const d1 = createSqliteD1();
    const env = {
      DB: d1,
      ASSETS: createMockAssets(),
      CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
      CF_ACCESS_AUD: AUD,
      OFF_USER_AGENT: 'CalPWA/1.0 (+https://cal.example.com)',
    };

    const worker = createWorkerHandler({
      now: () => fakeNowMs,
      jwksFetch: async () => {
        jwksFetchCount += 1;
        return {
          ok: true,
          status: 200,
          async json() {
            return { keys: [key.jwk] };
          },
        };
      },
      offFetch: async (url) => {
        offFetchCount += 1;
        if (String(url).includes('/api/v2/product/')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            async json() {
              return {
                status: 1,
                product: {
                  code: '8001122334455',
                  product_name_it: 'Pasta integrale',
                  brands: 'Generic',
                  nutriments: {
                    'energy-kcal_100g': 345,
                    carbohydrates_100g: 66,
                    proteins_100g: 13,
                    fat_100g: 2.5,
                  },
                },
              };
            },
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          async json() {
            return {
              hits: [{
                code: '9001',
                product_name_it: 'Latte parzialmente scremato',
                brands: 'Generic',
                nutriments: { 'energy-kcal_100g': 46, carbohydrates_100g: 4.9, proteins_100g: 3.3, fat_100g: 1.5 },
              }],
            };
          },
        };
      },
    });

    const call = (path, init = {}) => worker.fetch(new Request(`${ORIGIN}${path}`, init), env);
    const userJwt = (email) => signJwt(
      { iss: ISSUER, aud: [AUD], exp: Math.floor(fakeNowMs / 1000) + 3600, email, sub: email },
      key.privateKey,
      key.kid,
    );
    const svcJwt = () => signJwt(
      { iss: ISSUER, aud: [AUD], exp: Math.floor(fakeNowMs / 1000) + 3600, common_name: 'cal-agent', sub: 'svc' },
      key.privateKey,
      key.kid,
    );

    // 1. Static asset Cache-Control headers, /agents.md alias, and traversal 403.
    const rRoot = await call('/');
    assert.equal(rRoot.status, 200);
    assert.equal(rRoot.headers.get('cache-control'), 'no-store');
    assert.equal(rRoot.headers.get('x-content-type-options'), 'nosniff');

    const rSw = await call('/sw.js');
    assert.equal(rSw.headers.get('cache-control'), 'no-store, no-cache, must-revalidate');

    const rManifest = await call('/manifest.webmanifest');
    assert.equal(rManifest.headers.get('cache-control'), 'private');

    const rAgentsLower = await call('/agents.md');
    assert.equal(rAgentsLower.status, 200);
    assert.equal(rAgentsLower.headers.get('content-type'), 'text/markdown; charset=utf-8');
    assert.equal(rAgentsLower.headers.get('cache-control'), 'private, no-cache');
    assert.equal(await rAgentsLower.text(), '# Cal Guide');

    const rIcon = await call('/icons/icon-192.png');
    assert.equal(rIcon.headers.get('cache-control'), 'private, max-age=86400');

    assert.equal((await call('/icons/..%2fmanifest.webmanifest')).status, 403);
    assert.equal((await call('/core/..%5cserver/auth.js')).status, 403);
    // WHATWG URL normalizes unencoded/percent-encoded dot-segments to /server/auth.js -> not in ASSETS (404).
    assert.equal((await call('/core/%2e%2e/server/auth.js')).status, 404);
    assert.equal((await call('/missing.js')).status, 404);

    // 2. Health endpoint & strict /api/me auth.
    const rHealth = await call('/api/health');
    assert.equal(rHealth.status, 200);
    assert.deepEqual(await rHealth.json(), { ok: true, db: true, auth_mode: 'cf_access' });

    const tokA = userJwt('alice@example.com');
    const tokB = userJwt('bob@example.com');
    const svc = svcJwt();

    assert.equal((await call('/api/me')).status, 401);
    assert.equal((await call('/api/me', { headers: { 'Cf-Access-Jwt-Assertion': svc } })).status, 401);
    assert.equal((await (await call('/api/me', { headers: { 'Cf-Access-Jwt-Assertion': tokA } })).json()).email, 'alice@example.com');
    assert.equal((await (await call('/api/me', { headers: { 'Cf-Access-Jwt-Assertion': tokB } })).json()).email, 'bob@example.com');
    // Verifier must be cached per Worker isolate so JWKS is fetched once across valid JWT calls.
    assert.equal(jwksFetchCount, 1);

    // 3. Atomic D1 batch() sync LWW, tombstones, and multi-user isolation.
    const sync1 = await (await call('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': tokA },
      body: JSON.stringify({
        entries: [{
          id: 'e-1', day: '2026-07-01', slot: 'pranzo', name: 'Lunch', grams: 100,
          kcal: 500, carbs: 50, protein: 30, fat: 15, updated_at: 2000, deleted_at: null,
        }],
        profiles: [{
          id: 'prof:rest', name: 'Rest', kcal: 2000, protein: 130, carbs: 210, fat: 70,
          sort_order: 0, updated_at: 2000, deleted_at: null,
        }],
      }),
    })).json();
    assert.equal(sync1.applied.entries, 1);
    assert.equal(sync1.skipped.entries, 0);

    // Stale write must be skipped by WHERE excluded.updated_at >= entries.updated_at.
    const syncStale = await (await call('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': tokA },
      body: JSON.stringify({
        entries: [{
          id: 'e-1', day: '2026-07-01', slot: 'pranzo', name: 'Stale', grams: 50,
          kcal: 100, carbs: 10, protein: 10, fat: 1, updated_at: 1000, deleted_at: null,
        }],
      }),
    })).json();
    assert.equal(syncStale.applied.entries, 0);
    assert.equal(syncStale.skipped.entries, 1);

    // User B cannot see Alice's rows.
    const pullB = await (await call('/api/sync?since=0', {
      headers: { 'Cf-Access-Jwt-Assertion': tokB },
    })).json();
    assert.equal(pullB.entries.length, 0);

    // 4. API key CRUD + Agent API via Service Token + Bearer.
    const createKeyRes = await call('/api/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': tokA },
      body: JSON.stringify({ label: 'Worker Agent' }),
    });
    assert.equal(createKeyRes.status, 201);
    const { key: keyRow, token: bearer } = await createKeyRes.json();

    const agentHeaders = {
      'Cf-Access-Jwt-Assertion': svc,
      Authorization: `Bearer ${bearer}`,
      'Content-Type': 'application/json',
      'CF-Connecting-IP': '198.51.100.12',
    };

    const search = await (await call('/api/agent/search?q=pasta', { headers: agentHeaders })).json();
    assert.ok(search.base.some((f) => f.id === 'base:pasta-di-semola-cruda'));

    const logged = await call('/api/agent/log', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        day: '2026-07-01',
        slot: 'cena',
        items: [{ food_id: 'base:petto-di-pollo-crudo', grams: 200 }],
      }),
    });
    assert.equal(logged.status, 201);
    const loggedBody = await logged.json();
    assert.equal(loggedBody.summary.totals.kcal, 500 + loggedBody.entries[0].kcal);

    // Soft-delete propagates to /api/sync.
    const entryId = loggedBody.entries[0].id;
    assert.equal((await call(`/api/agent/entries/${encodeURIComponent(entryId)}`, { method: 'DELETE', headers: agentHeaders })).status, 200);
    const deltaA = await (await call('/api/sync?since=2000', { headers: { 'Cf-Access-Jwt-Assertion': tokA } })).json();
    assert.ok(deltaA.entries.some((e) => e.id === entryId && e.deleted_at != null));

    // 5. D1-backed OFF barcode cache & 8 req/min search limit.
    const b1 = await (await call('/api/off/barcode/8001122334455', { headers: { 'Cf-Access-Jwt-Assertion': tokA } })).json();
    assert.equal(b1.found, true);
    assert.equal(b1.cached, false);
    const b2 = await (await call('/api/off/barcode/8001122334455', { headers: { 'Cf-Access-Jwt-Assertion': tokA } })).json();
    assert.equal(b2.cached, true);
    assert.equal(offFetchCount, 1);

    for (let i = 0; i < 8; i += 1) {
      const sr = await call('/api/off/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': tokA },
        body: JSON.stringify({ q: 'latte' }),
      });
      assert.equal(sr.status, 200);
    }
    const srBlocked = await call('/api/off/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': tokA },
      body: JSON.stringify({ q: 'latte' }),
    });
    assert.equal(srBlocked.status, 429);

    // 6. D1-backed failed-auth rate limit (10/5m -> 429).
    const badIp = '203.0.113.99';
    for (let i = 0; i < 10; i += 1) {
      assert.equal(
        (await call('/api/agent/context', {
          headers: { 'Cf-Access-Jwt-Assertion': svc, Authorization: 'Bearer cal_invalid', 'CF-Connecting-IP': badIp },
        })).status,
        401,
      );
    }
    assert.equal(
      (await call('/api/agent/context', {
        headers: { 'Cf-Access-Jwt-Assertion': svc, Authorization: `Bearer ${bearer}`, 'CF-Connecting-IP': badIp },
      })).status,
      429,
    );

    // Revoke key -> 401.
    assert.equal((await call(`/api/keys/${encodeURIComponent(keyRow.id)}`, { method: 'DELETE', headers: { 'Cf-Access-Jwt-Assertion': tokA } })).status, 200);
    assert.equal((await call('/api/agent/context', { headers: agentHeaders })).status, 401);
  });

  it('covers D1 6-collection sync, LWW tie vs stale, getDays, listApiKeys, profile lookup, cross-tenant 404, rate-limit rollover, bilingual base foods, and fail-closed 500', async () => {
    const key = generateRsaKey('wkid-2');
    let fakeNowMs = Date.UTC(2026, 6, 10, 12, 0, 0);
    const d1 = createSqliteD1();
    const env = {
      DB: d1,
      ASSETS: createMockAssets(),
      CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
      CF_ACCESS_AUD: AUD,
    };
    const worker = createWorkerHandler({
      now: () => fakeNowMs,
      agentKeyMaxReqs: 3,
      jwksFetch: async () => ({
        ok: true,
        status: 200,
        async json() { return { keys: [key.jwk] }; },
      }),
      offFetch: async () => ({ ok: false, status: 404, headers: new Headers(), async json() { return {}; } }),
    });
    const call = (p, init = {}, customEnv = env) => worker.fetch(new Request(`${ORIGIN}${p}`, init), customEnv);
    const userJwt = (email) => signJwt(
      { iss: ISSUER, aud: [AUD], exp: Math.floor(fakeNowMs / 1000) + 3600, email, sub: email },
      key.privateKey,
      key.kid,
    );
    const svcJwt = () => signJwt(
      { iss: ISSUER, aud: [AUD], exp: Math.floor(fakeNowMs / 1000) + 3600, common_name: 'cal-agent', sub: 'svc' },
      key.privateKey,
      key.kid,
    );

    const tokA = userJwt('alice@example.com');
    const tokB = userJwt('bob@example.com');
    const svc = svcJwt();

    // Missing CF Access env fails closed with 500
    const badEnvRes = await call('/api/health', {}, { DB: d1, ASSETS: createMockAssets() });
    assert.equal(badEnvRes.status, 500);
    assert.equal((await badEnvRes.json()).error, 'auth_config_error');

    // Malformed percent-encoding -> 400; missing ASSETS -> 404
    assert.equal((await call('/%E0%A4%A')).status, 400);
    assert.equal((await call('/styles.css', {}, { ...env, ASSETS: undefined })).status, 404);

    // Serving /data/base-foods-en.json & /data/base-foods-it.json
    for (const p of ['/data/base-foods-en.json', '/data/base-foods-it.json']) {
      const r = await call(p);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('cache-control'), 'private, no-cache');
      assert.match(r.headers.get('content-type') || '', /application\/json/);
    }

    // Full 6-collection sync for Alice
    const syncAll = await (await call('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': tokA },
      body: JSON.stringify({
        foods: [{
          id: 'food:1', name: 'Oats', source: 'custom', state: 'dry', per_unit: '100g',
          kcal: 370, carbs: 60, protein: 13, fat: 7, sat_fat: 1.2, salt: 0.01,
          servings: [{ label: '1 cup', grams: 80 }], tags: ['fiber'], updated_at: 2000, deleted_at: null,
        }],
        entries: [{
          id: 'ent:1', day: '2026-07-10', slot: 'colazione', food_id: 'food:1', name: 'Oats', grams: 50,
          kcal: 185, carbs: 30, protein: 6.5, fat: 3.5, updated_at: 2000, deleted_at: null,
        }],
        templates: [{
          id: 'tpl:1', name: 'Morning Bowl', default_slot: 'colazione',
          items: [{ food_id: 'food:1', name: 'Oats', grams: 50, kcal: 185, carbs: 30, protein: 6.5, fat: 3.5 }],
          tags: ['quick'], updated_at: 2000, deleted_at: null,
        }],
        profiles: [{
          id: 'prof:train', name: 'Training', kcal: 2500, protein: 150, carbs: 300, fat: 75,
          stretch_protein: 170, sort_order: 0, updated_at: 2000, deleted_at: null,
        }],
        day_meta: [{ day: '2026-07-10', profile_id: 'prof:train', updated_at: 2000 }],
        user_prefs: {
          prefs: { proteinFirst: true, neutralColors: true, showSatSalt: true, defaultMealByClock: true, lang: 'en' },
          tags: [{ id: 'sweet', label: 'Sweet', icon: '', dailyMax: 1 }],
          updated_at: 2000,
        },
      }),
    })).json();
    assert.deepEqual(syncAll.applied, { foods: 1, entries: 1, templates: 1, profiles: 1, day_meta: 1, user_prefs: 1 });

    // LWW tie (updated_at === 2000) MUST win; stale (1999) MUST skip
    const syncTie = await (await call('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': tokA },
      body: JSON.stringify({
        foods: [{
          id: 'food:1', name: 'Oats Tie Winner', source: 'custom', state: 'dry', per_unit: '100g',
          kcal: 375, carbs: 61, protein: 13, fat: 7, updated_at: 2000, deleted_at: null,
        }],
        entries: [{
          id: 'ent:1', day: '2026-07-10', slot: 'breakfast', name: 'Oats Stale', grams: 50,
          kcal: 111, carbs: 10, protein: 5, fat: 1, updated_at: 1999, deleted_at: null,
        }],
      }),
    })).json();
    assert.equal(syncTie.applied.foods, 1);
    assert.equal(syncTie.skipped.entries, 1);

    // getSyncSince returns all 6 collections with normalized slots and LWW tie winner
    const pulled = await (await call('/api/sync?since=0', {
      headers: { 'Cf-Access-Jwt-Assertion': tokA },
    })).json();
    assert.equal(pulled.foods[0].name, 'Oats Tie Winner');
    assert.equal(pulled.entries[0].slot, 'breakfast');
    assert.equal(pulled.templates[0].default_slot, 'breakfast');
    assert.equal(pulled.profiles[0].id, 'prof:train');
    assert.equal(pulled.day_meta[0].profile_id, 'prof:train');
    assert.equal(pulled.user_prefs.prefs.lang, 'en');
    assert.equal(pulled.user_prefs.tags[0].id, 'sweet');

    // Empty sync payload hits 0-stmt branch cleanly
    const syncEmpty = await (await call('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': tokA },
      body: '{}',
    })).json();
    assert.equal(syncEmpty.applied.foods, 0);

    // D1 getDays()
    const days = await (await call('/api/days?from=2026-07-10&to=2026-07-10', {
      headers: { 'Cf-Access-Jwt-Assertion': tokA },
    })).json();
    assert.equal(days.days.length, 1);
    assert.equal(days.days[0].profile_id, 'prof:train');
    assert.equal(days.days[0].by_slot.breakfast.kcal, 185);

    // Create API keys for Alice and Bob, verify listApiKeys() omits key_hash
    const { token: tokKeyA } = await (await call('/api/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': tokA },
      body: JSON.stringify({ label: 'Alice Worker Key' }),
    })).json();
    const { token: tokKeyB } = await (await call('/api/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': tokB },
      body: JSON.stringify({ label: 'Bob Worker Key' }),
    })).json();
    const keysList = await (await call('/api/keys', { headers: { 'Cf-Access-Jwt-Assertion': tokA } })).json();
    assert.equal(keysList.keys.length, 1);
    assert.equal(keysList.keys[0].key_hash, undefined);

    const hAgentA = { 'Cf-Access-Jwt-Assertion': svc, Authorization: `Bearer ${tokKeyA}`, 'Content-Type': 'application/json' };
    const hAgentB = { 'Cf-Access-Jwt-Assertion': svc, Authorization: `Bearer ${tokKeyB}`, 'Content-Type': 'application/json' };

    // Bilingual POST /api/agent/log resolving base:* in both en and it
    const logEn = await (await call('/api/agent/log', {
      method: 'POST',
      headers: hAgentA,
      body: JSON.stringify({ day: '2026-07-10', slot: 'lunch', lang: 'en', items: [{ food_id: 'base:pasta-di-semola-cruda', grams: 100 }] }),
    })).json();
    const logIt = await (await call('/api/agent/log', {
      method: 'POST',
      headers: hAgentA,
      body: JSON.stringify({ day: '2026-07-10', slot: 'cena', lang: 'it', items: [{ food_id: 'base:pasta-di-semola-cruda', grams: 100 }] }),
    })).json();
    assert.equal(logEn.entries[0].kcal, logIt.entries[0].kcal);
    assert.equal(logIt.slot, 'dinner');
    assert.notEqual(logEn.entries[0].name, logIt.entries[0].name);

    // PUT /api/agent/day/:day/profile exercises getActiveProfileById() (3rd request for Alice key)
    const setProf = await call('/api/agent/day/2026-07-10/profile', {
      method: 'PUT',
      headers: hAgentA,
      body: JSON.stringify({ profile_id: 'prof:train' }),
    });
    assert.equal(setProf.status, 200);

    // D1 rate_limits window rollover: 4th request hits 429 -> advance fakeNowMs past 60s -> 200!
    assert.equal((await call('/api/agent/context?day=2026-07-10', { headers: hAgentA })).status, 429);
    fakeNowMs += 61_000;
    const afterRollover = await call('/api/agent/context?day=2026-07-10', { headers: hAgentA });
    assert.equal(afterRollover.status, 200);

    // Cross-tenant PATCH & DELETE -> 404
    const targetId = logEn.entries[0].id;
    assert.equal((await call(`/api/agent/entries/${encodeURIComponent(targetId)}`, { method: 'PATCH', headers: hAgentB, body: JSON.stringify({ grams: 80 }) })).status, 404);
    assert.equal((await call(`/api/agent/entries/${encodeURIComponent(targetId)}`, { method: 'DELETE', headers: hAgentB })).status, 404);

    // Unhandled DB error returns 500 JSON cleanly
    const brokenDb = { prepare() { throw new Error('db down'); }, async batch() { throw new Error('db down'); } };
    const errRes = await call('/api/sync?since=0', { headers: { 'Cf-Access-Jwt-Assertion': tokA } }, { ...env, DB: brokenDb });
    assert.equal(errRes.status, 500);
    assert.equal((await errRes.json()).error, 'internal_error');
  });
});
