// Headless Chrome CDP E2E tests for Cal PWA (zero npm dependencies).
// Covers all 8 core flows + mobile UX invariants (>=44px targets, grouped template rows,
// natural sort & mixed Frequenti, formatUnitLabel dedupe, native profile select).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findChrome,
  startCalServer,
  launchChrome,
  evaluate,
  waitFor,
  setInputValue,
  click,
} from './lib/harness.mjs';

const CHROME = findChrome();
const KNOWN_EAN = '8001234567890';
const UNKNOWN_EAN = '8009999999991';

function createMockOffFetch() {
  return async (url) => {
    const s = String(url);
    if (s.includes(`/product/${KNOWN_EAN}`)) {
      return new Response(
        JSON.stringify({
          status: 1,
          code: KNOWN_EAN,
          product: {
            code: KNOWN_EAN,
            product_name_it: 'Yogurt Greco Test',
            brands: 'MarcaTest',
            serving_quantity: 170,
            serving_size: '1 vasetto (170 g)',
            nutriments: {
              'energy-kcal_100g': 97,
              carbohydrates_100g: 3.6,
              proteins_100g: 9.0,
              fat_100g: 5.0,
              'saturated-fat_100g': 3.3,
              salt_100g: 0.1,
            },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (s.includes(`/product/${UNKNOWN_EAN}`)) {
      return new Response(JSON.stringify({ status: 0, code: UNKNOWN_EAN }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ hits: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
}

async function getSmallTargets(session, scopeSelector = 'body') {
  return evaluate(
    session,
    `const scope = document.querySelector(${JSON.stringify(scopeSelector)}) || document.body;
     const els = [...scope.querySelectorAll('button, select, [role="switch"], [role="button"]')];
     const bad = [];
     for (const el of els) {
       const r = el.getBoundingClientRect();
       if (r.width === 0 || r.height === 0) continue;
       const style = getComputedStyle(el);
       if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') continue;
       if (r.height < 43.5) {
         bad.push({ tag: el.tagName, text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30), h: Math.round(r.height * 10) / 10, w: Math.round(r.width * 10) / 10 });
       }
     }
     return bad;`
  );
}

test('Cal PWA end-to-end flows in headless Chrome', { skip: !CHROME }, async () => {
  const server = await startCalServer({ offFetch: createMockOffFetch() });
  const chrome = await launchChrome(CHROME);
  const { session } = chrome;

  const consoleErrors = [];
  const pageErrors = [];
  session.on((msg) => {
    if (msg.method === 'Runtime.exceptionThrown') {
      pageErrors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text);
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push(msg.params.args.map((a) => a.value || a.description).join(' '));
    }
  });

  try {
    // Pin browser language deterministically to en-US regardless of host OS locale.
    await session.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `Object.defineProperty(navigator, 'language', { get: () => 'en-US', configurable: true });
               Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'], configurable: true });`,
    });

    // 1. Boot app & verify manifest crossorigin="use-credentials" + zero <44px targets on Oggi
    await session.send('Page.navigate', { url: server.url });
    await waitFor(session, `document.querySelector('[data-testid="open-omnibox"]')`, { label: 'app shell rendered' });

    const manifestAttr = await evaluate(
      session,
      `const l = document.querySelector('link[rel="manifest"]');
       return l ? { href: l.getAttribute('href'), crossorigin: l.getAttribute('crossorigin') } : null;`
    );
    assert.equal(manifestAttr?.href, '/manifest.webmanifest');
    assert.equal(manifestAttr?.crossorigin, 'use-credentials');

    const smallOggi = await getSmallTargets(session, '.app-shell');
    assert.deepEqual(smallOggi, [], `found <44px targets on Oggi: ${JSON.stringify(smallOggi)}`);

    // Give base-foods-en.json a moment to finish loading
    await waitFor(
      session,
      `await fetch('/data/base-foods-en.json').then(r => r.ok)`,
      { label: 'base foods endpoint available' }
    );

    // 2. Log a base food via inline omnibox ("120 pasta") + verify pasta crudo/cotto guardrail at "250 pasta"
    await click(session, '[data-testid="open-omnibox"]');
    await waitFor(session, `document.querySelector('[data-testid="omnibox-input"]')`);

    const smallOmnibox = await getSmallTargets(session, '.sheet');
    assert.deepEqual(smallOmnibox, [], `found <44px targets on Omnibox: ${JSON.stringify(smallOmnibox)}`);

    await setInputValue(session, '[data-testid="omnibox-input"]', '250 pasta');
    await waitFor(session, `document.querySelector('[data-testid="cooked-guardrail"]')`, {
      label: 'pasta crudo/cotto guardrail warning at 250g',
    });

    await setInputValue(session, '[data-testid="omnibox-input"]', '120 pasta');
    await waitFor(
      session,
      `document.querySelector('[data-testid^="add-food-base:"]')`,
      { label: 'base pasta search result' }
    );
    await click(session, '[data-testid^="add-food-base:"]');
    await waitFor(session, `document.querySelector('[data-testid="inline-added-toast"]')`, {
      label: 'inline added toast',
    });

    // 3. Log quick-add ("+500 35p cena") and verify HUD totals update live
    await setInputValue(session, '[data-testid="omnibox-input"]', '+500 35p cena');
    await waitFor(session, `document.querySelector('[data-testid="quick-add-commit"]')`);
    await click(session, '[data-testid="quick-add-commit"]');
    await click(session, '[data-testid="sheet-close-btn"]');

    const primaryAfterQuick = await evaluate(
      session,
      `return Number(document.querySelector('[data-testid="hud-primary-val"]')?.textContent || '0');`
    );
    assert.ok(primaryAfterQuick >= 850, `expected HUD kcal >= 850 after 120g pasta + 500 quick-add, got ${primaryAfterQuick}`);

    // 4. Mock window.BarcodeDetector -> scan known EAN -> confirm adds to Oggi
    await evaluate(
      session,
      `window.BarcodeDetector = class MockBD {
         static async getSupportedFormats() { return ['ean_13', 'ean_8', 'upc_a']; }
         async detect() { return [{ rawValue: '${KNOWN_EAN}' }]; }
       };`
    );
    await click(session, '[data-testid="open-scanner"]');
    await waitFor(session, `document.querySelector('[data-testid="manual-ean-input"]')`);
    await setInputValue(session, '[data-testid="manual-ean-input"]', KNOWN_EAN);
    await click(session, '[data-testid="manual-ean-submit"]');
    await waitFor(session, `document.querySelector('[data-testid="scan-result-card"]')`, {
      label: 'mocked OFF product card',
    });
    const scanText = await evaluate(
      session,
      `return document.querySelector('[data-testid="scan-result-card"]')?.textContent || '';`
    );
    assert.ok(scanText.includes('Yogurt Greco Test'), `unexpected scan card: ${scanText}`);
    await click(session, '[data-testid="scan-confirm-add"]');
    await waitFor(session, `!document.querySelector('[data-testid="scanner-view"]')`);

    // 5. Scan unknown EAN -> fill 12s EU LabelForm -> verify >=44px targets -> saves to personal foods & logs
    await click(session, '[data-testid="open-scanner"]');
    await waitFor(session, `document.querySelector('[data-testid="manual-ean-input"]')`);
    await setInputValue(session, '[data-testid="manual-ean-input"]', UNKNOWN_EAN);
    await click(session, '[data-testid="manual-ean-submit"]');
    await waitFor(session, `document.querySelector('[data-testid="scan-open-label-form"]')`, {
      label: 'unknown EAN miss card',
    });
    await click(session, '[data-testid="scan-open-label-form"]');
    await waitFor(session, `document.querySelector('[data-testid="label-form"]')`);

    const smallLabel = await getSmallTargets(session, '.sheet');
    assert.deepEqual(smallLabel, [], `found <44px targets on LabelForm: ${JSON.stringify(smallLabel)}`);

    await setInputValue(session, '[data-testid="lf-name"]', 'Barretta Proteica Test');
    await setInputValue(session, '[data-testid="lf-kcal"]', '380');
    await setInputValue(session, '[data-testid="lf-fat"]', '10');
    await setInputValue(session, '[data-testid="lf-sat"]', '3,5');
    await setInputValue(session, '[data-testid="lf-carbs"]', '35');
    await setInputValue(session, '[data-testid="lf-protein"]', '32');
    await setInputValue(session, '[data-testid="lf-salt"]', '0,4');
    await setInputValue(session, '[data-testid="lf-serving-grams"]', '60');
    await click(session, '[data-testid="lf-submit"]');
    await waitFor(session, `!document.querySelector('[data-testid="label-form"]')`);

    // Option A: populated meal cards start collapsed by default with 1-line preview
    const collapsedStates = await evaluate(
      session,
      `return [...document.querySelectorAll('[data-testid^="slot-toggle-"]')].map(b => ({ id: b.getAttribute('data-testid'), expanded: b.getAttribute('aria-expanded'), text: b.textContent }));`
    );
    assert.ok(collapsedStates.length > 0, 'expected at least 1 populated meal card');
    for (const s of collapsedStates) {
      assert.equal(s.expanded, 'false', `meal card ${s.id} should be collapsed by default`);
    }
    const anyPreviewHasBarretta = collapsedStates.some((s) => s.text.includes('Barretta Proteica Test'));
    assert.ok(anyPreviewHasBarretta, `expected Barretta Proteica Test in collapsed meal preview, got: ${JSON.stringify(collapsedStates)}`);

    // 6. Import Profile JSON (2 Day Profiles, 4 templates incl. 1/2/10 natural sort + multi-item group, 1 tag)
    const now = Date.now();
    const profilePayload = {
      version: 1,
      exported_at: now,
      prefs: { proteinFirst: true, neutralColors: true, showSatSalt: false, defaultMealByClock: true },
      tags: [{ id: 'salato', label: 'Salato', icon: '🧂', dailyMax: 1 }],
      profiles: [
        { id: 'prof:riposo', name: 'Riposo', kcal: 1900, protein: 130, carbs: 190, fat: 65, stretch_protein: 150, sort_order: 0, updated_at: now, deleted_at: null },
        { id: 'prof:sport', name: 'Allenamento', kcal: 2500, protein: 150, carbs: 310, fat: 70, stretch_protein: 170, sort_order: 1, updated_at: now, deleted_at: null },
      ],
      foods: [],
      templates: [
        {
          id: 'tpl:10',
          name: '10 · Piatto dieci',
          default_slot: 'cena',
          items: [{ food_id: null, name: 'Voce dieci', grams: 100, unit_label: '100 g', kcal: 300, carbs: 30, protein: 20, fat: 10 }],
          tags: [],
          updated_at: now,
          deleted_at: null,
        },
        {
          id: 'tpl:2',
          name: '2 · Piatto due',
          default_slot: 'pranzo',
          items: [{ food_id: null, name: 'Voce due', grams: 100, unit_label: '100 g', kcal: 300, carbs: 30, protein: 20, fat: 10 }],
          tags: [],
          updated_at: now,
          deleted_at: null,
        },
        {
          id: 'tpl:1',
          name: '1 · Piatto uno',
          default_slot: 'pranzo',
          items: [{ food_id: null, name: 'Voce uno', grams: 100, unit_label: '100 g', kcal: 300, carbs: 30, protein: 20, fat: 10 }],
          tags: [],
          updated_at: now,
          deleted_at: null,
        },
        {
          id: 'tpl:colazione-test',
          name: 'Colazione Rapida',
          default_slot: 'colazione',
          items: [
            { food_id: null, name: 'Avena Test', grams: 50, unit_label: '50 g', kcal: 190, carbs: 30, protein: 6, fat: 4, sat_fat: 0.7, salt: 0.01, tags: [] },
            { food_id: null, name: 'Toast Test', grams: 100, unit_label: '2 fette', kcal: 400, carbs: 40, protein: 20, fat: 16, sat_fat: 4, salt: 1.5, tags: ['salato'] },
          ],
          tags: [],
          updated_at: now,
          deleted_at: null,
        },
      ],
    };

    await click(session, '[data-testid="open-settings"]');
    await waitFor(session, `document.querySelector('[data-testid="settings-toggle-io"]')`);

    // Verify Settings sections are collapsed by default & zero <44px targets
    const smallSettings = await getSmallTargets(session, '.drawer');
    assert.deepEqual(smallSettings, [], `found <44px targets on Settings: ${JSON.stringify(smallSettings)}`);

    const tplToggleExpanded = await evaluate(
      session,
      `return document.querySelector('[data-testid="settings-toggle-templates"]')?.getAttribute('aria-expanded');`
    );
    assert.equal(tplToggleExpanded, 'false', 'Pasti salvati should be collapsed by default in Settings');

    await click(session, '[data-testid="settings-toggle-io"]');
    await waitFor(session, `document.querySelector('[data-testid="import-json-textarea"]')`);
    await setInputValue(session, '[data-testid="import-json-textarea"]', JSON.stringify(profilePayload));
    await click(session, '[data-testid="import-json-btn"]');
    await waitFor(session, `document.querySelector('[data-testid="import-result"]')`);

    // Expand Pasti salvati -> expand template -> log at 1/2x scale directly from Settings drawer
    await click(session, '[data-testid="settings-toggle-templates"]');
    await waitFor(session, `document.querySelector('[data-testid="settings-tpl-tpl:colazione-test"]')`);
    await click(session, '[data-testid="settings-tpl-tpl:colazione-test"]');
    await waitFor(session, `document.querySelector('[data-testid="tpl-half-tpl:colazione-test"]')`);
    await click(session, '[data-testid="tpl-half-tpl:colazione-test"]');

    await waitFor(session, `document.querySelector('select[data-testid="profile-select"]')`, {
      label: 'native profile select visible with >=2 profiles',
    });

    // Switch Day Profile cleanly via native <select> with zero horizontal overflow
    const profileSwitch = await evaluate(
      session,
      `const sel = document.querySelector('select[data-testid="profile-select"]');
       sel.value = 'prof:sport';
       sel.dispatchEvent(new Event('change', { bubbles: true }));
       return { val: sel.value, overflow: document.documentElement.scrollWidth > window.innerWidth };`
    );
    assert.equal(profileSwitch.val, 'prof:sport');
    assert.equal(profileSwitch.overflow, false, 'header must not cause horizontal overflow');

    // HUD extra panel (Sat/Sale, stretch, tags) is hidden by default until tapped
    const tagHiddenBeforeTap = await evaluate(
      session,
      `return document.querySelector('[data-testid="tag-badge-salato"]') === null;`
    );
    assert.equal(tagHiddenBeforeTap, true, 'tag badges and Sat/Sale must stay hidden until HUD card is tapped');
    await click(session, '[data-testid="hud-card"]');
    await waitFor(session, `document.querySelector('[data-testid="tag-badge-salato"]')`, {
      label: 'tag badge visible after expanding HUD card',
    });
    const tagBadgeText = await evaluate(
      session,
      `return document.querySelector('[data-testid="tag-badge-salato"]')?.textContent || '';`
    );
    assert.ok(tagBadgeText.includes('1/1'), `expected tag badge 1/1, got "${tagBadgeText}"`);

    // Expand Breakfast card first (collapsed by default)
    await waitFor(session, `document.querySelector('[data-testid="slot-toggle-breakfast"]')`);
    await click(session, '[data-testid="slot-toggle-breakfast"]');

    // Verify multi-item template collapsed into template-group, expands, dedupes unit_label, and clears on 1/2x
    await waitFor(session, `document.querySelector('[data-testid="template-group-tpl:colazione-test"]')`, {
      label: 'grouped template row on Oggi',
    });
    await click(session, '[data-testid="template-group-tpl:colazione-test"]');
    await waitFor(session, `document.querySelector('[data-testid="delete-template-group-tpl:colazione-test"]')`);
    const groupText = await evaluate(
      session,
      `return document.querySelector('[data-testid="slot-breakfast"]')?.textContent || '';`
    );
    assert.ok(!groupText.includes('50 g'), `unit_label should be cleared on 1/2x scale, got: ${groupText}`);
    assert.ok(!groupText.includes('2 fette'), `unscaled unit_label should be cleared on 1/2x scale, got: ${groupText}`);
    assert.ok(!groupText.includes('25g · 50'), `must never render duplicate unscaled unit_label`);

    // Test 1-tap Delete meal removes both child entries of the template group
    await click(session, '[data-testid="delete-template-group-tpl:colazione-test"]');
    await waitFor(
      session,
      `!document.querySelector('[data-testid="template-group-tpl:colazione-test"]')`,
      { label: 'template group deleted in 1 tap' }
    );

    // Check idle Omnibox: Frequent has BOTH templates and personal foods + Meals tab has natural numeric sort (1, 2, 10)
    await click(session, '[data-testid="open-omnibox"]');
    await waitFor(session, `document.querySelector('[data-testid="frequenti-list"]')`);
    const freqCheck = await evaluate(
      session,
      `const freq = document.querySelector('[data-testid="frequenti-list"]');
       const freqTpls = freq.querySelectorAll('[data-testid^="template-row-"]').length;
       const freqFoods = freq.querySelectorAll('[data-testid^="food-row-"]').length;
       return { freqTpls, freqFoods };`
    );
    assert.ok(freqCheck.freqTpls >= 1, `expected >=1 template in Frequent, got ${freqCheck.freqTpls}`);
    assert.ok(freqCheck.freqFoods >= 1, `expected >=1 personal food in Frequent, got ${freqCheck.freqFoods}`);

    await evaluate(
      session,
      `const tab = [...document.querySelectorAll('[role="tab"]')].find(el => el.textContent.trim() === 'Meals');
       if (tab) tab.click();`
    );
    await waitFor(session, `document.querySelectorAll('[data-testid^="template-row-"]').length === 4`);
    const tplNames = await evaluate(
      session,
      `return [...document.querySelectorAll('[data-testid^="template-row-"] .result-name')].map(el => el.textContent.trim());`
    );
    const idx1 = tplNames.findIndex((n) => n.startsWith('1 ·'));
    const idx2 = tplNames.findIndex((n) => n.startsWith('2 ·'));
    const idx10 = tplNames.findIndex((n) => n.startsWith('10 ·'));
    assert.ok(idx1 >= 0 && idx2 > idx1 && idx10 > idx2, `expected natural numeric sort 1, 2, 10, got ${JSON.stringify(tplNames)}`);
    await click(session, '[data-testid="sheet-close-btn"]');

    // Re-log Colazione Rapida 1x in Breakfast so count check in step 7 matches, verifying 1x formatUnitLabel dedupe ("50g · 50 g" never rendered)
    await click(session, '[data-testid="open-omnibox"]');
    await waitFor(session, `document.querySelector('[data-testid="add-template-tpl:colazione-test"]')`);
    await evaluate(
      session,
      `const r = [...document.querySelectorAll('[role="radio"]')].find(el => el.getAttribute('data-slot') === 'breakfast');
       if (r) r.click();`
    );
    await waitFor(session, `document.querySelector('[data-testid="add-template-tpl:colazione-test"]')`);
    await click(session, '[data-testid="add-template-tpl:colazione-test"]');
    await click(session, '[data-testid="sheet-close-btn"]');
    await waitFor(session, `document.querySelector('[data-testid="slot-breakfast"] [data-testid="template-group-tpl:colazione-test"]')`);
    await click(session, '[data-testid="slot-breakfast"] [data-testid="template-group-tpl:colazione-test"]');
    await waitFor(session, `document.querySelector('[data-testid="slot-breakfast"] [data-testid="delete-template-group-tpl:colazione-test"]')`);
    const col1xText = await evaluate(session, `return document.querySelector('[data-testid="slot-breakfast"]')?.textContent || '';`);
    assert.ok(!col1xText.includes('50g · 50 g'), `formatUnitLabel must dedupe 50g · 50 g, got: ${col1xText}`);
    assert.ok(col1xText.includes('2 fette'), `1x non-duplicate unit_label should be preserved, got: ${col1xText}`);

    // Verify clean JSON export
    await click(session, '[data-testid="open-settings"]');
    await waitFor(session, `document.querySelector('[data-testid="settings-toggle-io"]')`);
    await click(session, '[data-testid="settings-toggle-io"]');
    await waitFor(session, `document.querySelector('[data-testid="export-json-btn"]')`);
    await click(session, '[data-testid="export-json-btn"]');
    const exported = await evaluate(session, `return window.__calDebug?.exportLast || null;`);
    assert.equal(exported?.version, 1);
    assert.equal(exported?.profiles?.length, 2);
    assert.equal(exported?.templates?.length, 4);
    await click(session, '[data-testid="settings-close-btn"]');

    // Verify coalescing of duplicate 0g-protein entries + no "0P" printed
    await click(session, '[data-testid="open-omnibox"]');
    await waitFor(session, `document.querySelector('[data-testid="omnibox-input"]')`);
    await evaluate(
      session,
      `const r = [...document.querySelectorAll('[role="radio"]')].find(el => el.getAttribute('data-slot') === 'snacks');
       if (r) r.click();`
    );
    await setInputValue(session, '[data-testid="omnibox-input"]', '5 olive oil');
    await waitFor(session, `document.querySelector('[data-testid="add-food-base:olio-extravergine-d-oliva"]')`);
    await click(session, '[data-testid="add-food-base:olio-extravergine-d-oliva"]');
    await waitFor(session, `document.querySelector('[data-testid="inline-added-toast"]')`);
    await click(session, '[data-testid="add-food-base:olio-extravergine-d-oliva"]');
    await click(session, '[data-testid="sheet-close-btn"]');

    await waitFor(session, `document.querySelector('[data-testid="slot-toggle-snacks"]')`);
    await click(session, '[data-testid="slot-toggle-snacks"]');
    await waitFor(session, `document.querySelector('[data-testid="slot-snacks"] [data-testid="dup-row"]')`, {
      label: 'identical duplicate oil entries coalesced into 1 dup-row',
    });
    const oilDupText = await evaluate(
      session,
      `return document.querySelector('[data-testid="slot-snacks"] [data-testid="dup-row"]')?.textContent || '';`
    );
    assert.ok(oilDupText.includes('2×'), `expected coalesced 2× badge, got: ${oilDupText}`);
    assert.ok(!/\b0P\b/.test(oilDupText), `must never print 0P on zero-protein foods, got: ${oilDupText}`);
    // Collapse Snacks back down for clean state before step 7
    await click(session, '[data-testid="slot-toggle-snacks"]');

    // 7. Simulate CF Access session expiry (401 on sync) -> non-blocking sync pill in sync strip
    await evaluate(
      session,
      `const origFetch = window.fetch.bind(window);
       window.fetch = (input, init) => {
         const u = typeof input === 'string' ? input : input?.url || '';
         if (u.includes('/api/sync')) {
           return Promise.resolve(new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: { 'content-type': 'application/json' } }));
         }
         return origFetch(input, init);
       };`
    );
    await click(session, '[data-testid="open-omnibox"]');
    await waitFor(session, `document.querySelector('[data-testid="open-quick-add"]')`);
    await click(session, '[data-testid="open-quick-add"]');
    await setInputValue(session, '[data-testid="omnibox-input"]', '+200 10p');
    await waitFor(session, `document.querySelector('[data-testid="quick-add-commit"]')`);
    await click(session, '[data-testid="quick-add-commit"]');
    await click(session, '[data-testid="sheet-close-btn"]');

    await waitFor(session, `document.querySelector('[data-testid="sync-pill"]')`, {
      timeout: 5000,
      label: 'non-blocking sync-paused pill on 401',
    });

    const pillText = await evaluate(
      session,
      `return document.querySelector('[data-testid="sync-pill"]')?.textContent || '';`
    );
    assert.ok(pillText.includes('Needs sync'), `expected sync pill text, got "${pillText}"`);

    // Expand all collapsed populated meal cards (and any dup rows) to inspect live entry rows
    await evaluate(
      session,
      `for (const b of document.querySelectorAll('[data-testid^="slot-toggle-"][aria-expanded="false"]')) b.click();`
    );
    await evaluate(
      session,
      `for (const b of document.querySelectorAll('[data-testid="dup-row"][aria-expanded="false"]')) b.click();`
    );
    const finalEntries = await evaluate(session, `return document.querySelectorAll('[data-testid="entry-row"]').length;`);
    assert.ok(finalEntries >= 5, `expected >= 5 local entries preserved offline, got ${finalEntries}`);

    // 8. Verify offline survival for SAME user + clean wipe when DIFFERENT /api/me email signs in
    const offlineScript = await session.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        const origFetchOffline = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const u = typeof input === 'string' ? input : input?.url || '';
          if (u.includes('/api/me') || u.includes('/api/sync')) {
            return Promise.reject(new TypeError('offline'));
          }
          return origFetchOffline(input, init);
        };
      `,
    });
    await session.send('Page.navigate', { url: server.url });
    await waitFor(
      session,
      `document.querySelectorAll('[data-testid^="slot-toggle-"]').length >= 2`,
      { label: 'same-user meal cards preserved offline after reload' }
    );
    await evaluate(
      session,
      `for (const b of document.querySelectorAll('[data-testid^="slot-toggle-"][aria-expanded="false"]')) b.click();`
    );
    await waitFor(
      session,
      `document.querySelectorAll('[data-testid="entry-row"], [data-testid^="template-group-"]').length >= 4`,
      { label: 'same-user entries preserved offline after reload' }
    );
    await session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: offlineScript.identifier });

    const switchScript = await session.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        const origFetchSwitch = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const u = typeof input === 'string' ? input : input?.url || '';
          if (u.includes('/api/me')) {
            return Promise.resolve(new Response(JSON.stringify({ email: 'other@example.com', server_time: Date.now() }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }));
          }
          if (u.includes('/api/sync')) {
            return Promise.resolve(new Response(JSON.stringify({
              server_time: Date.now(),
              foods: [],
              entries: [],
              templates: [],
              profiles: [],
              day_meta: [],
              user_prefs: null,
            }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }));
          }
          return origFetchSwitch(input, init);
        };
      `,
    });
    await session.send('Page.navigate', { url: server.url });
    await waitFor(session, `window.__calDebug?.getSyncState()?.userEmail === 'other@example.com'`, {
      label: 'switched user email applied',
    });
    await waitFor(session, `document.querySelectorAll('[data-testid="entry-row"]').length === 0`, {
      label: 'previous user local entries cleared on user switch',
    });
    await session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: switchScript.identifier });

    // Re-sync page back onto real e2e@example.test session before steps 9-11
    await session.send('Page.navigate', { url: server.url });
    await waitFor(session, `window.__calDebug?.getSyncState()?.userEmail === 'e2e@example.test'`, {
      label: 'restored e2e@example.test session after user switch test',
    });

    // 9. History API back navigation: overlays step back cleanly without leaving '/' or orphan entries
    await evaluate(session, `window.history.replaceState({ calDepth: 0 }, ''); return window.history.state?.calDepth;`);

    // 9a. Oggi -> Omnibox -> LabelForm -> Back returns to Omnibox -> Back returns to Oggi (calDepth 0)
    await click(session, '[data-testid="open-omnibox"]');
    await waitFor(session, `document.querySelector('[data-testid="omnibox-input"]')`);
    await setInputValue(session, '[data-testid="omnibox-input"]', 'alimento-inesistente-xyz');
    await waitFor(session, `document.querySelector('[data-testid="open-label-form"]')`, {
      label: 'LabelForm trigger from Omnibox',
    });
    await click(session, '[data-testid="open-label-form"]');
    await waitFor(session, `document.querySelector('[data-testid="label-form"]')`, {
      label: 'LabelForm opened from Omnibox',
    });
    const navMid = await evaluate(
      session,
      `return { path: window.location.pathname, hash: window.location.hash, depth: window.history.state?.calDepth };`
    );
    assert.equal(navMid.path, '/');
    assert.equal(navMid.hash, '');
    assert.equal(navMid.depth, 2);

    await evaluate(session, `window.history.back(); return true;`);
    await waitFor(
      session,
      `!document.querySelector('[data-testid="label-form"]') && document.querySelector('[data-testid="omnibox-input"]')`,
      { label: 'Back from LabelForm returns to Omnibox' }
    );
    await evaluate(session, `window.history.back(); return true;`);
    await waitFor(
      session,
      `!document.querySelector('.sheet') && (window.history.state?.calDepth ?? 0) === 0`,
      { label: 'Back from Omnibox returns to Oggi at depth 0' }
    );

    // 9b. Oggi -> Settings -> Back closes Settings back to Oggi
    await click(session, '[data-testid="open-settings"]');
    await waitFor(session, `document.querySelector('[data-testid="settings-drawer"]')`);
    await evaluate(session, `window.history.back(); return true;`);
    await waitFor(
      session,
      `!document.querySelector('[data-testid="settings-drawer"]') && (window.history.state?.calDepth ?? 0) === 0`,
      { label: 'Back from Settings closes to Oggi at depth 0' }
    );

    // 9c. Oggi -> Omnibox -> UI close button unwinds history cleanly (no orphan entries)
    await click(session, '[data-testid="open-omnibox"]');
    await waitFor(session, `document.querySelector('[data-testid="omnibox-input"]')`);
    await click(session, '[data-testid="sheet-close-btn"]');
    await waitFor(
      session,
      `!document.querySelector('.sheet') && window.history.state?.calDepth === 0`,
      { label: 'Closing Omnibox via X unwinds calDepth to 0' }
    );

    // 10. Settings "Svuota cache e aggiorna" clears CacheStorage and reloads cleanly while keeping IndexedDB entries intact
    const seededEntriesBefore = await evaluate(
      session,
      `return new Promise((resolve) => {
         const req = indexedDB.open('cal-db');
         req.onsuccess = () => {
           const tx = req.result.transaction('entries', 'readonly');
           const g = tx.objectStore('entries').getAll();
           g.onsuccess = () => resolve((g.result || []).filter(e => !e.deleted_at).length);
         };
       });`
    );
    assert.ok(seededEntriesBefore === 0 || typeof seededEntriesBefore === 'number');
    // Log one quick entry so we assert IndexedDB survives cache clear verbatim
    await click(session, '[data-testid="open-omnibox"]');
    await waitFor(session, `document.querySelector('[data-testid="open-quick-add"]')`);
    await click(session, '[data-testid="open-quick-add"]');
    await setInputValue(session, '[data-testid="omnibox-input"]', '+123 12p cachecheck');
    await waitFor(session, `document.querySelector('[data-testid="quick-add-commit"]')`);
    await click(session, '[data-testid="quick-add-commit"]');
    await click(session, '[data-testid="sheet-close-btn"]');
    await waitFor(session, `!document.querySelector('.sheet') && (window.history.state?.calDepth ?? 0) === 0`);

    await evaluate(
      session,
      `const c = await caches.open('cal-stale-test');
       await c.put('/stale-check', new Response('stale'));
       return true;`
    );
    await click(session, '[data-testid="open-settings"]');
    await waitFor(session, `document.querySelector('[data-testid="clear-cache-btn"]')`);
    const clearBtnHeight = await evaluate(
      session,
      `return document.querySelector('[data-testid="clear-cache-btn"]').getBoundingClientRect().height;`
    );
    assert.ok(clearBtnHeight >= 43.5, `clear-cache-btn must be >=44px tall, got ${clearBtnHeight}`);

    await evaluate(session, `window.__calBeforeClear = true; return true;`);
    await click(session, '[data-testid="clear-cache-btn"]');
    await waitFor(
      session,
      `!window.__calBeforeClear && !document.querySelector('[data-testid="settings-drawer"]') && document.querySelector('[data-testid="open-omnibox"]') && window.location.search === ''`,
      { timeout: 8000, label: 'reloaded and normalized URL after cache clear' }
    );
    const afterCacheClear = await evaluate(
      session,
      `const keys = await caches.keys();
       const staleGone = !keys.includes('cal-stale-test');
       const entriesKept = await new Promise((resolve) => {
         const req = indexedDB.open('cal-db');
         req.onsuccess = () => {
           const tx = req.result.transaction('entries', 'readonly');
           const g = tx.objectStore('entries').getAll();
           g.onsuccess = () => resolve((g.result || []).some(e => !e.deleted_at && e.name && e.name.includes('cachecheck')));
         };
       });
       return { staleGone, entriesKept };`
    );
    assert.equal(afterCacheClear.staleGone, true, 'expected stale CacheStorage entry to be cleared');
    assert.equal(afterCacheClear.entriesKept, true, 'expected IndexedDB entries to survive cache clear intact');

    // 11. Settings -> Chiavi API create/revoke (>=44px) + visibilitychange pulls agent-logged entry onto Oggi
    await click(session, '[data-testid="open-settings"]');
    await waitFor(session, `document.querySelector('[data-testid="settings-toggle-keys"]')`);
    await click(session, '[data-testid="settings-toggle-keys"]');
    await waitFor(session, `document.querySelector('[data-testid="create-api-key-btn"]')`);
    const createKeyHeight = await evaluate(
      session,
      `return document.querySelector('[data-testid="create-api-key-btn"]').getBoundingClientRect().height;`
    );
    assert.ok(createKeyHeight >= 43.5, `create-api-key-btn must be >=44px tall, got ${createKeyHeight}`);

    await setInputValue(session, '[data-testid="api-key-label-input"]', 'E2E Agent');
    await click(session, '[data-testid="create-api-key-btn"]');
    await waitFor(session, `document.querySelector('[data-testid="new-api-key-value"]')`);
    const mintedToken = await evaluate(
      session,
      `return document.querySelector('[data-testid="new-api-key-value"]').value;`
    );
    assert.match(mintedToken, /^cal_/);
    await click(session, '[data-testid="settings-close-btn"]');

    // Log an entry via /api/agent/log using the minted key, then trigger visibilitychange (after >15s clock advance)
    const agentLogRes = await evaluate(
      session,
      `const r = await fetch('/api/agent/log', {
         method: 'POST',
         headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ${mintedToken}' },
         body: JSON.stringify({ slot: 'dinner', items: [{ name: 'AgentVisibilityDish', kcal: 333, protein: 28, carbs: 30, fat: 11 }] })
       });
       return r.status;`
    );
    assert.equal(agentLogRes, 201);

    await evaluate(
      session,
      `const realNow = Date.now.bind(Date);
       Date.now = () => realNow() + 20000;
       Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
       document.dispatchEvent(new Event('visibilitychange'));
       return true;`
    );
    await waitFor(
      session,
      `document.querySelector('[data-testid="slot-dinner"]')?.textContent?.includes('AgentVisibilityDish')`,
      { timeout: 5000, label: 'visibilitychange pulled agent-logged entry onto Oggi' }
    );

    // Revoke the key inside Settings
    await click(session, '[data-testid="open-settings"]');
    await waitFor(session, `document.querySelector('[data-testid="settings-toggle-keys"]')`);
    await click(session, '[data-testid="settings-toggle-keys"]');
    await waitFor(session, `document.querySelector('[data-testid^="revoke-key-"]')`);
    await click(session, '[data-testid^="revoke-key-"]');
    await waitFor(session, `!document.querySelector('[data-testid^="revoke-key-"]')`, {
      label: 'API key revoked in Settings UI',
    });

    // 12. Live en <-> it language switch in Settings -> Appearance + legacy IT slot ProfileExport
    // Track base-foods-*.json fetches via Performance API / fetch wrapper
    await evaluate(
      session,
      `window.__baseFoodsFetches = [];
       const origFetchI18n = window.fetch.bind(window);
       window.fetch = (input, init) => {
         const u = typeof input === 'string' ? input : input?.url || '';
         if (u.includes('/data/base-foods-')) window.__baseFoodsFetches.push(u);
         return origFetchI18n(input, init);
       };
       return true;`
    );

    // Import a fresh legacy Italian-slot ProfileExport (colazione + pranzo)
    const legacyNow = Date.now();
    const legacyProfile = {
      version: 1,
      exported_at: legacyNow,
      profiles: [{ id: 'prof:legacy', name: 'Legacy', kcal: 2100, protein: 130, carbs: 220, fat: 70, sort_order: 0, updated_at: legacyNow, deleted_at: null }],
      foods: [],
      tags: [],
      templates: [
        {
          id: 'tpl:legacy-colazione',
          name: 'LegacyColazione',
          default_slot: 'colazione',
          items: [{ food_id: null, name: 'Latte Legacy', grams: 200, unit_label: '200 ml', kcal: 92, carbs: 9.8, protein: 6.6, fat: 3 }],
          tags: [],
          updated_at: legacyNow,
          deleted_at: null,
        },
        {
          id: 'tpl:legacy-pranzo',
          name: 'LegacyPranzo',
          default_slot: 'pranzo',
          items: [{ food_id: null, name: 'Riso Legacy', grams: 100, unit_label: '100 g', kcal: 350, carbs: 78, protein: 7, fat: 0.6 }],
          tags: [],
          updated_at: legacyNow,
          deleted_at: null,
        },
      ],
    };
    await click(session, '[data-testid="settings-toggle-io"]');
    await waitFor(session, `document.querySelector('[data-testid="import-json-textarea"]')`);
    await setInputValue(session, '[data-testid="import-json-textarea"]', JSON.stringify(legacyProfile));
    await click(session, '[data-testid="import-json-btn"]');
    await waitFor(session, `document.querySelector('[data-testid="import-result"]')`);

    // Log the legacy colazione & pranzo templates in EN mode -> must land under canonical breakfast & lunch slots
    await click(session, '[data-testid="settings-toggle-templates"]');
    await waitFor(session, `document.querySelector('[data-testid="settings-tpl-tpl:legacy-colazione"]')`);
    await click(session, '[data-testid="settings-tpl-tpl:legacy-colazione"]');
    await waitFor(session, `document.querySelector('[data-testid="tpl-1x-tpl:legacy-colazione"], [data-testid="tpl-full-tpl:legacy-colazione"], [data-testid="tpl-half-tpl:legacy-colazione"]')`);
    await evaluate(
      session,
      `const b = document.querySelector('[data-testid="tpl-1x-tpl:legacy-colazione"]')
         || document.querySelector('[data-testid="tpl-full-tpl:legacy-colazione"]')
         || document.querySelector('[data-testid="tpl-half-tpl:legacy-colazione"]');
       if (b) b.click();`
    );

    // Logging a template from Settings closes the drawer back to Oggi; reopen Settings to toggle language
    await waitFor(session, `document.querySelector('[data-testid="open-settings"]')`);
    await evaluate(
      session,
      `if (!document.querySelector('[data-testid="settings-drawer"]')) document.querySelector('[data-testid="open-settings"]').click();`
    );

    // Switch live EN -> IT in Settings -> Appearance
    await waitFor(session, `document.querySelector('[data-testid="lang-it"]')`);
    await click(session, '[data-testid="lang-it"]');
    await waitFor(session, `document.documentElement.lang === 'it'`, {
      label: 'documentElement.lang updated to it',
    });
    await waitFor(
      session,
      `window.__baseFoodsFetches.some(u => u.includes('/data/base-foods-it.json'))`,
      { label: 'base-foods-it.json fetched after switch to it' }
    );
    await click(session, '[data-testid="settings-close-btn"]');

    // Expand breakfast if collapsed so the logged legacy entry ('Latte Legacy') is visible regardless of clock-hour default slot
    await evaluate(
      session,
      `const t = document.querySelector('[data-testid="slot-toggle-breakfast"]');
       if (t && t.getAttribute('aria-expanded') !== 'true') t.click();`
    );
    await waitFor(
      session,
      `document.querySelector('[data-testid="slot-breakfast"]')?.textContent.includes('Latte Legacy')`,
      { label: 'Latte Legacy visible in expanded slot-breakfast (IT)' }
    );

    // Verify Italian slots, HUD, and legacy colazione entry rendered under canonical slot-breakfast
    const itSnapshot = await evaluate(
      session,
      `return {
         lang: document.documentElement.lang,
         hudText: document.querySelector('[data-testid="hud-card"]')?.textContent || '',
         breakfastText: document.querySelector('[data-testid="slot-breakfast"]')?.textContent || '',
         lunchText: document.querySelector('[data-testid="slot-lunch"]')?.textContent || '',
         dinnerText: document.querySelector('[data-testid="slot-dinner"]')?.textContent || '',
         snacksText: document.querySelector('[data-testid="slot-snacks"]')?.textContent || '',
       };`
    );
    assert.equal(itSnapshot.lang, 'it');
    assert.ok(itSnapshot.hudText.includes('Proteine') || itSnapshot.hudText.includes('Calorie'), `expected IT HUD, got: ${itSnapshot.hudText}`);
    assert.ok(itSnapshot.breakfastText.includes('Colazione'), `expected IT Breakfast label, got: ${itSnapshot.breakfastText}`);
    assert.ok(itSnapshot.breakfastText.includes('Latte Legacy'), `expected legacy colazione entry in slot-breakfast, got: ${itSnapshot.breakfastText}`);
    assert.ok(itSnapshot.lunchText.includes('Pranzo'), `expected IT Lunch label, got: ${itSnapshot.lunchText}`);
    assert.ok(itSnapshot.dinnerText.includes('Cena'), `expected IT Dinner label, got: ${itSnapshot.dinnerText}`);
    assert.ok(itSnapshot.snacksText.includes('Spuntini'), `expected IT Snacks label, got: ${itSnapshot.snacksText}`);

    // Verify cooked guardrail and EU label form render in IT
    await click(session, '[data-testid="open-omnibox"]');
    await waitFor(session, `document.querySelector('[data-testid="omnibox-input"]')`);
    await setInputValue(session, '[data-testid="omnibox-input"]', '250 pasta');
    await waitFor(session, `document.querySelector('[data-testid="cooked-guardrail"]')`);
    const itGuard = await evaluate(session, `return document.querySelector('[data-testid="cooked-guardrail"]')?.textContent || '';`);
    assert.ok(/crudo|cotto|peso/i.test(itGuard), `expected IT cooked guardrail text, got: ${itGuard}`);

    await setInputValue(session, '[data-testid="omnibox-input"]', 'nessun-alimento-it-xyz');
    await waitFor(session, `document.querySelector('[data-testid="open-label-form"]')`);
    await click(session, '[data-testid="open-label-form"]');
    await waitFor(session, `document.querySelector('[data-testid="label-form"]')`);
    const itLabelText = await evaluate(session, `return document.querySelector('[data-testid="label-form"]')?.textContent || '';`);
    assert.ok(/Grassi|Proteine|Carboidrati|Energia/i.test(itLabelText), `expected IT EU label form text, got: ${itLabelText}`);
    await click(session, '[data-testid="sheet-close-btn"]');

    // Switch live IT -> EN in Settings -> Appearance
    await click(session, '[data-testid="open-settings"]');
    await waitFor(session, `document.querySelector('[data-testid="lang-en"]')`);
    await click(session, '[data-testid="lang-en"]');
    await waitFor(session, `document.documentElement.lang === 'en'`, {
      label: 'documentElement.lang switched back to en',
    });
    await waitFor(
      session,
      `window.__baseFoodsFetches.some(u => u.includes('/data/base-foods-en.json'))`,
      { label: 'base-foods-en.json fetched after switch back to en' }
    );
    await click(session, '[data-testid="settings-close-btn"]');

    // Ensure breakfast is expanded so the logged legacy entry ('Latte Legacy') is visible regardless of clock-hour default slot
    await evaluate(
      session,
      `const t = document.querySelector('[data-testid="slot-toggle-breakfast"]');
       if (t && t.getAttribute('aria-expanded') !== 'true') t.click();`
    );
    await waitFor(
      session,
      `document.querySelector('[data-testid="slot-breakfast"]')?.textContent.includes('Latte Legacy')`,
      { label: 'Latte Legacy visible in expanded slot-breakfast (EN)' }
    );

    // Verify EN slots, HUD, legacy entry still under canonical slot-breakfast, cooked guardrail, and EU label form
    const enSnapshot = await evaluate(
      session,
      `return {
         lang: document.documentElement.lang,
         hudText: document.querySelector('[data-testid="hud-card"]')?.textContent || '',
         breakfastText: document.querySelector('[data-testid="slot-breakfast"]')?.textContent || '',
         lunchText: document.querySelector('[data-testid="slot-lunch"]')?.textContent || '',
         dinnerText: document.querySelector('[data-testid="slot-dinner"]')?.textContent || '',
         snacksText: document.querySelector('[data-testid="slot-snacks"]')?.textContent || '',
       };`
    );
    assert.equal(enSnapshot.lang, 'en');
    assert.ok(enSnapshot.hudText.includes('Protein') || enSnapshot.hudText.includes('Calories'), `expected EN HUD, got: ${enSnapshot.hudText}`);
    assert.ok(enSnapshot.breakfastText.includes('Breakfast'), `expected EN Breakfast label, got: ${enSnapshot.breakfastText}`);
    assert.ok(enSnapshot.breakfastText.includes('Latte Legacy'), `expected legacy colazione entry in slot-breakfast (EN), got: ${enSnapshot.breakfastText}`);
    assert.ok(enSnapshot.lunchText.includes('Lunch'), `expected EN Lunch label, got: ${enSnapshot.lunchText}`);
    assert.ok(enSnapshot.dinnerText.includes('Dinner'), `expected EN Dinner label, got: ${enSnapshot.dinnerText}`);
    assert.ok(enSnapshot.snacksText.includes('Snacks'), `expected EN Snacks label, got: ${enSnapshot.snacksText}`);

    await click(session, '[data-testid="open-omnibox"]');
    await waitFor(session, `document.querySelector('[data-testid="omnibox-input"]')`);
    await setInputValue(session, '[data-testid="omnibox-input"]', '250 pasta');
    await waitFor(session, `document.querySelector('[data-testid="cooked-guardrail"]')`);
    const enGuard = await evaluate(session, `return document.querySelector('[data-testid="cooked-guardrail"]')?.textContent || '';`);
    assert.ok(/dry|cooked|weight/i.test(enGuard), `expected EN cooked guardrail text, got: ${enGuard}`);

    await setInputValue(session, '[data-testid="omnibox-input"]', 'no-such-food-en-xyz');
    await waitFor(session, `document.querySelector('[data-testid="open-label-form"]')`);
    await click(session, '[data-testid="open-label-form"]');
    await waitFor(session, `document.querySelector('[data-testid="label-form"]')`);
    const enLabelText = await evaluate(session, `return document.querySelector('[data-testid="label-form"]')?.textContent || '';`);
    assert.ok(/Fat|Protein|Carbs|Energy/i.test(enLabelText), `expected EN EU label form text, got: ${enLabelText}`);
    await click(session, '[data-testid="sheet-close-btn"]');

    // 10. Progress drawer (7d / 30d balance, SVG bars, weekly rollup, jump-to-day, history.back())
    const todayLocal = await evaluate(
      session,
      `const d = new Date();
       return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');`
    );
    const shiftLocal = (dayStr, delta) => {
      const [y, m, d] = dayStr.split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d + delta));
      return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
    };
    const nowSync = Date.now() + 10000;
    const d0 = todayLocal;
    const d1 = shiftLocal(todayLocal, -1);
    const d2 = shiftLocal(todayLocal, -2);
    const d10 = shiftLocal(todayLocal, -10);
    const seedRes = await fetch(`${server.url}api/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        profiles: [
          { id: 'prof:rest', name: 'Rest', kcal: 2000, protein: 130, carbs: 210, fat: 70, sort_order: 0, updated_at: nowSync, deleted_at: null },
          { id: 'prof:train', name: 'Training', kcal: 2400, protein: 140, carbs: 290, fat: 75, sort_order: 1, updated_at: nowSync, deleted_at: null },
        ],
        day_meta: [
          { day: d0, profile_id: 'prof:rest', updated_at: nowSync },
          { day: d1, profile_id: 'prof:train', updated_at: nowSync },
          { day: d10, profile_id: 'prof:train', updated_at: nowSync },
        ],
        entries: [
          { id: 'ent:p-d1', day: d1, slot: 'lunch', food_id: null, name: 'Chicken Bowl', grams: 400, unit_label: null, kcal: 2200, carbs: 250, protein: 150, fat: 65, sat_fat: 14, salt: 3.2, tags: [], template_id: null, updated_at: nowSync, deleted_at: null },
          { id: 'ent:p-d2', day: d2, slot: 'dinner', food_id: null, name: 'Pasta Plate', grams: 350, unit_label: null, kcal: 1900, carbs: 210, protein: 120, fat: 60, sat_fat: 12, salt: 2.8, tags: [], template_id: null, updated_at: nowSync, deleted_at: null },
          { id: 'ent:p-d10', day: d10, slot: 'lunch', food_id: null, name: 'Rice Bowl', grams: 450, unit_label: null, kcal: 2500, carbs: 300, protein: 145, fat: 72, sat_fat: 15, salt: 3.5, tags: [], template_id: null, updated_at: nowSync, deleted_at: null },
        ],
      }),
    });
    assert.equal(seedRes.status, 200, `sync seed failed: ${seedRes.status}`);
    await session.send('Page.navigate', { url: server.url });
    await waitFor(session, `document.querySelector('[data-testid="open-progress"]')`, { label: 'app reloaded with seeded progress data' });
    await waitFor(
      session,
      `document.querySelector('[data-testid="profile-select"]')?.textContent?.includes('Training')`,
      { label: 'Training profile synced into app state' }
    );

    // Check header chart button hit target is >=44px
    const smallOggiWithProgress = await getSmallTargets(session, '.app-shell');
    assert.deepEqual(smallOggiWithProgress, [], `found <44px targets on Oggi: ${JSON.stringify(smallOggiWithProgress)}`);

    // Open Progress drawer
    await click(session, '[data-testid="open-progress"]');
    await waitFor(session, `document.querySelector('[data-testid="progress-drawer"]')`, { label: 'progress drawer opened' });
    await waitFor(session, `document.querySelector('[data-testid="progress-balance-card"]')`, { label: 'progress balance card rendered' });

    const smallProgress7 = await getSmallTargets(session, '[data-testid="progress-drawer"]');
    assert.deepEqual(smallProgress7, [], `found <44px targets in Progress 7d: ${JSON.stringify(smallProgress7)}`);

    const barCount7 = await evaluate(session, `return document.querySelectorAll('[data-testid^="chart-bar-"]').length;`);
    assert.equal(barCount7, 7, `expected 7 bars in 7d mode, got ${barCount7}`);

    // Tap metric toggle -> Protein
    await click(session, '[data-testid="metric-protein"]');
    await waitFor(session, `document.querySelector('[data-testid="metric-protein"]').getAttribute('aria-checked') === 'true'`);

    // Tap bar for d1 -> detail banner + Open -> jumps Oggi to d1
    // (SVG <g> elements don't implement HTMLElement.prototype.click(), so dispatch MouseEvent)
    await evaluate(
      session,
      `const bar = document.querySelector('[data-testid="chart-bar-${d1}"]');
       if (!bar) throw new Error('chart-bar-${d1} not found');
       bar.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
       return true;`
    );
    await waitFor(session, `document.querySelector('[data-testid="progress-detail-banner"]')`);
    const bannerText = await evaluate(session, `return document.querySelector('[data-testid="progress-detail-banner"]')?.textContent || '';`);
    assert.ok(bannerText.includes('Training'), `expected Training profile in banner, got: ${bannerText}`);
    await click(session, '[data-testid="progress-open-day"]');
    await waitFor(session, `!document.querySelector('[data-testid="progress-drawer"]')`, { label: 'progress closed after jumping to day' });
    const jumpedDateLabel = await evaluate(session, `return document.querySelector('.date-label')?.textContent || '';`);
    assert.equal(jumpedDateLabel.trim(), 'Yesterday', `expected Oggi to jump to Yesterday (${d1}), got: ${jumpedDateLabel}`);

    // Reopen Progress (now anchored at Yesterday), switch to 30d, verify 30 bars & weekly rollup
    await click(session, '[data-testid="open-progress"]');
    await waitFor(session, `document.querySelector('[data-testid="progress-drawer"]')`);
    await click(session, '[data-testid="period-30"]');
    await waitFor(session, `document.querySelector('[data-testid="progress-weeks-list"]')`);
    const barCount30 = await evaluate(session, `return document.querySelectorAll('[data-testid^="chart-bar-"]').length;`);
    assert.equal(barCount30, 30, `expected 30 bars in 30d mode, got ${barCount30}`);
    const smallProgress30 = await getSmallTargets(session, '[data-testid="progress-drawer"]');
    assert.deepEqual(smallProgress30, [], `found <44px targets in Progress 30d: ${JSON.stringify(smallProgress30)}`);

    // Expand first week row containing d10 and verify day row appears
    const weekBtnCount = await evaluate(session, `return document.querySelectorAll('[data-testid^="progress-week-"]').length;`);
    assert.ok(weekBtnCount >= 4, `expected >=4 weekly rollup rows in 30d mode, got ${weekBtnCount}`);
    await click(session, '[data-testid^="progress-week-"]');
    await waitFor(session, `document.querySelectorAll('.progress-week-days .progress-day-row').length > 0`);

    // Android Back (history.back()) closes Progress cleanly
    await evaluate(session, `window.history.back(); return true;`);
    await waitFor(session, `!document.querySelector('[data-testid="progress-drawer"]')`, { label: 'history.back() closed Progress drawer' });

    assert.equal(pageErrors.length, 0, `unexpected page errors: ${pageErrors.join(' | ')}`);
    assert.equal(consoleErrors.length, 0, `unexpected console errors: ${consoleErrors.join(' | ')}`);
  } finally {
    await chrome.close();
    await server.close();
  }
});
