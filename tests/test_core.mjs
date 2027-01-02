import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_LOCALE,
  DEFAULT_PREFS,
  DEFAULT_PROFILE,
  FOOD_STATES,
  MEAL_SLOTS,
  SLOT_ALIASES,
  SUPPORTED_LOCALES,
  checkMacroSanity,
  computeMacrosForGrams,
  defaultSlotForHour,
  formatUnitLabel,
  normalizeLangPref,
  normalizeSlot,
  numFromRaw,
  round0,
  round1,
  validateDayMeta,
  validateEntry,
  validateFood,
  validateProfile,
  validateProfileExport,
  validateTags,
  validateTemplate,
  validateUserPrefs,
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
  summarizePeriod,
} from '../src/core/summary.js';
import {
  formatDateLabel,
  formatDecimal1,
  formatItemCount,
  resolveLocale,
  t,
} from '../web/i18n/index.js';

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
    assert.deepEqual(MEAL_SLOTS, ['breakfast', 'lunch', 'dinner', 'snacks']);
    assert.deepEqual(FOOD_STATES, ['raw', 'dry', 'cooked', 'ready']);
    assert.equal(DEFAULT_PROFILE.kcal, 2000);
    assert.equal(DEFAULT_PREFS.neutralColors, true);
    assert.equal(DEFAULT_PREFS.lang, 'auto');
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
    assert.equal(defaultSlotForHour(7), 'breakfast');
    assert.equal(defaultSlotForHour(10.25), 'breakfast');
    assert.equal(defaultSlotForHour(10.5), 'lunch');
    assert.equal(defaultSlotForHour(13), 'lunch');
    assert.equal(defaultSlotForHour(15), 'snacks');
    assert.equal(defaultSlotForHour(18), 'snacks');
    assert.equal(defaultSlotForHour(18.5), 'dinner');
    assert.equal(defaultSlotForHour(22), 'dinner');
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

  it('normalizes legacy IT slot aliases and rejects invalid slots across validators', () => {
    assert.deepEqual(SUPPORTED_LOCALES, ['en', 'it']);
    assert.equal(DEFAULT_LOCALE, 'en');
    assert.equal(SLOT_ALIASES.colazione, 'breakfast');
    assert.equal(SLOT_ALIASES.pranzo, 'lunch');
    assert.equal(SLOT_ALIASES.cena, 'dinner');
    assert.equal(SLOT_ALIASES.spuntini, 'snacks');

    assert.equal(normalizeSlot('  COLAZIONE '), 'breakfast');
    assert.equal(normalizeSlot('Pranzo'), 'lunch');
    assert.equal(normalizeSlot('cena'), 'dinner');
    assert.equal(normalizeSlot('spuntini'), 'snacks');
    assert.equal(normalizeSlot('breakfast'), 'breakfast');
    assert.equal(normalizeSlot('brunch'), null);
    assert.equal(normalizeSlot(''), null);
    assert.equal(normalizeSlot(null), null);
    assert.equal(normalizeSlot(42), null);

    assert.equal(normalizeLangPref('IT'), 'it');
    assert.equal(normalizeLangPref(' en '), 'en');
    assert.equal(normalizeLangPref('auto'), 'auto');
    assert.equal(normalizeLangPref('fr'), 'auto');
    assert.equal(normalizeLangPref(null), 'auto');

    const entryIt = validateEntry({
      id: 'e-it',
      day: '2026-05-01',
      slot: 'spuntini',
      name: 'Mela',
      kcal: 90,
      carbs: 22,
      protein: 0.5,
      fat: 0.2,
    });
    assert.equal(entryIt.ok, true);
    assert.equal(entryIt.entry.slot, 'snacks');

    assert.equal(
      validateEntry({
        id: 'e-bad-slot',
        day: '2026-05-01',
        slot: 'midnight',
        name: 'X',
        kcal: 10,
        carbs: 1,
        protein: 1,
        fat: 0,
      }).ok,
      false,
    );

    const tplIt = validateTemplate({
      id: 't-it',
      name: 'Cena leggera',
      default_slot: 'CENA',
      items: [{ name: 'Pollo', grams: 150, kcal: 165, carbs: 0, protein: 35, fat: 2 }],
    });
    assert.equal(tplIt.ok, true);
    assert.equal(tplIt.template.default_slot, 'dinner');

    assert.equal(
      validateTemplate({
        id: 't-bad',
        name: 'Bad',
        default_slot: 'brunch',
        items: [],
      }).ok,
      false,
    );

    const pxBad = validateProfileExport({
      version: 1,
      templates: [{ id: 't-bad', name: 'Bad', default_slot: 'invalid', items: [] }],
    });
    assert.equal(pxBad.ok, false);
    assert.ok(pxBad.errors.some((e) => e.includes('invalid default_slot')));
  });

  it('rejects mixed malformed numbers, negatives, NaN, and wrong versions strictly', () => {
    assert.equal(numFromRaw('1.234,5'), 1234.5);
    assert.equal(numFromRaw('1,234.5'), 1234.5);
    assert.equal(numFromRaw('1 234,5'), 1234.5);
    assert.equal(numFromRaw('1,234,567'), 1234567);
    assert.equal(numFromRaw('None'), null);
    assert.equal(numFromRaw(Infinity), null);
    assert.equal(numFromRaw(-Infinity), null);
    assert.equal(numFromRaw(NaN), null);
    assert.equal(numFromRaw({ value: 1 }), null);
    assert.equal(numFromRaw([1]), null);
    assert.equal(numFromRaw(true), null);
    assert.equal(numFromRaw(Symbol('x')), null);

    assert.equal(round0(NaN), 0);
    assert.equal(round1(Infinity), 0);
    assert.equal(defaultSlotForHour(NaN), 'lunch');
    assert.equal(formatUnitLabel(null, null), '');
    assert.equal(formatUnitLabel(100, '100 ml'), '100ml');

    assert.equal(checkMacroSanity({ kcal: null, carbs: 10, protein: 10, fat: 1 }).ok, false);
    assert.ok(checkMacroSanity({ kcal: null, carbs: 10, protein: 10, fat: 1 }).warnings.includes('missing_macro'));
    assert.ok(checkMacroSanity({ kcal: 100, carbs: -1, protein: 10, fat: 1 }).warnings.includes('negative_value'));

    assert.equal(validateFood(null).ok, false);
    assert.equal(validateFood({
      id: 'f-neg', name: 'Bad', source: 'invalid', state: 'invalid', per_unit: '200g',
      kcal: -5, carbs: NaN, protein: -1, fat: -1, sat_fat: -1, salt: -1,
      servings: [{ label: '', grams: 0 }, null],
      last_grams: 0, use_count: -1, updated_at: 'bad', deleted_at: 'bad',
    }).ok, false);
    assert.equal(validateFood({ id: 'f-srv', name: 'Bad', kcal: 10, carbs: 1, protein: 1, fat: 0, servings: 'nope' }).ok, false);

    assert.equal(validateEntry(null).ok, false);
    assert.equal(validateEntry({
      id: '', day: 'bad', slot: 'bad', name: '', grams: -1,
      kcal: -1, carbs: NaN, protein: -1, fat: -1, sat_fat: -1, salt: -1,
      updated_at: 'bad', deleted_at: 'bad',
    }).ok, false);

    assert.equal(validateTemplate(null).ok, false);
    assert.equal(validateTemplate({ id: '', name: '', items: 'nope', updated_at: 'bad', deleted_at: 'bad' }).ok, false);
    assert.equal(validateTemplate({
      id: 't1', name: 'T',
      items: [null, { name: '', grams: -1, kcal: -1, carbs: -1, protein: -1, fat: -1, sat_fat: -1, salt: -1 }],
    }).ok, false);

    assert.equal(validateProfile(null).ok, false);
    assert.equal(validateProfile({
      id: '', name: '', kcal: -1, protein: -1, carbs: -1, fat: -1,
      stretch_protein: -1, sort_order: 'bad', updated_at: 'bad', deleted_at: 'bad',
    }).ok, false);

    assert.equal(validateDayMeta(null).ok, false);
    assert.equal(validateDayMeta({ day: 'nope', profile_id: '', updated_at: 'bad' }).ok, false);
    assert.equal(validateDayMeta({ day: '2026-05-01', profile_id: 'p1', updated_at: 123 }).ok, true);

    assert.equal(validateTags('nope').ok, false);
    assert.equal(validateTags([null, { id: '', label: '', dailyMax: -1 }]).ok, false);
    assert.equal(validateTags([{ id: 's', label: 'Sweet', icon: '', dailyMax: 2 }]).ok, true);

    assert.equal(validateUserPrefs(null).ok, false);
    assert.equal(validateUserPrefs({ prefs: { lang: 'it' }, tags: 'bad', updated_at: 'bad' }).ok, false);
    const up = validateUserPrefs({ prefs: { lang: 'it', proteinFirst: true }, tags: [], updated_at: 42 });
    assert.equal(up.ok, true);
    assert.equal(up.user_prefs.prefs.lang, 'it');

    assert.equal(validateProfileExport(null).ok, false);
    assert.equal(validateProfileExport({
      version: 99, exported_at: 'bad', tags: 'bad',
      profiles: 'bad', foods: 'bad', templates: 'bad',
    }).ok, false);
    assert.equal(validateProfileExport({
      version: 1,
      profiles: [{}],
      foods: [{}],
      templates: [{}],
    }).ok, false);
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

  it('parses EN+IT units (tbsp/tsp/cup/slice), trailing qty, fractions, and quick-add variants', () => {
    assert.deepEqual(parseOmniboxInput(''), { mode: 'search', query: '', amount: null, unit: null, rawInput: '' });
    assert.deepEqual(parseOmniboxInput(null), { mode: 'search', query: '', amount: null, unit: null, rawInput: '' });
    assert.deepEqual(parseOmniboxInput('pasta 120g'), { mode: 'search', query: 'pasta', amount: 120, unit: 'g', rawInput: 'pasta 120g' });
    assert.deepEqual(parseOmniboxInput('olio 1 tbsp'), { mode: 'search', query: 'olio', amount: 1, unit: 'tbsp', rawInput: 'olio 1 tbsp' });
    assert.deepEqual(parseOmniboxInput('miele 2 tsp'), { mode: 'search', query: 'miele', amount: 2, unit: 'tsp', rawInput: 'miele 2 tsp' });
    assert.deepEqual(parseOmniboxInput('1 cucchiaio olio'), { mode: 'search', query: 'olio', amount: 1, unit: 'tbsp', rawInput: '1 cucchiaio olio' });
    assert.deepEqual(parseOmniboxInput('2 cucchiaini miele'), { mode: 'search', query: 'miele', amount: 2, unit: 'tsp', rawInput: '2 cucchiaini miele' });

    const cupEn = parseOmniboxInput('1 cup milk');
    assert.equal(cupEn.unit, 'serving');
    assert.equal(cupEn.servingLabel, 'cup');
    assert.equal(cupEn.query, 'milk');

    const tazzaIt = parseOmniboxInput('1 tazza latte');
    assert.equal(tazzaIt.unit, 'serving');
    assert.equal(tazzaIt.servingLabel, 'tazza');
    assert.equal(tazzaIt.query, 'latte');

    const sliceIt = parseOmniboxInput('2 fette pane');
    assert.equal(sliceIt.unit, 'serving');
    assert.equal(sliceIt.servingLabel, 'fette');
    assert.equal(sliceIt.query, 'pane');

    const sliceEn = parseOmniboxInput('2 slice bread');
    assert.equal(sliceEn.mode, 'search');
    assert.equal(sliceEn.amount, 2);
    assert.equal(sliceEn.unit, 'serving');
    assert.equal(sliceEn.servingLabel, 'slice');
    assert.equal(sliceEn.query, 'bread');

    const trailNoUnit = parseOmniboxInput('pasta 120');
    assert.equal(trailNoUnit.query, 'pasta');
    assert.equal(trailNoUnit.amount, 120);
    assert.equal(trailNoUnit.unit, null);

    const frac = parseOmniboxInput('½ cup oats');
    assert.equal(frac.amount, 0.5);
    assert.equal(frac.servingLabel, 'cup');

    const slashFrac = parseOmniboxInput('1/2 tbsp oil');
    assert.equal(slashFrac.amount, 0.5);
    assert.equal(slashFrac.unit, 'tbsp');

    assert.equal(parseOmniboxInput('1/0 pasta').mode, 'search');
    assert.equal(parseOmniboxInput('2 widget').unit, null);

    const trailCup = parseOmniboxInput('latte 1 tazza');
    assert.equal(trailCup.unit, 'serving');
    assert.equal(trailCup.servingLabel, 'tazza');

    const qaFull = parseOmniboxInput('+450 kcal 20pro 30carb 10fat lunch');
    assert.deepEqual(qaFull, { mode: 'quick_add', kcal: 450, protein: 20, carbs: 30, fat: 10, label: 'lunch' });
    assert.equal(parseOmniboxInput('+abc').mode, 'search');
    assert.equal(parseOmniboxInput('just words').amount, null);
  });

  it('exercises resolveGrams serving-label, density, piece-weight, and fallback hierarchy', () => {
    const milk100ml = { name: 'Milk', per_unit: '100ml', servings: [] };
    assert.deepEqual(resolveGrams(milk100ml, 2, 'tbsp'), { grams: 30, unit_label: '2 cucchiai' });
    assert.deepEqual(resolveGrams(milk100ml, 1, 'tsp'), { grams: 5, unit_label: '1 cucchiaino' });
    assert.deepEqual(resolveGrams(milk100ml, 1, 'serving', 'cup'), { grams: 240, unit_label: '1 cup' });

    const oil100g = { name: 'Olive oil', per_unit: '100g', servings: [] };
    assert.equal(resolveGrams(oil100g, 10, 'ml').grams, 9.1);
    assert.equal(resolveGrams(oil100g, 2, 'tbsp').unit_label, '2 cucchiai');
    assert.equal(resolveGrams(oil100g, 1, 'tsp').unit_label, '1 cucchiaino');
    assert.equal(resolveGrams(oil100g, 1, 'tbsp').unit_label, '1 cucchiaio');
    assert.equal(resolveGrams(oil100g, 2, 'tsp').unit_label, '2 cucchiaini');

    const water100g = { name: 'Unknown liquid', per_unit: '100g', servings: [] };
    assert.equal(resolveGrams(water100g, 1, 'serving', 'cup').grams, 240);

    const bread = { name: 'Bread', per_unit: '100g', servings: [{ label: '2 fette', grams: 70 }] };
    assert.deepEqual(resolveGrams(bread, 1, 'serving', 'fetta'), { grams: 35, unit_label: '1 fette' });

    const fallbackPiece = { name: 'Apple', per_unit: '100g', servings: [] };
    assert.equal(resolveGrams(fallbackPiece, 2, 'pz').grams, 364);
    assert.equal(resolveGrams({ name: 'Toast', per_unit: '100g', servings: [] }, 1, 'serving', 'fetta').grams, 35);

    const fallbackServings = { name: 'Protein bar', per_unit: '100g', servings: [{ label: '1 bar', grams: 60 }] };
    assert.equal(resolveGrams(fallbackServings, 2, 'pz').grams, 120);
    assert.equal(resolveGrams(fallbackServings, 2, 'serving', 'pack').grams, 120);

    const fallbackBare = { name: 'Custom item', per_unit: '100g', servings: [], last_grams: 80 };
    assert.equal(resolveGrams(fallbackBare, 0, null).grams, 80);
    assert.equal(resolveGrams(fallbackBare, 3, 'pz').grams, 3);
    assert.equal(resolveGrams(fallbackBare, 3, 'serving', 'pack').grams, 3);
    assert.equal(resolveGrams({ name: 'Bare', per_unit: '100g', servings: [] }, null, null).grams, 100);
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
    assert.equal(gPasta.code, 'cooked_pasta_rice');
    assert.equal(gPasta.factor, 0.36);
    assert.equal(gPasta.grams, 250);
    assert.equal(gPasta.suggestedGrams, 90);
    assert.equal(gPasta.message, undefined);

    const gRice = checkCookedGuardrail(riceDry, 200);
    assert.ok(gRice?.warn);
    assert.equal(gRice.code, 'cooked_pasta_rice');
    assert.equal(gRice.factor, 0.35);
    assert.equal(gRice.grams, 200);
    assert.equal(gRice.suggestedGrams, 70);

    // EN dry pasta/rice >= 180g + boundary < 180g + non-pasta/rice dry food
    const riceEn = { name: 'Basmati rice (dry)', state: 'dry', aliases: ['white rice'] };
    const gRiceEn = checkCookedGuardrail(riceEn, 180);
    assert.deepEqual(gRiceEn, {
      warn: true,
      code: 'cooked_pasta_rice',
      factor: 0.35,
      grams: 180,
      suggestedGrams: 63,
    });
    assert.equal(checkCookedGuardrail(riceEn, 179), null);
    assert.equal(checkCookedGuardrail({ name: 'Rolled oats', state: 'dry', aliases: [] }, 300), null);
    assert.equal(checkCookedGuardrail({ name: 'Pasta', state: 'raw', aliases: [] }, 300), null);
    assert.equal(checkCookedGuardrail(null, 300), null);
  });

  it('exercises search scoring branches (exact, prefix, alias, extra, miss) and locale natural sort', () => {
    const personalFoods = [
      { id: 'exact', name: 'Oat', aliases: [], use_count: 0, deleted_at: null },
      { id: 'prefix', name: 'Oatmeal', aliases: [], use_count: 0, deleted_at: null },
      { id: 'word', name: 'Quick Oats', aliases: [], use_count: 0, deleted_at: null },
      { id: 'alias-word', name: 'Porridge', aliases: ['rolled oat'], use_count: 0, deleted_at: null },
      { id: 'alias-sub', name: 'Cereal', aliases: ['myoatmeal'], use_count: 0, deleted_at: null },
      { id: 'extra-word', name: 'Bar', aliases: [], brand: 'OatCo', use_count: 0, deleted_at: null },
      { id: 'extra-sub', name: 'Snack', aliases: [], category: 'bioat', use_count: 0, deleted_at: null },
      { id: 'name-sub', name: 'Goat Milk', aliases: [], use_count: 0, deleted_at: null },
      { id: 'miss', name: 'Apple', aliases: [], use_count: 50, deleted_at: null },
    ];
    const res = searchFoods('oat', { personalFoods, limit: 20, personalLimit: 20, locale: 'en' });
    const ids = res.personal.map((f) => f.id);
    assert.equal(ids[0], 'exact');
    assert.ok(ids.includes('alias-word'));
    assert.ok(ids.includes('alias-sub'));
    assert.ok(ids.includes('extra-word'));
    assert.ok(ids.includes('extra-sub'));
    assert.ok(ids.includes('name-sub'));
    assert.ok(!ids.includes('miss'));

    const empty = searchFoods('', {
      personalFoods: [
        { id: 'p2', name: 'Item 10', use_count: 1, deleted_at: null },
        { id: 'p1', name: 'Item 2', use_count: 1, deleted_at: null },
        { id: 'p0', name: 'Item 99', use_count: 5, deleted_at: null },
      ],
      locale: 'it',
    });
    assert.deepEqual(empty.personal.map((f) => f.id), ['p0', 'p1', 'p2']);

    const aliasPrefix = searchFoods('spag', {
      baseFoods: [
        { id: 'a', name: 'Dry noodles', aliases: ['spaghetti'], deleted_at: null },
        { id: 'b', name: 'Something', aliases: ['my spaghetti'], deleted_at: null },
      ],
    });
    assert.deepEqual(aliasPrefix.base.map((f) => f.id), ['a', 'b']);

    // Multi-token search where one token misses -> excluded
    const multiMiss = searchFoods('oat banana', { personalFoods });
    assert.equal(multiMiss.personal.length, 0);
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
    assert.equal(s.bySlot.breakfast.items.length, 1);
    assert.equal(s.bySlot.lunch.kcal, 600);
    assert.equal(s.bySlot.dinner.items.length, 0);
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

    // Idempotent second import
    const merged2 = mergeProfileImport(merged, incoming, 9999);
    assert.deepEqual(merged2.profiles, merged.profiles);
    assert.deepEqual(merged2.tags, merged.tags);
    assert.deepEqual(merged2.prefs, merged.prefs);
  });

  it('distinguishes tag atMax vs exceeded, handles unknown slots, 7-day cutoff, and foodMap fallback', () => {
    const entries = [
      { id: '1', slot: 'breakfast', kcal: 100, carbs: 10, protein: 5, fat: 2, tags: ['sweet', 'sweet', 'ad_hoc'], deleted_at: null },
      { id: '2', slot: 'unknown_slot', kcal: NaN, carbs: 1, protein: 1, fat: 1, tags: ['extra'], deleted_at: null },
      { id: '3', slot: 'lunch', kcal: 200, carbs: 20, protein: 10, fat: 5, tags: ['extra'], deleted_at: null },
    ];
    const tagDefs = [
      { id: 'sweet', label: 'Sweet', icon: 'S', dailyMax: 1 },
      { id: 'extra', label: 'Extra', icon: 'E', dailyMax: 1 },
    ];
    const s = summarizeDay(entries, null, tagDefs);
    assert.equal(s.tagCounts.sweet.count, 1);
    assert.equal(s.tagCounts.sweet.exceeded, false); // atMax !== exceeded
    assert.equal(s.tagCounts.extra.count, 2);
    assert.equal(s.tagCounts.extra.exceeded, true);
    assert.equal(s.tagCounts.ad_hoc.max, null);
    assert.equal(s.tagCounts.ad_hoc.exceeded, false);
    assert.equal(s.bySlot.snacks.items.length, 1); // unknown slot falls back to snacks

    // 7-day boundary: 7 days ago included, 8 days ago excluded, tombstones skipped, invalid inputs return []
    const hist = [
      { id: 'd8', day: '2026-04-23', slot: 'breakfast', name: '8d ago', deleted_at: null },
      { id: 'd7', day: '2026-04-24', slot: 'colazione', name: '7d ago', deleted_at: null },
      { id: 'd7-del', day: '2026-04-25', slot: 'breakfast', name: 'Deleted', deleted_at: 123 },
    ];
    assert.deepEqual(getYesterdaySlotItems(hist, '2026-05-01', 'breakfast').map((e) => e.id), ['d7']);
    assert.deepEqual(getYesterdaySlotItems(hist, 'bad-date', 'breakfast'), []);
    assert.deepEqual(getYesterdaySlotItems(hist, '2026-05-01', 'invalid_slot'), []);

    // scaleTemplateItems without foodMap, plain object foodMap, and invalid factor
    const tpl = {
      id: 'tpl-obj',
      items: [
        { food_id: 'f1', name: 'Oats', grams: 100, unit_label: '1 cup', kcal: 300, carbs: 50, protein: 10, fat: 5, sat_fat: null, salt: null },
      ],
    };
    assert.deepEqual(scaleTemplateItems(null), []);
    const noMapHalf = scaleTemplateItems(tpl, 0.5, null);
    assert.equal(noMapHalf[0].kcal, 150);
    assert.equal(noMapHalf[0].unit_label, null);
    assert.equal(noMapHalf[0].sat_fat, null);
    assert.equal(noMapHalf[0].salt, null);

    const objMap = { f1: { per_unit: '100g', kcal: 400, carbs: 60, protein: 12, fat: 8, sat_fat: 1, salt: 0.2 } };
    const withObjMap = scaleTemplateItems(tpl, 0, objMap); // invalid factor <= 0 defaults to 1
    assert.equal(withObjMap[0].kcal, 400);
    assert.equal(withObjMap[0].unit_label, '1 cup');
  });

  it('summarizePeriod handles 7d/30d rollovers, untracked days, varying profiles, weeks, and edge cases', () => {
    const profiles = [
      { id: 'prof:rest', name: 'Rest', kcal: 2000, protein: 130, carbs: 210, fat: 70, updated_at: 1, deleted_at: null },
      { id: 'prof:train', name: 'Training', kcal: 2400, protein: 140, carbs: 290, fat: 75, updated_at: 1, deleted_at: null },
      { id: 'prof:deleted', name: 'Old', kcal: 9999, protein: 999, carbs: 999, fat: 999, updated_at: 1, deleted_at: 2 },
    ];
    const dayMeta = [
      { day: '2026-12-28', profile_id: 'prof:train' },
      { day: '2026-12-30', profile_id: 'prof:deleted' }, // deleted profile -> fallback to Rest
      { day: '2027-01-01', profile_id: 'prof:train' },
    ];
    const entries = [
      // 2026-12-27 (Sun, prior ISO week): 1800 kcal, 135P (hit on Rest)
      { id: 'e1', day: '2026-12-27', slot: 'lunch', kcal: 1800, protein: 135, carbs: 190, fat: 60, sat_fat: 18, salt: 3.1, deleted_at: null },
      // 2026-12-28 (Mon, Training 2400/140): 2500 kcal, 145P (hit, +100)
      { id: 'e2', day: '2026-12-28', slot: 'lunch', kcal: 1500, protein: 80, carbs: 180, fat: 40, sat_fat: 10, salt: 2.0, deleted_at: null },
      { id: 'e3', day: '2026-12-28', slot: 'dinner', kcal: 1000, protein: 65, carbs: 120, fat: 30, sat_fat: 8, salt: 1.5, deleted_at: null },
      // 2026-12-29: UNTRACKED (only a tombstone) — must NOT inflate deficit
      { id: 'e-del', day: '2026-12-29', slot: 'lunch', kcal: 500, protein: 20, carbs: 50, fat: 15, deleted_at: 999 },
      // 2026-12-30 (Rest fallback 2000/130): 1900 kcal, 120P (miss, -100)
      { id: 'e4', day: '2026-12-30', slot: 'dinner', kcal: 1900, protein: 120, carbs: 200, fat: 65, sat_fat: NaN, salt: null, deleted_at: null },
      // 2026-12-31: UNTRACKED
      // 2027-01-01 (Training 2400/140): 2200 kcal, 140P (exact hit, -200)
      { id: 'e5', day: '2027-01-01', slot: 'dinner', kcal: 2200, protein: 140, carbs: 260, fat: 70, sat_fat: 15, salt: 4.0, deleted_at: null },
      // 2027-01-02 (Rest 2000/130): 2000 kcal, 100P (miss, 0) + invalid macro fields handled defensively
      { id: 'e6', day: '2027-01-02', slot: 'breakfast', kcal: 2000, protein: 100, carbs: NaN, protein_extra: 1, fat: 60, deleted_at: null },
      { id: 'e7', day: '2027-01-02', slot: 'snacks', kcal: NaN, protein: NaN, carbs: 200, fat: NaN, deleted_at: null },
      // Outside window entry ignored
      { id: 'e-out', day: '2027-01-03', slot: 'lunch', kcal: 9999, protein: 999, carbs: 999, fat: 999, deleted_at: null },
    ];

    const p7 = summarizePeriod(entries, dayMeta, profiles, '2027-01-02', 7);
    assert.equal(p7.totalDays, 7);
    assert.equal(p7.trackedCount, 5); // 2026-12-27, 28, 30, 2027-01-01, 02
    assert.deepEqual(
      p7.days.map((d) => d.day),
      ['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'],
    );

    // Check individual deltas & untracked days
    const byDay = new Map(p7.days.map((d) => [d.day, d]));
    assert.equal(byDay.get('2026-12-27').deltaKcal, -200);
    assert.equal(byDay.get('2026-12-27').proteinHit, true);
    assert.equal(byDay.get('2026-12-28').profileName, 'Training');
    assert.equal(byDay.get('2026-12-28').deltaKcal, 100);
    assert.equal(byDay.get('2026-12-29').tracked, false);
    assert.equal(byDay.get('2026-12-29').deltaKcal, 0);
    assert.equal(byDay.get('2026-12-29').proteinHit, false);
    assert.equal(byDay.get('2026-12-30').profileId, 'prof:rest'); // deleted profile fell back to Rest
    assert.equal(byDay.get('2027-01-01').proteinHit, true); // exact >= match
    assert.equal(byDay.get('2027-01-02').proteinHit, false);

    // Aggregates strictly over the 5 tracked days:
    // deltas: -200 + 100 + (-100) + (-200) + 0 = -400
    assert.equal(p7.balanceKcal, -400);
    assert.equal(p7.avgDeltaKcal, -80);
    assert.equal(p7.avgKcal, Math.round((1800 + 2500 + 1900 + 2200 + 2000) / 5)); // 2080
    assert.equal(p7.avgTargetKcal, Math.round((2000 + 2400 + 2000 + 2400 + 2000) / 5)); // 2160
    assert.equal(p7.avgProtein, round1((135 + 145 + 120 + 140 + 100) / 5)); // 128
    assert.equal(p7.balanceProtein, round1(5 + 5 - 10 + 0 - 30)); // -30
    assert.equal(p7.proteinHitDays, 3);
    assert.equal(p7.proteinHitRate, 60);

    // Weeks: ISO Mon–Sun newest week first -> [2026-12-28..2027-01-02], [2026-12-27..2026-12-27]
    assert.equal(p7.weeks.length, 2);
    assert.equal(p7.weeks[0].startDay, '2026-12-28');
    assert.equal(p7.weeks[0].endDay, '2027-01-02');
    assert.equal(p7.weeks[0].totalDays, 6);
    assert.equal(p7.weeks[0].trackedCount, 4);
    assert.equal(p7.weeks[0].balanceKcal, -200);
    assert.equal(p7.weeks[0].proteinHitDays, 2);
    assert.equal(p7.weeks[1].startDay, '2026-12-27');
    assert.equal(p7.weeks[1].endDay, '2026-12-27');
    assert.equal(p7.weeks[1].trackedCount, 1);

    // 30d rollover spanning Dec 2026 -> Jan 2027
    const p30 = summarizePeriod(entries, dayMeta, profiles, '2027-01-02', 30);
    assert.equal(p30.totalDays, 30);
    assert.equal(p30.days[0].day, '2026-12-04');
    assert.equal(p30.days[29].day, '2027-01-02');
    assert.equal(p30.trackedCount, 5);
    assert.ok(p30.weeks.length >= 5);
    assert.equal(p30.weeks[p30.weeks.length - 1].trackedCount, 0);
    assert.equal(p30.weeks[p30.weeks.length - 1].avgKcal, 0);

    // Empty period, DEFAULT_PROFILE fallback, invalid numDays, invalid endDay
    const emptyDefault = summarizePeriod([], [], [], '2027-01-02', 0);
    assert.equal(emptyDefault.totalDays, 7);
    assert.equal(emptyDefault.trackedCount, 0);
    assert.equal(emptyDefault.avgKcal, 0);
    assert.equal(emptyDefault.avgProtein, 0);
    assert.equal(emptyDefault.proteinHitRate, 0);
    assert.equal(emptyDefault.days[0].profileId, DEFAULT_PROFILE.id);

    // Profile with missing numeric targets falls back cleanly to DEFAULT_PROFILE fields
    const sparse = summarizePeriod(
      [{ id: 'sp1', day: '2027-01-02', slot: 'lunch', kcal: 1000, protein: 50, carbs: 100, fat: 30, deleted_at: null }],
      [],
      [{ name: 'Sparse' }],
      '2027-01-02',
      1,
    );
    assert.equal(sparse.days[0].targetKcal, DEFAULT_PROFILE.kcal);
    assert.equal(sparse.days[0].profileId, DEFAULT_PROFILE.id);

    // Invalid endDay returns safe empty summary
    const bad = summarizePeriod(entries, dayMeta, profiles, 'not-a-date', 7);
    assert.equal(bad.totalDays, 0);
    assert.equal(bad.trackedCount, 0);
    assert.deepEqual(bad.days, []);
    assert.deepEqual(bad.weeks, []);

    // Null/non-array defensive arguments
    const nul = summarizePeriod(null, null, null, '2027-01-02', 2);
    assert.equal(nul.totalDays, 2);
    assert.equal(nul.trackedCount, 0);
  });
});

describe('web/i18n/index.js pure helpers', () => {
  it('resolves locales from explicit overrides and navigator language fallbacks', () => {
    assert.equal(resolveLocale('auto', 'it-IT'), 'it');
    assert.equal(resolveLocale('auto', 'it'), 'it');
    assert.equal(resolveLocale('auto', 'en-US'), 'en');
    assert.equal(resolveLocale('auto', 'fr-FR'), 'en');
    assert.equal(resolveLocale('en', 'it-IT'), 'en');
    assert.equal(resolveLocale('it', 'en-US'), 'it');
    assert.equal(resolveLocale('  IT  ', 'en-US'), 'it');
    assert.equal(resolveLocale('de', 'it-CH'), 'it');
    assert.equal(resolveLocale('de', 'fr-FR'), 'en');
  });

  it('interpolates placeholders, falls back to en, and returns key when missing', () => {
    assert.equal(t('en', 'slot.breakfast'), 'Breakfast');
    assert.equal(t('it', 'slot.breakfast'), 'Colazione');
    assert.equal(t('xx', 'slot.breakfast'), 'Breakfast');
    assert.equal(t('en', 'oggi.ring_left', { amount: 420, unit: '' }), '420 left');
    assert.equal(t('it', 'oggi.ring_left', { amount: 15, unit: 'g' }), '15g disp.');
    assert.equal(t('en', 'omnibox.off_rate_limited', { seconds: null }), 'Too many OFF requests. Retry in s.');
    assert.equal(t('en', 'nonexistent.key'), 'nonexistent.key');
  });

  it('formats relative and calendar dates, decimals, and item counts per locale', () => {
    assert.equal(formatDateLabel('2026-05-01', '2026-05-01', 'en'), 'Today');
    assert.equal(formatDateLabel('2026-05-01', '2026-05-01', 'it'), 'Oggi');
    assert.equal(formatDateLabel('2026-04-30', '2026-05-01', 'en'), 'Yesterday');
    assert.equal(formatDateLabel('2026-04-30', '2026-05-01', 'it'), 'Ieri');
    assert.equal(formatDateLabel('2026-05-02', '2026-05-01', 'en'), 'Tomorrow');
    assert.equal(formatDateLabel('2026-05-02', '2026-05-01', 'it'), 'Domani');
    assert.match(formatDateLabel('2026-05-10', '2026-05-01', 'en'), /10/);
    assert.match(formatDateLabel('2026-05-10', '2026-05-01', 'it'), /10/);

    assert.equal(formatDecimal1(12.34, 'en'), '12.3');
    assert.equal(formatDecimal1(12.34, 'it'), '12,3');
    assert.equal(formatItemCount(1, 'en'), '1 item');
    assert.equal(formatItemCount(3, 'en'), '3 items');
    assert.equal(formatItemCount(1, 'it'), '1 voce');
    assert.equal(formatItemCount(3, 'it'), '3 voci');
  });
});
