#!/usr/bin/env node
// Automated i18n parity validator for Cal PWA.
// Asserts:
//   1. SUPPORTED_LOCALES match across src/core/schema.js, web/i18n/index.js, web/i18n/*.js, and data/base-foods-*.json.
//   2. 100% key parity, zero empty strings, and 100% {placeholder} parity across web/i18n/*.js.
//   3. 100% base:* ID, order, macro, category, state, per_unit, and servings[].grams parity
//      across all data/base-foods-*.json catalogs (< 120 KB each).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { SUPPORTED_LOCALES as CORE_LOCALES } from '../src/core/schema.js';
import { DICTIONARIES, SUPPORTED_LOCALES as WEB_LOCALES } from '../web/i18n/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const I18N_DIR = path.join(ROOT, 'web', 'i18n');
const DATA_DIR = path.join(ROOT, 'data');
const MAX_CATALOG_BYTES = 120_000;
const MACRO_FIELDS = ['kcal', 'carbs', 'protein', 'fat', 'sat_fat', 'salt'];

const errors = [];
const fail = (msg) => errors.push(msg);

function extractPlaceholders(str) {
  const hits = new Set();
  for (const m of String(str).matchAll(/\{([a-zA-Z0-9_]+)\}/g)) {
    hits.add(m[1]);
  }
  return [...hits].sort();
}

// 1. Check SUPPORTED_LOCALES consistency
const coreSorted = [...CORE_LOCALES].sort().join(',');
const webSorted = [...WEB_LOCALES].sort().join(',');
if (coreSorted !== webSorted) {
  fail(`SUPPORTED_LOCALES mismatch: src/core/schema.js=[${coreSorted}] vs web/i18n/index.js=[${webSorted}]`);
}

const dictFiles = fs
  .readdirSync(I18N_DIR)
  .filter((f) => f.endsWith('.js') && f !== 'index.js')
  .sort();
const dictLocales = dictFiles.map((f) => f.slice(0, -3)).sort();
if (dictLocales.join(',') !== webSorted) {
  fail(`web/i18n/*.js files [${dictLocales.join(',')}] do not match SUPPORTED_LOCALES [${webSorted}]`);
}

const catalogFiles = fs
  .readdirSync(DATA_DIR)
  .filter((f) => /^base-foods-[a-z]{2}\.json$/.test(f))
  .sort();
const catalogLocales = catalogFiles.map((f) => f.slice('base-foods-'.length, -'.json'.length)).sort();
if (catalogLocales.join(',') !== webSorted) {
  fail(`data/base-foods-*.json files [${catalogLocales.join(',')}] do not match SUPPORTED_LOCALES [${webSorted}]`);
}

// 2. Check dictionary key parity, non-empty strings, and {placeholder} parity
const dicts = {};
for (const file of dictFiles) {
  const loc = file.slice(0, -3);
  const mod = await import(pathToFileURL(path.join(I18N_DIR, file)).href);
  const dict = mod[loc] || mod.default;
  if (!dict || typeof dict !== 'object' || Array.isArray(dict)) {
    fail(`web/i18n/${file} must export an object named "${loc}" (or default)`);
    continue;
  }
  dicts[loc] = dict;
  if (!DICTIONARIES[loc]) {
    fail(`Locale "${loc}" missing from DICTIONARIES in web/i18n/index.js`);
  }
}

const refDict = dicts.en;
if (!refDict) {
  fail('Reference dictionary web/i18n/en.js missing');
} else {
  const refKeys = Object.keys(refDict).sort();
  for (const [loc, dict] of Object.entries(dicts)) {
    const keys = Object.keys(dict).sort();
    for (const k of refKeys) {
      if (!Object.hasOwn(dict, k)) fail(`[i18n:${loc}] missing key "${k}"`);
    }
    for (const k of keys) {
      if (!Object.hasOwn(refDict, k)) fail(`[i18n:${loc}] extra key "${k}" not in en.js`);
      const val = dict[k];
      if (typeof val !== 'string' || val.trim().length === 0) {
        fail(`[i18n:${loc}] empty or non-string value for key "${k}"`);
        continue;
      }
      if (Object.hasOwn(refDict, k) && typeof refDict[k] === 'string') {
        const expectedPh = extractPlaceholders(refDict[k]).join(',');
        const actualPh = extractPlaceholders(val).join(',');
        if (expectedPh !== actualPh) {
          fail(`[i18n:${loc}] placeholder mismatch for "${k}": expected {${expectedPh}}, got {${actualPh}}`);
        }
      }
    }
  }
}

// 3. Check food catalog parity across all locales
const catalogs = {};
for (const file of catalogFiles) {
  const loc = file.slice('base-foods-'.length, -'.json'.length);
  const full = path.join(DATA_DIR, file);
  const buf = fs.readFileSync(full);
  if (buf.length >= MAX_CATALOG_BYTES) {
    fail(`[foods:${loc}] size ${buf.length} bytes >= ${MAX_CATALOG_BYTES}`);
  }
  try {
    const parsed = JSON.parse(buf.toString('utf8'));
    if (!Array.isArray(parsed?.foods)) {
      fail(`[foods:${loc}] foods must be an array`);
    } else {
      catalogs[loc] = { foods: parsed.foods, bytes: buf.length };
    }
  } catch (err) {
    fail(`[foods:${loc}] invalid JSON: ${err.message}`);
  }
}

const refFoods = catalogs.en?.foods;
if (!refFoods) {
  fail('Reference catalog data/base-foods-en.json missing');
} else {
  for (const [loc, { foods }] of Object.entries(catalogs)) {
    if (loc === 'en') continue;
    if (foods.length !== refFoods.length) {
      fail(`[foods:${loc}] length ${foods.length} != en length ${refFoods.length}`);
      continue;
    }
    for (let i = 0; i < refFoods.length; i += 1) {
      const a = refFoods[i];
      const b = foods[i];
      const tag = `[foods:${loc} #${i} ${a.id}]`;
      if (a.id !== b.id) {
        fail(`${tag} ID/order mismatch: got ${b.id}`);
        continue;
      }
      for (const field of ['category', 'state', 'per_unit', ...MACRO_FIELDS]) {
        if (a[field] !== b[field]) {
          fail(`${tag} ${field} mismatch: en=${a[field]} vs ${loc}=${b[field]}`);
        }
      }
      const sa = Array.isArray(a.servings) ? a.servings : [];
      const sb = Array.isArray(b.servings) ? b.servings : [];
      if (sa.length !== sb.length) {
        fail(`${tag} servings.length mismatch: en=${sa.length} vs ${loc}=${sb.length}`);
      } else {
        for (let j = 0; j < sa.length; j += 1) {
          if (sa[j].grams !== sb[j].grams) {
            fail(`${tag} servings[${j}].grams mismatch: en=${sa[j].grams} vs ${loc}=${sb[j].grams}`);
          }
        }
      }
    }
  }
}

if (errors.length > 0) {
  console.error(`FAIL: validate-i18n found ${errors.length} issue(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

const keyCount = refDict ? Object.keys(refDict).length : 0;
const foodCount = refFoods ? refFoods.length : 0;
const sizes = Object.entries(catalogs)
  .map(([loc, info]) => `${loc}=${info.bytes}B`)
  .join(', ');
console.log(
  `OK: validate-i18n locales=[${webSorted}] | ${keyCount} UI keys matched | ${foodCount} foods matched (${sizes})`,
);
