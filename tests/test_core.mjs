import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_PREFS,
  DEFAULT_PROFILE,
  FOOD_STATES,
  MEAL_SLOTS,
  checkMacroSanity,
  computeMacrosForGrams,
  defaultSlotForHour,
  formatUnitLabel,
  numFromRaw,
  round0,
  round1,
  validateEntry,
  validateFood,
  validateProfileExport,
  validateTemplate,
} from '../src/core/schema.js';
import {
  DENSITIES_G_PER_ML,
  PIECE_WEIGHTS_G,
  VOL_TO_ML,
  parseOmniboxInput,
  resolveGrams,
} from '../src/core/parser.js';
import {
  checkCookedGuardrail,
  normalizeText,
  searchFoods,
} from '../src/core/search.js';
import {
  getYesterdaySlotItems,
  mergeProfileImport,
  scaleTemplateItems,
  summarizeDay,
} from '../src/core/summary.js';

const CORE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/core');

describe('core purity invariant', () => {
  it('contains zero node:* imports or DOM globals', () => {
    for (const file of fs.readdirSync(CORE_DIR).filter((f) => f.endsWith('.js'))) {
      const src = fs.readFileSync(path.join(CORE_DIR, file), 'utf8');
      assert.doesNotMatch(src, /from\s+['"]node:/, `${file} must not import node:*`);
      assert.doesNotMatch(src, /\b(window|document|localStorage|indexedDB|process)\./, `${file} must not reference DOM/Node globals`);
    }
  });
});

describe('schema', () => {
  it('exports expected constants and rounding helpers', () => {
    assert.deepEqual(MEAL_SLOTS, ['colazione', 'pranzo', 'cena', 'spuntini']);
    assert.deepEqual(FOOD_STATES, ['raw', 'dry', 'cooked', 'ready']);
    assert.equal(DEFAULT_PROFILE.kcal, 2000);
    assert.equal(DEFAULT_PREFS.neutralColors, true);
    assert.equal(round0(123.6), 124);
    assert.equal(round0(-0), 0);
    assert.equal(round1(12.34), 12.3);
    assert.equal(round1(12.36), 12.4);
  });

  it('dedupes unit labels cleanly via formatUnitLabel', () => {
    assert.equal(formatUnitLabel(50, '50 g'), '50g');
    assert.equal(formatUnitLabel(50, '50G'), '50g');
    assert.equal(formatUnitLabel(50, 'g'), '50g');
    assert.equal(formatUnitLabel(250, '250 ml'), '250ml');
    assert.equal(formatUnitLabel(250, 'ml'), '250ml');
    assert.equal(formatUnitLabel(60, '2 misurini'), '60g · 2 misurini');
    assert.equal(formatUnitLabel(120, null), '120g');
    assert.equal(formatUnitLabel(null, '1 vasetto'), '1 vasetto');
    assert.equal(formatUnitLabel(null, ''), '');
  });

  it('parses raw numbers defensively via numFromRaw', () => {
    assert.equal(numFromRaw(12.5), 12.5);
    assert.equal(numFromRaw('1,5'), 1.5);
    assert.equal(numFromRaw(' 42,75 '), 42.75);
    assert.equal(numFromRaw('1.234,5'), 1234.5);
    assert.equal(numFromRaw('1,234.5'), 1234.5);
    assert.equal(numFromRaw('None'), null);
    assert.equal(numFromRaw(''), null);
    assert.equal(numFromRaw(null), null);
    assert.equal(numFromRaw(undefined), null);
    assert.equal(numFromRaw(NaN), null);
    assert.equal(numFromRaw(Infinity), null);
    assert.equal(numFromRaw('N/A'), null);
    assert.equal(numFromRaw('abc'), null);
    assert.equal(numFromRaw(false), null);
  });

  it('maps clock hours to default meal slots', () => {
    assert.equal(defaultSlotForHour(7), 'colazione');
    assert.equal(defaultSlotForHour(10.25), 'colazione');
    assert.equal(defaultSlotForHour(10.5), 'pranzo');
    assert.equal(defaultSlotForHour(13), 'pranzo');
    assert.equal(defaultSlotForHour(15), 'spuntini');
    assert.equal(defaultSlotForHour(18), 'spuntini');
    assert.equal(defaultSlotForHour(18.5), 'cena');
    assert.equal(defaultSlotForHour(22), 'cena');
  });

  it('computes scaled macros preserving nulls on sat_fat and salt', () => {
    const food = { kcal: 350, carbs: 70, protein: 12, fat: 1.5, sat_fat: null, salt: 0.2 };
    const res = computeMacrosForGrams(food, 80);
    assert.deepEqual(res, {
      kcal: 280,
      carbs: 56,
      protein: 9.6,
      fat: 1.2,
      sat_fat: null,
      salt: 0.2,
    });
  });

  it('flags macro sanity issues', () => {
    assert.equal(checkMacroSanity({ kcal: 356, carbs: 72, protein: 13, fat: 1.5, sat_fat: 0.3, salt: 0.01 }).ok, true);
    const badSum = checkMacroSanity({ kcal: 500, carbs: 60, protein: 30, fat: 20 });
    assert.equal(badSum.ok, false);
    assert.ok(badSum.warnings.includes('macro_sum_exceeds_105'));

    const badSat = checkMacroSanity({ kcal: 200, carbs: 10, protein: 10, fat: 5, sat_fat: 8 });
    assert.equal(badSat.ok, false);
    assert.ok(badSat.warnings.includes('sat_fat_exceeds_fat'));

    const badAtwater = checkMacroSanity({ kcal: 500, carbs: 10, protein: 10, fat: 2 });
    assert.equal(badAtwater.ok, false);
    assert.ok(badAtwater.warnings.includes('atwater_mismatch'));
  });

  it('validates Food, Entry, Template, and ProfileExport', () => {
    const f = validateFood({
      id: 'c1',
      name: 'Yogurt greco',
      source: 'custom',
      state: 'ready',
      per_unit: '100g',
      kcal: '57',
      carbs: '3,6',
      protein: '10',
      fat: '0',
      sat_fat: '0',
      salt: '0,1',
      servings: [{ label: '1 vasetto', grams: 170 }],
      updated_at: 1000,
    });
    assert.equal(f.ok, true);
    assert.equal(f.food.carbs, 3.6);
    assert.equal(f.food.deleted_at, null);

    assert.equal(validateFood({ id: '', name: 'Bad', kcal: -1 }).ok, false);

    const e = validateEntry({
      id: 'e1',
      day: '2026-05-01',
      slot: 'pranzo',
      name: 'Pasta',
      grams: 100,
      kcal: 356,
      carbs: 72,
      protein: 13,
      fat: 1.5,
      updated_at: 2000,
    });
    assert.equal(e.ok, true);
    assert.equal(validateEntry({ id: 'e2', day: '01-05-2026', slot: 'pranzo', name: 'X', kcal: 1, carbs: 0, protein: 0, fat: 0 }).ok, false);

    const t = validateTemplate({
      id: 't1',
      name: 'Colazione tipo',
      default_slot: 'colazione',
      items: [{ food_id: 'c1', name: 'Yogurt greco', grams: 170, kcal: 97, carbs: 6.1, protein: 17, fat: 0 }],
      tags: ['proteico'],
      updated_at: 3000,
    });
    assert.equal(t.ok, true);

    const px = validateProfileExport({
      version: 1,
      exported_at: 5000,
      profiles: [{ id: 'allenamento', name: 'Allenamento', kcal: 2400, protein: 140, carbs: 300, fat: 70, updated_at: 5000 }],
      foods: [f.food],
      templates: [t.template],
      tags: [{ id: 'extra', label: 'Extra', icon: '!', dailyMax: 1 }],
    });
    assert.equal(px.ok, true);
    assert.equal(validateProfileExport({ version: 2 }).ok, false);
  });
});

describe('parser', () => {
  it('exposes harvested EN+IT volume, density, and piece weight tables', () => {
    assert.equal(VOL_TO_ML.tbsp, 15);
    assert.equal(VOL_TO_ML.tsp, 5);
    assert.equal(VOL_TO_ML.cup, 240);
    assert.equal(DENSITIES_G_PER_ML['olio evo'], 0.91);
    assert.equal(DENSITIES_G_PER_ML.miele, 1.42);
    assert.equal(DENSITIES_G_PER_ML.farina, 0.53);
    assert.equal(PIECE_WEIGHTS_G.uovo, 50);
    assert.equal(PIECE_WEIGHTS_G.uova, 50);
    assert.equal(PIECE_WEIGHTS_G.mela, 180);
    assert.equal(PIECE_WEIGHTS_G.banana, 120);
    assert.equal(PIECE_WEIGHTS_G.fetta, 35);
    assert.equal(PIECE_WEIGHTS_G.egg, 50);
  });

  it('parses quick-add, barcode, and EN+IT search quantities', () => {
    assert.deepEqual(parseOmniboxInput('+450 35p 20c 10f cena'), {
      mode: 'quick_add',
      kcal: 450,
      protein: 35,
      carbs: 20,
      fat: 10,
      label: 'cena',
    });

    assert.deepEqual(parseOmniboxInput('+500 35p cena'), {
      mode: 'quick_add',
      kcal: 500,
      protein: 35,
      carbs: 0,
      fat: 0,
      label: 'cena',
    });

    assert.deepEqual(parseOmniboxInput('8076809513753'), {
      mode: 'barcode',
      ean: '8076809513753',
    });

    assert.deepEqual(parseOmniboxInput('120 pasta'), {
      mode: 'search',
      query: 'pasta',
      amount: 120,
      unit: null,
      rawInput: '120 pasta',
    });

    assert.deepEqual(parseOmniboxInput('pasta 80g'), {
      mode: 'search',
      query: 'pasta',
      amount: 80,
      unit: 'g',
      rawInput: 'pasta 80g',
    });

    assert.deepEqual(parseOmniboxInput('2 uova'), {
      mode: 'search',
      query: 'uova',
      amount: 2,
      unit: 'pz',
      rawInput: '2 uova',
    });

    assert.deepEqual(parseOmniboxInput('1,5 cucchiai olio'), {
      mode: 'search',
      query: 'olio',
      amount: 1.5,
      unit: 'tbsp',
      rawInput: '1,5 cucchiai olio',
    });

    assert.deepEqual(parseOmniboxInput('1,5 l acqua'), {
      mode: 'search',
      query: 'acqua',
      amount: 1500,
      unit: 'ml',
      rawInput: '1,5 l acqua',
    });

    const vaschetta = parseOmniboxInput('1 vaschetta tagliata');
    assert.equal(vaschetta.mode, 'search');
    assert.equal(vaschetta.amount, 1);
    assert.equal(vaschetta.unit, 'serving');
    assert.equal(vaschetta.query, 'tagliata');
    assert.equal(vaschetta.servingLabel, 'vaschetta');
  });

  it('resolves grams via servings, volume*density, and piece weights', () => {
    const evo = { name: "Olio extravergine d'oliva", aliases: ['olio evo'], per_unit: '100g', servings: [] };
    const tbspOil = resolveGrams(evo, 1, 'tbsp');
    assert.equal(tbspOil.grams, 13.7);

    const honey = { name: 'Miele millefiori', per_unit: '100g', servings: [] };
    assert.equal(resolveGrams(honey, 1, 'tsp').grams, 7.1);

    const egg = { name: 'Uovo intero', per_unit: '100g', servings: [{ label: '1 uovo', grams: 50 }] };
    assert.equal(resolveGrams(egg, 2, 'pz').grams, 100);

    const milk = { name: 'Latte parzialmente scremato', per_unit: '100ml', servings: [] };
    assert.equal(resolveGrams(milk, 250, 'ml').grams, 250);
    assert.equal(resolveGrams(milk, 250, 'ml').unit_label, 'ml');

    const tagliata = { name: 'Tagliata', per_unit: '100g', servings: [{ label: '1 vaschetta', grams: 220 }] };
    assert.equal(resolveGrams(tagliata, 1, 'serving', 'vaschetta').grams, 220);

    const pasta = { name: 'Pasta di semola', per_unit: '100g', servings: [] };
    assert.equal(resolveGrams(pasta, 120, null).grams, 120);
  });
});

describe('search', () => {
  it('normalizes accents and punctuation', () => {
    assert.equal(normalizeText('Caffè Macchiàto (Bio)'), 'caffe macchiato bio');
  });

  it('ranks accent-insensitive matches and personal frecency, excluding tombstones', () => {
    const personalFoods = [
      { id: 'p1', name: 'Caffè espresso', use_count: 1, deleted_at: null },
      { id: 'p2', name: 'Caffè lungo', use_count: 12, deleted_at: null },
      { id: 'p3', name: 'Caffè eliminato', use_count: 99, deleted_at: 12345 },
    ];
    const baseFoods = [
      { id: 'b1', name: 'Pasta di semola (cruda)', aliases: ['spaghetti', 'penne'], deleted_at: null },
      { id: 'b2', name: 'Petto di pollo (crudo)', aliases: ['pollo petto'], deleted_at: null },
    ];
    const res = searchFoods('caffe', { personalFoods, baseFoods });
    assert.deepEqual(res.personal.map((f) => f.id), ['p2', 'p1']);
    assert.equal(res.base.length, 0);

    const pastaRes = searchFoods('spaghetti', { baseFoods });
    assert.deepEqual(pastaRes.base.map((f) => f.id), ['b1']);

    const polloRes = searchFoods('pollo petto', { baseFoods });
    assert.deepEqual(polloRes.base.map((f) => f.id), ['b2']);

    const exactAliasRes = searchFoods('pasta', {
      baseFoods: [
        { id: 'cooked', name: 'Pasta di semola (cotta)', aliases: ['pasta cotta'], deleted_at: null },
        { id: 'dry', name: 'Pasta di semola (cruda)', aliases: ['pasta', 'spaghetti'], deleted_at: null },
      ],
    });
    assert.deepEqual(exactAliasRes.base.map((f) => f.id), ['dry', 'cooked']);
  });

  it('triggers cooked-weight guardrail only for dry pasta/rice >= 180 g', () => {
    const pastaDry = { name: 'Pasta di semola (cruda)', state: 'dry', aliases: ['spaghetti'] };
    const riceDry = { name: 'Riso basmati', state: 'dry', aliases: [] };
    const pastaCooked = { name: 'Pasta cotta', state: 'cooked', aliases: [] };

    assert.equal(checkCookedGuardrail(pastaDry, 120), null);
    assert.equal(checkCookedGuardrail(pastaCooked, 250), null);

    const gPasta = checkCookedGuardrail(pastaDry, 250);
    assert.ok(gPasta?.warn);
    assert.equal(gPasta.factor, 0.36);
    assert.equal(gPasta.suggestedGrams, 90);

    const gRice = checkCookedGuardrail(riceDry, 200);
    assert.ok(gRice?.warn);
    assert.equal(gRice.factor, 0.35);
    assert.equal(gRice.suggestedGrams, 70);
  });

  it('uses natural numeric Italian sort and balanced per-section search limits', () => {
    const templates = [
      { id: 't10', name: '10 · Piatto dieci', items: [{ name: 'riso' }], deleted_at: null },
      { id: 't2', name: '2 · Piatto due', items: [{ name: 'riso' }], deleted_at: null },
      { id: 't1', name: '1 · Piatto uno', items: [{ name: 'riso' }], deleted_at: null },
      { id: 't3', name: '3 · Piatto tre', items: [{ name: 'riso' }], deleted_at: null },
      { id: 't4', name: '4 · Piatto quattro', items: [{ name: 'riso' }], deleted_at: null },
      { id: 't5', name: '5 · Piatto cinque', items: [{ name: 'riso' }], deleted_at: null },
    ];
    const idle = searchFoods('', { templates, limit: 20 });
    assert.deepEqual(idle.templates.map((t) => t.id), ['t1', 't2', 't3', 't4', 't5', 't10']);

    const personalFoods = Array.from({ length: 12 }, (_, i) => ({
      id: `p${i}`,
      name: `Riso personale ${i + 1}`,
      use_count: 1,
      deleted_at: null,
    }));
    const baseFoods = Array.from({ length: 12 }, (_, i) => ({
      id: `b${i}`,
      name: `Riso base ${i + 1}`,
      deleted_at: null,
    }));
    const searched = searchFoods('riso', { templates, personalFoods, baseFoods });
    assert.equal(searched.templates.length, 5);
    assert.equal(searched.personal.length, 8);
    assert.equal(searched.base.length, 8);
  });
});

describe('summary', () => {
  it('summarizes day totals, slots, remaining targets, and tag caps', () => {
    const entries = [
      { id: '1', slot: 'colazione', kcal: 300, carbs: 40, protein: 20, fat: 6, sat_fat: 1.5, salt: 0.3, tags: ['dolce'], deleted_at: null },
      { id: '2', slot: 'pranzo', kcal: 600, carbs: 70, protein: 35, fat: 18, sat_fat: 4, salt: 1.2, tags: ['dolce'], deleted_at: null },
      { id: '3', slot: 'cena', kcal: 999, carbs: 99, protein: 99, fat: 99, tags: ['dolce'], deleted_at: 9999 },
    ];
    const profile = { id: 'p', name: 'Test', kcal: 2000, protein: 120, carbs: 220, fat: 70 };
    const tagDefs = [{ id: 'dolce', label: 'Dolci', icon: 'D', dailyMax: 1 }];
    const s = summarizeDay(entries, profile, tagDefs);

    assert.equal(s.totals.kcal, 900);
    assert.equal(s.totals.protein, 55);
    assert.equal(s.totals.sat_fat, 5.5);
    assert.equal(s.totals.salt, 1.5);
    assert.equal(s.remaining.kcal, 1100);
    assert.equal(s.bySlot.colazione.items.length, 1);
    assert.equal(s.bySlot.pranzo.kcal, 600);
    assert.equal(s.bySlot.cena.items.length, 0);
    assert.equal(s.tagCounts.dolce.count, 2);
    assert.equal(s.tagCounts.dolce.exceeded, true);
  });

  it('finds most recent prior slot entries within 7 days for Come ieri', () => {
    const allEntries = [
      { id: 'old', day: '2026-04-20', slot: 'colazione', name: 'Too old', deleted_at: null },
      { id: 'd1', day: '2026-04-28', slot: 'colazione', name: 'Older', deleted_at: null },
      { id: 'd2', day: '2026-04-30', slot: 'colazione', name: 'Latest', deleted_at: null },
      { id: 'd3', day: '2026-04-30', slot: 'colazione', name: 'Deleted', deleted_at: 100 },
      { id: 'today', day: '2026-05-01', slot: 'colazione', name: 'Today', deleted_at: null },
    ];
    const found = getYesterdaySlotItems(allEntries, '2026-05-01', 'colazione');
    assert.deepEqual(found.map((e) => e.id), ['d2']);
    assert.deepEqual(getYesterdaySlotItems(allEntries, '2026-05-10', 'colazione'), []);
  });

  it('scales template items using foodMap when available and merges tags', () => {
    const tpl = {
      id: 'tpl1',
      name: 'Pranzo',
      tags: ['rapido'],
      items: [
        { food_id: 'f1', name: 'Pasta', grams: 100, unit_label: '100 g', kcal: 300, carbs: 60, protein: 10, fat: 1, tags: ['carb'] },
        { food_id: null, name: 'Condimento', grams: 20, unit_label: '2 cucchiai', kcal: 100, carbs: 4, protein: 2, fat: 8, sat_fat: 1, salt: 0.4 },
      ],
    };
    const foodMap = new Map([
      ['f1', { id: 'f1', per_unit: '100g', kcal: 360, carbs: 72, protein: 12, fat: 1.6, sat_fat: 0.4, salt: 0.02 }],
    ]);
    const draftsFull = scaleTemplateItems(tpl, 1, foodMap);
    assert.equal(draftsFull[0].unit_label, '100 g');
    assert.equal(draftsFull[1].unit_label, '2 cucchiai');

    const drafts = scaleTemplateItems(tpl, 0.5, foodMap);
    assert.equal(drafts[0].grams, 50);
    assert.equal(drafts[0].kcal, 180);
    assert.equal(drafts[0].unit_label, null);
    assert.deepEqual(drafts[0].tags.sort(), ['carb', 'rapido']);
    assert.equal(drafts[1].grams, 10);
    assert.equal(drafts[1].kcal, 50);
    assert.equal(drafts[1].unit_label, null);
    assert.equal(drafts[1].salt, 0.2);
  });

  it('merges Profile JSON exports idempotently by id', () => {
    const current = {
      profiles: [{ id: 'default', name: 'Old', kcal: 2000, protein: 120, carbs: 220, fat: 70, updated_at: 1 }],
      templates: [],
      foods: [],
      tags: [{ id: 'a', label: 'A', icon: '', dailyMax: 1 }],
      prefs: { proteinFirst: false },
    };
    const incoming = {
      profiles: [
        { id: 'default', name: 'New', kcal: 2100, protein: 130, carbs: 230, fat: 70, updated_at: 5 },
        { id: 'rest', name: 'Rest', kcal: 1800, protein: 120, carbs: 170, fat: 70, updated_at: 5 },
      ],
      templates: [],
      foods: [],
      tags: [{ id: 'b', label: 'B', icon: '!', dailyMax: 2 }],
      prefs: { showSatSalt: true },
    };
    const merged = mergeProfileImport(current, incoming, 9999);
    assert.equal(merged.profiles.length, 2);
    assert.equal(merged.profiles.find((p) => p.id === 'default').name, 'New');
    assert.equal(merged.profiles.find((p) => p.id === 'rest').updated_at, 9999);
    assert.deepEqual(merged.tags.map((t) => t.id), ['a', 'b']);
    assert.equal(merged.prefs.showSatSalt, true);
    assert.equal(merged.prefs.neutralColors, true);
  });
});
