#!/usr/bin/env node
// Validates one base-foods JSON file (when argv[2] is passed) or all data/base-foods-*.json catalogs.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../data');

const MAX_BYTES = 120_000;
const MIN_FOODS = 180;
const MAX_FOODS = 250;

const ALLOWED_CATEGORIES = new Set([
  'cereali',
  'carne',
  'pesce',
  'latticini',
  'uova',
  'legumi',
  'verdure',
  'frutta',
  'frutta_secca',
  'grassi',
  'bevande',
  'altro',
]);

const ALLOWED_STATES = new Set(['raw', 'dry', 'cooked', 'ready']);
const ALLOWED_PER_UNIT = new Set(['100g', '100ml']);
const ID_RE = /^base:[a-z0-9]+(?:-[a-z0-9]+)*$/;

const ZERO_CAL_DRINK_ALLOWLIST = new Set([
  'base:acqua-naturale',
  'base:caffe-espresso',
  'base:caffe-americano',
  'base:te-verde',
  'base:te-nero',
  'base:tisana',
]);

// Structural neutrality guard against branded or test-placeholder entries in the generic catalog.
const FORBIDDEN_SUBSTRINGS = [
  'acme-brand',
  'sample-brand',
  'test-brand',
  'nutella',
  'ferrero',
  'coca-cola',
  'coca cola',
  'pepsi',
  'philadelphia',
];

function isFiniteNonNeg(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function validateFile(targetPath) {
  const errors = [];
  const label = path.basename(targetPath);
  const fail = (msg) => errors.push(`[${label}] ${msg}`);

  if (!fs.existsSync(targetPath)) {
    return [`[${label}] File not found: ${targetPath}`];
  }

  const rawBuf = fs.readFileSync(targetPath);
  const rawBytes = rawBuf.length;
  if (rawBytes >= MAX_BYTES) {
    fail(`File size ${rawBytes} bytes exceeds strict limit < ${MAX_BYTES} bytes`);
  }

  let doc;
  try {
    doc = JSON.parse(rawBuf.toString('utf8'));
  } catch (err) {
    return [`[${label}] Invalid JSON: ${err.message}`];
  }

  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    fail('Top-level JSON must be an object');
    return errors;
  }

  if (doc.version !== 1) fail(`version must be 1, got ${JSON.stringify(doc.version)}`);
  if (typeof doc.source_attribution !== 'string' || doc.source_attribution.trim().length === 0) {
    fail('source_attribution must be a non-empty string');
  }
  if (!Array.isArray(doc.foods)) {
    fail('foods must be an array');
    return errors;
  }

  const foods = doc.foods;
  if (foods.length < MIN_FOODS || foods.length > MAX_FOODS) {
    fail(`foods.length must be in [${MIN_FOODS}, ${MAX_FOODS}], got ${foods.length}`);
  }

  const seenIds = new Set();
  const seenNames = new Set();
  const catCounts = new Map();

  foods.forEach((f, idx) => {
    const tag = `[${idx}${f && f.id ? ` ${f.id}` : ''}]`;
    if (!f || typeof f !== 'object' || Array.isArray(f)) {
      fail(`${tag} must be an object`);
      return;
    }

    if (typeof f.id !== 'string' || !ID_RE.test(f.id)) {
      fail(`${tag} invalid id: ${JSON.stringify(f.id)}`);
    } else if (seenIds.has(f.id)) {
      fail(`${tag} duplicate id: ${f.id}`);
    } else {
      seenIds.add(f.id);
    }

    if (typeof f.name !== 'string' || f.name.trim().length === 0) {
      fail(`${tag} name must be a non-empty string`);
    } else {
      const normName = f.name.trim().toLowerCase();
      if (seenNames.has(normName)) {
        fail(`${tag} duplicate name: ${JSON.stringify(f.name)}`);
      }
      seenNames.add(normName);
    }

    if (f.brand !== null) fail(`${tag} brand must be null`);
    if (f.barcode !== null) fail(`${tag} barcode must be null`);
    if (f.source !== 'base') fail(`${tag} source must be "base"`);

    if (!Array.isArray(f.aliases)) {
      fail(`${tag} aliases must be an array`);
    } else {
      for (const a of f.aliases) {
        if (typeof a !== 'string' || a.trim().length === 0) {
          fail(`${tag} invalid alias: ${JSON.stringify(a)}`);
        }
      }
    }

    if (!ALLOWED_CATEGORIES.has(f.category)) {
      fail(`${tag} invalid category: ${JSON.stringify(f.category)}`);
    } else {
      catCounts.set(f.category, (catCounts.get(f.category) || 0) + 1);
    }

    if (!ALLOWED_STATES.has(f.state)) {
      fail(`${tag} invalid state: ${JSON.stringify(f.state)}`);
    }

    if (!ALLOWED_PER_UNIT.has(f.per_unit)) {
      fail(`${tag} invalid per_unit: ${JSON.stringify(f.per_unit)}`);
    }

    for (const field of ['kcal', 'carbs', 'protein', 'fat', 'sat_fat', 'salt']) {
      if (!isFiniteNonNeg(f[field])) {
        fail(`${tag} ${field} must be a finite number >= 0, got ${JSON.stringify(f[field])}`);
      }
    }

    if (
      isFiniteNonNeg(f.kcal) &&
      isFiniteNonNeg(f.carbs) &&
      isFiniteNonNeg(f.protein) &&
      isFiniteNonNeg(f.fat) &&
      isFiniteNonNeg(f.sat_fat) &&
      isFiniteNonNeg(f.salt)
    ) {
      if (f.kcal > 950) fail(`${tag} kcal ${f.kcal} > 950`);
      for (const field of ['carbs', 'protein', 'fat', 'sat_fat', 'salt']) {
        if (f[field] > 100) fail(`${tag} ${field} ${f[field]} > 100`);
      }

      const macroSum = f.carbs + f.protein + f.fat;
      if (macroSum > 105) {
        fail(`${tag} C+P+F (${macroSum.toFixed(2)}) > 105`);
      }
      if (f.sat_fat > f.fat + 0.5) {
        fail(`${tag} sat_fat (${f.sat_fat}) > fat + 0.5 (${(f.fat + 0.5).toFixed(2)})`);
      }

      const isZeroCalDrink =
        ZERO_CAL_DRINK_ALLOWLIST.has(f.id) && f.category === 'bevande' && f.kcal <= 5;
      if (!isZeroCalDrink) {
        const atwater = 4 * f.carbs + 4 * f.protein + 9 * f.fat;
        const relDiff = Math.abs(f.kcal - atwater) / Math.max(f.kcal, 50);
        if (relDiff > 0.35) {
          fail(
            `${tag} Atwater mismatch: kcal=${f.kcal}, 4C+4P+9F=${atwater.toFixed(1)}, relDiff=${relDiff.toFixed(3)} > 0.35`,
          );
        }
      }
    }

    if (!Array.isArray(f.servings)) {
      fail(`${tag} servings must be an array`);
    } else {
      for (const s of f.servings) {
        if (!s || typeof s !== 'object' || Array.isArray(s)) {
          fail(`${tag} serving must be an object`);
          continue;
        }
        if (typeof s.label !== 'string' || s.label.trim().length === 0) {
          fail(`${tag} serving label must be a non-empty string`);
        }
        if (typeof s.grams !== 'number' || !Number.isFinite(s.grams) || s.grams <= 0 || s.grams > 2000) {
          fail(`${tag} serving grams must be in (0, 2000], got ${JSON.stringify(s.grams)}`);
        }
      }
    }

    if (!Array.isArray(f.tags) || f.tags.length !== 0) {
      fail(`${tag} tags must be []`);
    }
    if (f.updated_at !== 0) fail(`${tag} updated_at must be 0`);
    if (f.deleted_at !== null) fail(`${tag} deleted_at must be null`);

    const textFields = [
      f.id,
      f.name,
      ...(Array.isArray(f.aliases) ? f.aliases : []),
      ...(Array.isArray(f.servings) ? f.servings.map((s) => s?.label) : []),
    ].filter((s) => typeof s === 'string');

    for (const text of textFields) {
      const lower = text.toLowerCase();
      for (const forbidden of FORBIDDEN_SUBSTRINGS) {
        if (lower.includes(forbidden)) {
          fail(`${tag} forbidden substring ${JSON.stringify(forbidden)} found in ${JSON.stringify(text)}`);
        }
      }
    }
  });

  if (errors.length === 0) {
    const breakdown = [...catCounts.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([k, v]) => `${k}=${v}`)
      .join(', ');
    console.log(`OK (${label}): ${foods.length} foods, ${rawBytes} bytes (< ${MAX_BYTES}) | ${breakdown}`);
  }
  return errors;
}

const targets = process.argv[2]
  ? [path.resolve(process.argv[2])]
  : fs
      .readdirSync(DATA_DIR)
      .filter((f) => /^base-foods-[a-z]{2}\.json$/.test(f))
      .sort()
      .map((f) => path.join(DATA_DIR, f));

if (targets.length === 0) {
  console.error(`FAIL: No base-foods-*.json files found in ${DATA_DIR}`);
  process.exit(1);
}

const allErrors = [];
for (const target of targets) {
  allErrors.push(...validateFile(target));
}

if (allErrors.length > 0) {
  console.error(`FAIL: ${allErrors.length} validation error(s):`);
  for (const e of allErrors) console.error(`  - ${e}`);
  process.exit(1);
}
