import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { createApp } from '../server/http.js';
import { checkMacroSanity, validateProfileExport } from '../src/core/schema.js';

const execFileAsync = promisify(execFile);
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

function signJwt(payload, privateKey, { kid, alg = 'RS256', tamperSig = false } = {}) {
  const header = { alg, typ: 'JWT', ...(kid ? { kid } : {}) };
  const h = base64Url(JSON.stringify(header));
  const p = base64Url(JSON.stringify(payload));
  if (alg === 'none') {
    return `${h}.${p}.`;
  }
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${h}.${p}`);
  signer.end();
  let sig = signer.sign(privateKey);
  if (tamperSig) {
    sig = Buffer.from(sig);
    sig[0] ^= 0xff;
  }
  return `${h}.${p}.${base64Url(sig)}`;
}

const TEAM_DOMAIN = 'example-team.cloudflareaccess.com';
const ISSUER = `https://${TEAM_DOMAIN}`;
const AUD = 'test-aud-123456';

describe('server startup fail-closed', () => {
  it('refuses to start without CF Access env unless ALLOW_DEV_AUTH=1', () => {
    assert.throws(() => createApp({ env: { NODE_ENV: 'production' }, dbPath: ':memory:' }));
    assert.throws(() => createApp({ env: { NODE_ENV: 'production', ALLOW_DEV_AUTH: '1' }, dbPath: ':memory:' }));

    const devApp = createApp({
      env: { NODE_ENV: 'production', ALLOW_DEV_AUTH: '1', DEV_USER_EMAIL: 'dev@example.com' },
      dbPath: ':memory:',
      log: () => {},
    });
    assert.equal(devApp.auth.mode, 'dev');
    devApp.db.close();
  });
});

describe('Node adapter API, RS256 auth, sync isolation, OFF proxy, static mounts', () => {
  let tmpDir;
  let webDir;
  let dataDir;
  let key1;
  let key2;
  let currentJwksKeys;
  let jwksFetchCount;
  let offCalls;
  let offHandler;
  let fakeNowMs;
  let app;
  let baseUrl;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cal-server-test-'));
    webDir = path.join(tmpDir, 'web');
    dataDir = path.join(tmpDir, 'data');
    fs.mkdirSync(path.join(webDir, 'icons'), { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>cal</title>');
    fs.writeFileSync(path.join(webDir, 'styles.css'), 'body{}');
    fs.writeFileSync(path.join(webDir, 'manifest.webmanifest'), '{"name":"cal"}');
    fs.writeFileSync(path.join(webDir, 'sw.js'), '// sw');
    fs.writeFileSync(path.join(webDir, 'icons', 'icon-192.png'), Buffer.from([137, 80, 78, 71]));
    fs.writeFileSync(path.join(dataDir, 'base-foods-it.json'), '{"version":1,"foods":[]}');

    key1 = generateRsaKey('kid-1');
    key2 = generateRsaKey('kid-2');
    currentJwksKeys = [key1.jwk];
    jwksFetchCount = 0;
    offCalls = [];
    offHandler = null;
    fakeNowMs = Date.UTC(2026, 4, 1, 12, 0, 0);

    app = createApp({
      dbPath: path.join(tmpDir, 'cal.sqlite'),
      cfTeamDomain: TEAM_DOMAIN,
      cfAud: AUD,
      webDir,
      dataDir,
      now: () => fakeNowMs,
      log: () => {},
      jwksFetch: async (url) => {
        jwksFetchCount += 1;
        assert.equal(url, `${ISSUER}/cdn-cgi/access/certs`);
        return {
          ok: true,
          status: 200,
          async json() {
            return { keys: currentJwksKeys };
          },
        };
      },
      offFetch: async (url, init) => {
        offCalls.push({ url, init });
        if (offHandler) return offHandler(url, init);
        return { ok: false, status: 500, headers: new Headers(), async json() { return {}; } };
      },
    });

    const addr = await app.listen(0, '127.0.0.1');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function tokenFor(email, overrides = {}, key = key1, opts = {}) {
    const nowSec = Math.floor(fakeNowMs / 1000);
    const payload = {
      iss: ISSUER,
      aud: [AUD],
      exp: nowSec + 3600,
      email,
      sub: `sub-${email}`,
      ...overrides,
    };
    return signJwt(payload, key.privateKey, { kid: key.kid, ...opts });
  }

  it('serves /api/health unauthenticated with db status', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), { ok: true, db: true, auth_mode: 'cf_access' });
  });

  it('rejects invalid JWTs and ignores spoofed email header', async () => {
    const nowSec = Math.floor(fakeNowMs / 1000);
    const badTokens = [
      ['missing', null],
      ['expired', tokenFor('a@example.com', { exp: nowSec - 120 })],
      ['wrong aud', tokenFor('a@example.com', { aud: ['other-aud'] })],
      ['wrong iss', tokenFor('a@example.com', { iss: 'https://evil.cloudflareaccess.com' })],
      ['tampered', tokenFor('a@example.com', {}, key1, { tamperSig: true })],
      ['alg none', tokenFor('a@example.com', {}, key1, { alg: 'none' })],
    ];

    for (const [label, tok] of badTokens) {
      const headers = { 'Cf-Access-Authenticated-User-Email': 'spoofed@example.com' };
      if (tok) headers['Cf-Access-Jwt-Assertion'] = tok;
      const resMe = await fetch(`${baseUrl}/api/me`, { headers });
      assert.equal(resMe.status, 401, `/api/me should reject ${label}`);
      const resSync = await fetch(`${baseUrl}/api/sync`, { headers });
      assert.equal(resSync.status, 401, `/api/sync should reject ${label}`);
    }

    const valid = tokenFor('Alice@Example.com');
    const res = await fetch(`${baseUrl}/api/me`, {
      headers: {
        'Cf-Access-Jwt-Assertion': valid,
        'Cf-Access-Authenticated-User-Email': 'evil@example.com',
      },
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).email, 'alice@example.com');
  });

  it('refreshes JWKS once on unknown kid rotation after cooldown', async () => {
    const beforeCount = jwksFetchCount;
    currentJwksKeys = [key1.jwk, key2.jwk];
    const rotatedToken = tokenFor('bob@example.com', {}, key2);

    const resEarly = await fetch(`${baseUrl}/api/me`, {
      headers: { 'Cf-Access-Jwt-Assertion': rotatedToken },
    });
    assert.equal(resEarly.status, 401);
    assert.equal(jwksFetchCount, beforeCount);

    fakeNowMs += 31_000;
    const res = await fetch(`${baseUrl}/api/me`, {
      headers: { 'Cf-Access-Jwt-Assertion': rotatedToken },
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).email, 'bob@example.com');
    assert.equal(jwksFetchCount, beforeCount + 1);
  });

  it('isolates multi-user data and applies LWW delta sync + tombstones', async () => {
    const tokA = tokenFor('usera@example.com');
    const tokB = tokenFor('userb@example.com');

    const syncA1 = await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cf-Access-Jwt-Assertion': tokA,
      },
      body: JSON.stringify({
        user_email: 'userb@example.com',
        foods: [{
          id: 'f-shared-id',
          name: 'User A Food',
          source: 'custom',
          state: 'ready',
          per_unit: '100g',
          kcal: 100,
          carbs: 10,
          protein: 10,
          fat: 2,
          updated_at: 1000,
          deleted_at: null,
        }],
        entries: [{
          id: 'e-1',
          day: '2026-05-01',
          slot: 'pranzo',
          name: 'A Lunch',
          grams: 100,
          kcal: 500,
          carbs: 60,
          protein: 30,
          fat: 15,
          updated_at: 1000,
          deleted_at: null,
        }],
        day_meta: [{ day: '2026-05-01', profile_id: 'training', updated_at: 1000 }],
      }),
    });
    assert.equal(syncA1.status, 200);
    const syncA1Body = await syncA1.json();
    assert.equal(syncA1Body.applied.foods, 1);
    assert.equal(syncA1Body.applied.entries, 1);

    const pullB = await (await fetch(`${baseUrl}/api/sync?since=0`, {
      headers: { 'Cf-Access-Jwt-Assertion': tokB },
    })).json();
    assert.equal(pullB.foods.length, 0);
    assert.equal(pullB.entries.length, 0);

    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cf-Access-Jwt-Assertion': tokB,
      },
      body: JSON.stringify({
        entries: [{
          id: 'e-1',
          day: '2026-05-01',
          slot: 'cena',
          name: 'B Dinner',
          grams: 200,
          kcal: 900,
          carbs: 80,
          protein: 50,
          fat: 40,
          updated_at: 9999,
          deleted_at: null,
        }],
      }),
    });

    const staleBody = await (await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cf-Access-Jwt-Assertion': tokA,
      },
      body: JSON.stringify({
        entries: [{
          id: 'e-1',
          day: '2026-05-01',
          slot: 'pranzo',
          name: 'Stale Lunch',
          grams: 100,
          kcal: 111,
          carbs: 10,
          protein: 10,
          fat: 1,
          updated_at: 500,
          deleted_at: null,
        }],
      }),
    })).json();
    assert.equal(staleBody.applied.entries, 0);
    assert.equal(staleBody.skipped.entries, 1);

    const daysA = await (await fetch(`${baseUrl}/api/days?from=2026-05-01&to=2026-05-01`, {
      headers: { 'Cf-Access-Jwt-Assertion': tokA },
    })).json();
    assert.equal(daysA.days.length, 1);
    assert.equal(daysA.days[0].kcal, 500);
    assert.equal(daysA.days[0].profile_id, 'training');

    const daysB = await (await fetch(`${baseUrl}/api/days?from=2026-05-01&to=2026-05-01`, {
      headers: { 'Cf-Access-Jwt-Assertion': tokB },
    })).json();
    assert.equal(daysB.days.length, 1);
    assert.equal(daysB.days[0].kcal, 900);

    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cf-Access-Jwt-Assertion': tokA,
      },
      body: JSON.stringify({
        entries: [{
          id: 'e-1',
          day: '2026-05-01',
          slot: 'pranzo',
          name: 'A Lunch',
          grams: 100,
          kcal: 500,
          carbs: 60,
          protein: 30,
          fat: 15,
          updated_at: 2000,
          deleted_at: 2000,
        }],
      }),
    });

    const deltaA = await (await fetch(`${baseUrl}/api/sync?since=1000`, {
      headers: { 'Cf-Access-Jwt-Assertion': tokA },
    })).json();
    assert.equal(deltaA.foods.length, 0);
    assert.equal(deltaA.entries.length, 1);
    assert.equal(deltaA.entries[0].deleted_at, 2000);

    const daysAAfter = await (await fetch(`${baseUrl}/api/days?from=2026-05-01&to=2026-05-01`, {
      headers: { 'Cf-Access-Jwt-Assertion': tokA },
    })).json();
    assert.equal(daysAAfter.days.length, 0);
  });

  it('caches OFF barcode lookups, parses non-numeric nutriments, translates 429, and enforces 8 req/min search limit', async () => {
    const tok = tokenFor('offuser@example.com');
    const authHeaders = { 'Cf-Access-Jwt-Assertion': tok };

    assert.equal((await fetch(`${baseUrl}/api/off/barcode/abc`, { headers: authHeaders })).status, 400);

    offCalls.length = 0;
    offHandler = async (_url, init) => {
      assert.match(init.headers['User-Agent'], /^CalPWA\/1\.0/);
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        async json() {
          return {
            status: 1,
            product: {
              code: '8001234567890',
              product_name_it: 'Biscotti secchi',
              brands: 'Marca Test',
              nutriments: {
                'energy-kcal_100g': '430',
                carbohydrates_100g: '72,5',
                proteins_100g: '8,2',
                fat_100g: '11,4',
                'saturated-fat_100g': '3,1',
                salt_100g: 'None',
              },
            },
          };
        },
      };
    };

    const miss = await fetch(`${baseUrl}/api/off/barcode/8001234567890`, { headers: authHeaders });
    assert.equal(miss.status, 200);
    const missBody = await miss.json();
    assert.equal(missBody.found, true);
    assert.equal(missBody.cached, false);
    assert.equal(missBody.food.carbs, 72.5);
    assert.equal(missBody.food.salt, null);
    assert.equal(offCalls.length, 1);

    const hit = await (await fetch(`${baseUrl}/api/off/barcode/8001234567890`, { headers: authHeaders })).json();
    assert.equal(hit.cached, true);
    assert.equal(offCalls.length, 1);

    offHandler = async () => ({
      ok: false,
      status: 429,
      headers: new Headers({ 'Retry-After': '42' }),
      async json() { return {}; },
    });
    const rl = await fetch(`${baseUrl}/api/off/barcode/8009999999999`, { headers: authHeaders });
    assert.equal(rl.status, 429);
    const rlBody = await rl.json();
    assert.equal(rlBody.error, 'rate_limited');
    assert.equal(rlBody.retry_after_s, 42);

    offHandler = async (_url, init) => {
      const reqBody = JSON.parse(init.body);
      assert.deepEqual(reqBody.langs, ['it']);
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        async json() {
          return {
            hits: [
              {
                code: '111',
                product_name_it: 'Yogurt Bianco',
                brands: 'Brand A',
                nutriments: { 'energy-kcal_100g': 60, carbohydrates_100g: 4, proteins_100g: 5, fat_100g: 2.5 },
              },
              {
                code: '112',
                product_name_it: 'Yogurt bianco',
                brands: 'Brand A',
                nutriments: { 'energy-kcal_100g': 60, carbohydrates_100g: 4, proteins_100g: 5, fat_100g: 2.5 },
              },
              {
                code: '113',
                product_name_it: 'Acqua',
                brands: 'Brand B',
                nutriments: { 'energy-kcal_100g': 0, carbohydrates_100g: 0, proteins_100g: 0, fat_100g: 0 },
              },
            ],
          };
        },
      };
    };

    for (let i = 0; i < 8; i += 1) {
      const sr = await fetch(`${baseUrl}/api/off/search`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: 'yogurt', limit: 5 }),
      });
      assert.equal(sr.status, 200, `search #${i + 1} should succeed`);
      if (i === 0) {
        assert.equal((await sr.json()).results.length, 1);
      }
    }

    const blocked = await fetch(`${baseUrl}/api/off/search`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: 'yogurt' }),
    });
    assert.equal(blocked.status, 429);
  });

  it('serves static mounts with strict cache-control and blocks traversal', async () => {
    const sw = await fetch(`${baseUrl}/sw.js`);
    assert.equal(sw.status, 200);
    assert.equal(sw.headers.get('cache-control'), 'no-store, no-cache, must-revalidate');

    const styles = await fetch(`${baseUrl}/styles.css`);
    assert.equal(styles.status, 200);
    assert.equal(styles.headers.get('cache-control'), 'private, no-cache');

    const manifest = await fetch(`${baseUrl}/manifest.webmanifest`);
    assert.equal(manifest.status, 200);
    assert.equal(manifest.headers.get('cache-control'), 'private');
    assert.match(manifest.headers.get('content-type') || '', /application\/manifest\+json/);

    const core = await fetch(`${baseUrl}/core/schema.js`);
    assert.equal(core.status, 200);
    assert.equal(core.headers.get('cache-control'), 'private, no-cache');

    const data = await fetch(`${baseUrl}/data/base-foods-it.json`);
    assert.equal(data.status, 200);
    assert.equal(data.headers.get('cache-control'), 'private, no-cache');

    const icon = await fetch(`${baseUrl}/icons/icon-192.png`);
    assert.equal(icon.status, 200);
    assert.match(icon.headers.get('cache-control') || '', /^private, max-age=86400/);

    const rawGet = (rawPath) => new Promise((resolve, reject) => {
      const u = new URL(baseUrl);
      const req = http.request({ hostname: u.hostname, port: u.port, path: rawPath, method: 'GET' }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end();
    });

    assert.equal(await rawGet('/core/%2e%2e/server/auth.js'), 403);
    assert.equal(await rawGet('/icons/..%2fmanifest.webmanifest'), 403);
    assert.equal(await rawGet('/core/../server/auth.js'), 403);
    assert.equal(await rawGet('/server/auth.js'), 404);
  });

  it('serves /AGENTS.md and /agents.md with schema-valid ProfileExport example', async () => {
    fs.copyFileSync(path.join(APP_ROOT, 'web', 'AGENTS.md'), path.join(webDir, 'AGENTS.md'));

    const resUpper = await fetch(`${baseUrl}/AGENTS.md`);
    assert.equal(resUpper.status, 200);
    assert.equal(resUpper.headers.get('content-type'), 'text/markdown; charset=utf-8');
    assert.equal(resUpper.headers.get('cache-control'), 'private, no-cache');
    const md = await resUpper.text();
    assert.match(md, /ProfileExport/);

    const resLower = await fetch(`${baseUrl}/agents.md`);
    assert.equal(resLower.status, 200);
    assert.equal(await resLower.text(), md);

    const match = md.match(/```json\s*([\s\S]*?)\s*```/);
    assert.ok(match, 'web/AGENTS.md must include a ```json``` ProfileExport example');
    const validation = validateProfileExport(JSON.parse(match[1]));
    assert.equal(validation.ok, true, `example invalid: ${validation.errors.join(', ')}`);
    for (const food of validation.data.foods) {
      assert.equal(checkMacroSanity(food).ok, true);
    }
  });

  it('seeds profile idempotently via import-profile.mjs and exports valid --sql for D1', async () => {
    const dbFile = path.join(tmpDir, 'cal.sqlite');
    const seedProfile = {
      version: 1,
      exported_at: fakeNowMs,
      prefs: { proteinFirst: true, neutralColors: true, showSatSalt: true, defaultMealByClock: true },
      tags: [{ id: 'tag-a', label: 'Tag A', icon: '★', dailyMax: 2 }],
      profiles: [{
        id: 'prof:seed-1',
        name: 'Base',
        kcal: 2200,
        protein: 140,
        carbs: 220,
        fat: 80,
        stretch_protein: 160,
        sort_order: 0,
        updated_at: fakeNowMs,
        deleted_at: null,
      }],
      foods: [{
        id: 'custom:seed-food',
        name: "O'Brien oats",
        brand: null,
        barcode: null,
        source: 'custom',
        state: 'ready',
        per_unit: '100g',
        kcal: 200,
        carbs: 20,
        protein: 20,
        fat: 5,
        sat_fat: 1,
        salt: 0.5,
        servings: [{ label: '1 portion', grams: 100 }],
        tags: ['tag-a'],
        last_grams: 100,
        use_count: 0,
        updated_at: fakeNowMs,
        deleted_at: null,
      }],
      templates: [{
        id: 'tpl:seed-1',
        name: 'Sample Meal',
        default_slot: 'pranzo',
        items: [{
          food_id: 'custom:seed-food',
          name: "O'Brien oats",
          grams: 100,
          unit_label: 'g',
          kcal: 200,
          carbs: 20,
          protein: 20,
          fat: 5,
          sat_fat: 1,
          salt: 0.5,
          tags: ['tag-a'],
        }],
        tags: ['tag-a'],
        updated_at: fakeNowMs,
        deleted_at: null,
      }],
    };

    const runImport = (extraArgs = []) => execFileSync(
      process.execPath,
      [
        path.join(APP_ROOT, 'scripts', 'import-profile.mjs'),
        '--email', 'Seeded@Example.com',
        '--stdin',
        ...extraArgs,
      ],
      { input: JSON.stringify(seedProfile), encoding: 'utf8' },
    );

    const r1 = JSON.parse(runImport(['--db', dbFile]));
    assert.equal(r1.ok, true);
    assert.equal(r1.email, 'seeded@example.com');
    assert.equal(r1.profiles, 1);
    assert.equal(r1.foods, 1);
    assert.equal(r1.templates, 1);

    const r2 = JSON.parse(runImport(['--db', dbFile]));
    assert.equal(r2.profiles, 1);
    assert.equal(r2.foods, 1);

    const sqlOut = runImport(['--sql']);
    assert.match(sqlOut, /INSERT INTO profiles/);
    assert.match(sqlOut, /INSERT INTO foods/);
    assert.match(sqlOut, /O''Brien oats/);
    assert.match(sqlOut, /WHERE excluded\.updated_at >= foods\.updated_at;/);

    const tokSeeded = tokenFor('seeded@example.com');
    const seededSync = await (await fetch(`${baseUrl}/api/sync?since=0`, {
      headers: { 'Cf-Access-Jwt-Assertion': tokSeeded },
    })).json();
    assert.equal(seededSync.profiles.length, 1);
    assert.equal(seededSync.foods.length, 1);
    assert.equal(seededSync.templates.length, 1);

    const tokOther = tokenFor('stranger@example.com');
    const otherSync = await (await fetch(`${baseUrl}/api/sync?since=0`, {
      headers: { 'Cf-Access-Jwt-Assertion': tokOther },
    })).json();
    assert.equal(otherSync.profiles.length, 0);
    assert.equal(otherSync.foods.length, 0);
    assert.equal(otherSync.templates.length, 0);
  });
});

describe('Agent API, API key management, Service Token auth matrix, and cal-cli.mjs', () => {
  let tmpDir;
  let key1;
  let app;
  let baseUrl;
  let fakeNowMs;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cal-agent-test-'));
    key1 = generateRsaKey('agent-kid-1');
    fakeNowMs = Date.UTC(2026, 4, 10, 12, 0, 0);

    app = createApp({
      dbPath: path.join(tmpDir, 'cal.sqlite'),
      cfTeamDomain: TEAM_DOMAIN,
      cfAud: AUD,
      dataDir: path.join(APP_ROOT, 'data'),
      now: () => fakeNowMs,
      log: () => {},
      jwksFetch: async () => ({
        ok: true,
        status: 200,
        async json() {
          return { keys: [key1.jwk] };
        },
      }),
      offFetch: async () => ({
        ok: false,
        status: 404,
        headers: new Headers(),
        async json() { return { status: 0 }; },
      }),
    });
    const addr = await app.listen(0, '127.0.0.1');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function signUserJwt(email) {
    const nowSec = Math.floor(fakeNowMs / 1000);
    return signJwt({ iss: ISSUER, aud: [AUD], exp: nowSec + 3600, email, sub: `u-${email}` }, key1.privateKey, { kid: key1.kid });
  }

  function signServiceTokenJwt(commonName = 'cal-agent') {
    const nowSec = Math.floor(fakeNowMs / 1000);
    return signJwt({ iss: ISSUER, aud: [AUD], exp: nowSec + 3600, common_name: commonName, sub: 'svc-1' }, key1.privateKey, { kid: key1.kid });
  }

  it('enforces auth separation, CRUDs keys, logs/edits/deletes all 3 cases, rate-limits failures, and runs cal-cli.mjs', async () => {
    const userA = signUserJwt('alice@example.com');
    const userB = signUserJwt('bob@example.com');
    const svcTok = signServiceTokenJwt();

    assert.equal((await fetch(`${baseUrl}/api/keys`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/keys`, { headers: { 'Cf-Access-Jwt-Assertion': svcTok } })).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/me`, { headers: { 'Cf-Access-Jwt-Assertion': svcTok } })).status, 401);

    const createA = await fetch(`${baseUrl}/api/keys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': userA },
      body: JSON.stringify({ label: 'Alice Agent' }),
    });
    assert.equal(createA.status, 201);
    const { key: keyA, token: tokA } = await createA.json();
    assert.match(tokA, /^cal_/);

    const listA = await (await fetch(`${baseUrl}/api/keys`, { headers: { 'Cf-Access-Jwt-Assertion': userA } })).json();
    assert.equal(listA.keys.length, 1);
    assert.equal(listA.keys[0].key_hash, undefined);

    assert.equal(
      (await fetch(`${baseUrl}/api/keys`, {
        headers: { 'Cf-Access-Jwt-Assertion': svcTok, Authorization: `Bearer ${tokA}` },
      })).status,
      401,
    );

    const { token: tokB } = await (
      await fetch(`${baseUrl}/api/keys`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': userB },
        body: JSON.stringify({ label: 'Bob Agent' }),
      })
    ).json();

    await fetch(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Cf-Access-Jwt-Assertion': userA },
      body: JSON.stringify({
        profiles: [
          { id: 'prof:rest', name: 'Riposo', kcal: 2100, protein: 140, carbs: 210, fat: 75, sort_order: 0, updated_at: fakeNowMs, deleted_at: null },
          { id: 'prof:gym', name: 'Palestra', kcal: 2500, protein: 150, carbs: 280, fat: 80, sort_order: 1, updated_at: fakeNowMs, deleted_at: null },
        ],
        templates: [{
          id: 'tpl:breakfast',
          name: 'Colazione standard',
          default_slot: 'colazione',
          items: [{ food_id: null, name: 'Avena', grams: 50, unit_label: null, kcal: 186, carbs: 29.4, protein: 6.6, fat: 3.5, sat_fat: 0.6, salt: 0.01, tags: [] }],
          tags: [],
          updated_at: fakeNowMs,
          deleted_at: null,
        }],
      }),
    });

    assert.equal((await fetch(`${baseUrl}/api/agent/context`, { headers: { Authorization: `Bearer ${tokA}` } })).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/agent/context`, { headers: { 'Cf-Access-Jwt-Assertion': svcTok } })).status, 401);

    const agentHeadersA = { 'Cf-Access-Jwt-Assertion': svcTok, Authorization: `Bearer ${tokA}`, 'Content-Type': 'application/json' };
    const agentHeadersB = { 'Cf-Access-Jwt-Assertion': svcTok, Authorization: `Bearer ${tokB}`, 'Content-Type': 'application/json' };

    const ctxA = await (await fetch(`${baseUrl}/api/agent/context?day=2026-05-10`, { headers: agentHeadersA })).json();
    assert.equal(ctxA.email, 'alice@example.com');
    assert.equal(ctxA.profiles.length, 2);

    const searchRes = await (await fetch(`${baseUrl}/api/agent/search?q=pasta`, { headers: agentHeadersA })).json();
    assert.ok(searchRes.base.some((f) => f.id === 'base:pasta-di-semola-cruda'));

    const logRes = await fetch(`${baseUrl}/api/agent/log`, {
      method: 'POST',
      headers: agentHeadersA,
      body: JSON.stringify({
        day: '2026-05-10',
        slot: 'pranzo',
        items: [
          { food_id: 'base:pasta-di-semola-cruda', grams: 250 },
          { template_id: 'tpl:breakfast', scale: 1, slot: 'colazione' },
          { name: 'Carbonara', unit_label: '1 portion', kcal: 780, protein: 32, carbs: 74, fat: 38 },
        ],
      }),
    });
    assert.equal(logRes.status, 201);
    const logBody = await logRes.json();
    assert.equal(logBody.entries.length, 3);
    assert.equal(logBody.warnings.length, 1);

    const ctxB = await (await fetch(`${baseUrl}/api/agent/context?day=2026-05-10`, { headers: agentHeadersB })).json();
    assert.equal(ctxB.entries.length, 0);
    const pastaEntry = logBody.entries[0];
    assert.equal(
      (await fetch(`${baseUrl}/api/agent/entries/${encodeURIComponent(pastaEntry.id)}`, {
        method: 'PATCH',
        headers: agentHeadersB,
        body: JSON.stringify({ grams: 100 }),
      })).status,
      404,
    );

    const patchRes = await (await fetch(`${baseUrl}/api/agent/entries/${encodeURIComponent(pastaEntry.id)}`, {
      method: 'PATCH',
      headers: agentHeadersA,
      body: JSON.stringify({ grams: 100 }),
    })).json();
    assert.equal(patchRes.entry.grams, 100);
    assert.equal(patchRes.entry.kcal, 353);

    const profRes = await (await fetch(`${baseUrl}/api/agent/day/2026-05-10/profile`, {
      method: 'PUT',
      headers: agentHeadersA,
      body: JSON.stringify({ profile_id: 'prof:gym' }),
    })).json();
    assert.equal(profRes.profile_id, 'prof:gym');
    assert.equal(profRes.summary.targets.kcal, 2500);

    const carbEntry = logBody.entries[2];
    assert.equal((await fetch(`${baseUrl}/api/agent/entries/${encodeURIComponent(carbEntry.id)}`, { method: 'DELETE', headers: agentHeadersA })).status, 200);

    const badIp = '198.51.100.77';
    for (let i = 0; i < 10; i += 1) {
      assert.equal(
        (await fetch(`${baseUrl}/api/agent/context`, {
          headers: { 'Cf-Access-Jwt-Assertion': svcTok, Authorization: 'Bearer cal_wrong', 'CF-Connecting-IP': badIp },
        })).status,
        401,
      );
    }
    assert.equal(
      (await fetch(`${baseUrl}/api/agent/context`, {
        headers: { 'Cf-Access-Jwt-Assertion': svcTok, Authorization: `Bearer ${tokA}`, 'CF-Connecting-IP': badIp },
      })).status,
      429,
    );

    assert.equal((await fetch(`${baseUrl}/api/keys/${encodeURIComponent(keyA.id)}`, { method: 'DELETE', headers: { 'Cf-Access-Jwt-Assertion': userA } })).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/agent/context`, { headers: agentHeadersA })).status, 401);

    const devApp = createApp({
      env: { NODE_ENV: 'production', ALLOW_DEV_AUTH: '1', DEV_USER_EMAIL: 'cli@example.com' },
      dbPath: path.join(tmpDir, 'cli.sqlite'),
      dataDir: path.join(APP_ROOT, 'data'),
      log: () => {},
    });
    const devAddr = await devApp.listen(0, '127.0.0.1');
    const devUrl = `http://127.0.0.1:${devAddr.port}`;
    try {
      const mintedCli = JSON.parse(
        execFileSync(
          process.execPath,
          [path.join(APP_ROOT, 'scripts', 'mint-key.mjs'), '--email', 'cli@example.com', '--label', 'cli-test', '--db', path.join(tmpDir, 'cli.sqlite')],
          { encoding: 'utf8' },
        ),
      );
      const cliEnv = { ...process.env, CAL_URL: devUrl, CAL_API_KEY: mintedCli.token, CF_ACCESS_CLIENT_ID: '', CF_ACCESS_CLIENT_SECRET: '' };
      const { stdout: cliOutRaw } = await execFileAsync(
        process.execPath,
        [path.join(APP_ROOT, 'scripts', 'cal-cli.mjs'), 'log', '--json', JSON.stringify({ slot: 'pranzo', items: [{ name: 'Test CLI', kcal: 400, protein: 25, carbs: 40, fat: 15 }] })],
        { env: cliEnv, encoding: 'utf8' },
      );
      const cliOut = JSON.parse(cliOutRaw);
      assert.equal(cliOut.summary.totals.kcal, 400);
      const { stdout: cliCtxRaw } = await execFileAsync(
        process.execPath,
        [path.join(APP_ROOT, 'scripts', 'cal-cli.mjs'), 'context'],
        { env: cliEnv, encoding: 'utf8' },
      );
      assert.equal(JSON.parse(cliCtxRaw).entries.length, 1);
      await execFileAsync(
        process.execPath,
        [path.join(APP_ROOT, 'scripts', 'cal-cli.mjs'), 'rm', cliOut.entries[0].id],
        { env: cliEnv, encoding: 'utf8' },
      );
    } finally {
      await devApp.close();
    }
  });
});
