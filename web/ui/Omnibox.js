// Omnibox view inside bottom sheet.
// 0ms local search, quick-add parser (+450 35p), dry/cooked guardrail,
// idle 3-way segmented filter (All | Meals | Yours) + quiet +kcal chip,
// mixed Frequent (frecency + default_slot templates AND personal foods),
// hairline rows with a single 44x44 tonal '+' button per row.

import { html, useState, useEffect, useRef, useMemo } from '../vendor/preact.mjs';
import { MEAL_SLOTS, SLOT_ALIASES, computeMacrosForGrams, formatUnitLabel, normalizeSlot, round0 } from '/core/schema.js';
import { parseOmniboxInput, resolveGrams } from '/core/parser.js';
import { searchFoods, checkCookedGuardrail } from '/core/search.js';
import { DEFAULT_LOCALE, formatItemCount, t } from '../i18n/index.js';
import { formatFoodDisplayName, slotLabel } from './Oggi.js';
import { IconAlert, IconBarcode, IconBolt, IconChevronRight, IconPlus, IconSearch } from './icons.js';

function naturalSort(a, b, locale) {
  return String(a || '').localeCompare(String(b || ''), locale, { numeric: true, sensitivity: 'base' });
}

function defaultGramsForFood(food, parsed) {
  if (parsed && parsed.mode === 'search' && parsed.amount != null) {
    const resolved = resolveGrams(food, parsed.amount, parsed.unit, parsed.servingLabel);
    if (resolved && resolved.grams > 0) return resolved;
  }
  if (food.last_grams && food.last_grams > 0) {
    return { grams: food.last_grams, unit_label: null };
  }
  if (Array.isArray(food.servings) && food.servings.length > 0) {
    const s = food.servings[0];
    return { grams: s.grams, unit_label: s.label };
  }
  return { grams: 100, unit_label: null };
}

function buildTemplateStats(allEntries = []) {
  const cutoff = Date.now() - 30 * 86400000;
  const stats = new Map();
  for (const e of allEntries) {
    if (!e || e.deleted_at != null || !e.template_id) continue;
    const ts = e.updated_at || 0;
    const prev = stats.get(e.template_id) || { count: 0, lastAt: 0, days: new Set() };
    if (ts >= cutoff) {
      prev.days.add(e.day);
      prev.count = prev.days.size;
    }
    if (ts > prev.lastAt) prev.lastAt = ts;
    stats.set(e.template_id, prev);
  }
  return stats;
}

function inferQuickAddSlot(query, fallbackSlot) {
  const tokens = String(query || '').toLowerCase().split(/\s+/);
  for (const tok of tokens) {
    if (Object.hasOwn(SLOT_ALIASES, tok)) return SLOT_ALIASES[tok];
  }
  return fallbackSlot;
}

export function Omnibox({
  slot,
  onSlotChange,
  initialQuery = '',
  autoFocus = true,
  personalFoods,
  baseFoods,
  templates,
  allEntries = [],
  locale = DEFAULT_LOCALE,
  onLogFood,
  onLogQuickAdd,
  onLogTemplate,
  onOpenScanner,
  onOpenLabelForm,
  onSearchOff,
  onUndoLast,
  lastAddedToast,
}) {
  const [query, setQuery] = useState(initialQuery);
  const [tab, setTab] = useState('all'); // 'all' | 'templates' | 'personal'
  const [expandedId, setExpandedId] = useState(null);
  const [expandedTplId, setExpandedTplId] = useState(null);
  const [customGrams, setCustomGrams] = useState('');
  const [customUnitLabel, setCustomUnitLabel] = useState('');
  const [offState, setOffState] = useState({ loading: false, results: [], error: null, searchedFor: '' });
  const inputRef = useRef(null);

  const prevInitialRef = useRef(initialQuery);
  useEffect(() => {
    if (prevInitialRef.current !== initialQuery) {
      prevInitialRef.current = initialQuery;
      setQuery(initialQuery);
    }
  }, [initialQuery]);

  useEffect(() => {
    if (!autoFocus) return undefined;
    const timer = setTimeout(() => inputRef.current?.focus(), 60);
    return () => clearTimeout(timer);
  }, [autoFocus]);

  const parsed = useMemo(() => parseOmniboxInput(query), [query]);
  const isIdle = query.trim() === '';
  const searchQ = parsed.mode === 'search' ? parsed.query : '';
  const fatAbbr = t(locale, 'settings.macro_f');

  const templateStats = useMemo(() => buildTemplateStats(allEntries), [allEntries]);

  const sortedTemplates = useMemo(
    () =>
      templates
        .filter((tpl) => tpl && !tpl.deleted_at)
        .slice()
        .sort((a, b) => naturalSort(a.name, b.name, locale)),
    [templates, locale]
  );

  const sortedPersonal = useMemo(
    () =>
      personalFoods
        .filter((f) => f && !f.deleted_at)
        .slice()
        .sort((a, b) => {
          const diff = (b.use_count || 0) - (a.use_count || 0);
          if (diff !== 0) return diff;
          return naturalSort(a.name, b.name, locale);
        }),
    [personalFoods, locale]
  );

  const frequentItems = useMemo(() => {
    const scoredTpls = sortedTemplates.map((tpl) => {
      const st = templateStats.get(tpl.id);
      const slotBoost = normalizeSlot(tpl.default_slot) === slot ? 1000 : 0;
      const frecScore = st ? st.count * 25 : 0;
      const recency = st?.lastAt || 0;
      return { kind: 'template', item: tpl, score: slotBoost + frecScore, recency };
    });
    scoredTpls.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.recency !== a.recency) return b.recency - a.recency;
      return naturalSort(a.item.name, b.item.name, locale);
    });

    const scoredFoods = sortedPersonal.map((f) => ({
      kind: 'food',
      item: f,
      score: (f.use_count || 0) * 10,
      recency: f.updated_at || 0,
    }));
    scoredFoods.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.recency !== a.recency) return b.recency - a.recency;
      return naturalSort(a.item.name, b.item.name, locale);
    });

    const picked = [];
    const maxTpl = scoredFoods.length > 0 ? 3 : 5;
    const maxFood = scoredTpls.length > 0 ? 2 : 5;
    picked.push(...scoredTpls.slice(0, maxTpl));
    picked.push(...scoredFoods.slice(0, maxFood));

    if (picked.length < 5) {
      const seen = new Set(picked.map((x) => `${x.kind}:${x.item.id}`));
      for (const extra of [...scoredTpls, ...scoredFoods]) {
        if (picked.length >= 5) break;
        const k = `${extra.kind}:${extra.item.id}`;
        if (!seen.has(k)) {
          seen.add(k);
          picked.push(extra);
        }
      }
    }
    return picked;
  }, [sortedTemplates, sortedPersonal, templateStats, slot, locale]);

  const freqTplIds = useMemo(
    () => new Set(frequentItems.filter((x) => x.kind === 'template').map((x) => x.item.id)),
    [frequentItems]
  );
  const freqFoodIds = useMemo(
    () => new Set(frequentItems.filter((x) => x.kind === 'food').map((x) => x.item.id)),
    [frequentItems]
  );
  const previewTemplates = useMemo(() => {
    const rest = sortedTemplates.filter((tpl) => !freqTplIds.has(tpl.id));
    return (rest.length > 0 ? rest : sortedTemplates).slice(0, 4);
  }, [sortedTemplates, freqTplIds]);
  const previewPersonal = useMemo(() => {
    const rest = sortedPersonal.filter((f) => !freqFoodIds.has(f.id));
    return (rest.length > 0 ? rest : sortedPersonal).slice(0, 4);
  }, [sortedPersonal, freqFoodIds]);

  const local = useMemo(() => {
    if (isIdle || parsed.mode === 'quick_add') return { personal: [], base: [], templates: [] };
    if (parsed.mode === 'barcode') {
      const exact = personalFoods.filter((f) => !f.deleted_at && f.barcode === parsed.ean);
      return { personal: exact, base: [], templates: [] };
    }
    return searchFoods(searchQ, {
      personalFoods,
      baseFoods,
      templates,
      templatesLimit: 5,
      personalLimit: 8,
      baseLimit: 8,
      locale,
    });
  }, [isIdle, parsed, searchQ, personalFoods, baseFoods, templates, locale]);

  function openAdjuster(food) {
    if (expandedId === food.id) {
      setExpandedId(null);
      return;
    }
    const def = defaultGramsForFood(food, parsed);
    setExpandedId(food.id);
    setExpandedTplId(null);
    setCustomGrams(String(round0(def.grams)));
    setCustomUnitLabel(def.unit_label || '');
  }

  function handleQuickCommit(food) {
    const def = defaultGramsForFood(food, parsed);
    onLogFood(food, def.grams, def.unit_label, slot);
    setExpandedId(null);
  }

  function handleAdjustedCommit(food, gramsOverride = null, unitOverride = null) {
    const g = gramsOverride != null ? gramsOverride : Number(String(customGrams).replace(',', '.'));
    if (!Number.isFinite(g) || g <= 0) return;
    onLogFood(food, g, unitOverride ?? (customUnitLabel || null), slot);
    setExpandedId(null);
  }

  function onRowKey(e, fn) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fn();
    }
  }

  async function runOffSearch() {
    const q = (parsed.mode === 'search' ? parsed.query : query).trim();
    if (q.length < 2) return;
    setOffState({ loading: true, results: [], error: null, searchedFor: q });
    const res = await onSearchOff(q);
    if (res.ok) {
      setOffState({ loading: false, results: res.results || [], error: null, searchedFor: q });
    } else if (res.rateLimited) {
      setOffState({
        loading: false,
        results: [],
        error: t(locale, 'omnibox.off_rate_limited', { seconds: res.retryAfterS || 60 }),
        searchedFor: q,
      });
    } else if (res.authExpired) {
      setOffState({
        loading: false,
        results: [],
        error: t(locale, 'omnibox.off_auth_expired'),
        searchedFor: q,
      });
    } else {
      setOffState({
        loading: false,
        results: [],
        error: t(locale, 'omnibox.off_error'),
        searchedFor: q,
      });
    }
  }

  function renderFoodRow(food, keyPrefix = '') {
    const def = defaultGramsForFood(food, parsed);
    const defMacros = computeMacrosForGrams(food, def.grams);
    const qtyLabel = formatUnitLabel(def.grams, def.unit_label || (food.per_unit === '100ml' ? 'ml' : null));
    const activeGrams =
      expandedId === food.id
        ? Number(String(customGrams).replace(',', '.')) || def.grams
        : def.grams;
    const preview = computeMacrosForGrams(food, activeGrams);
    const guardrail = !isIdle ? checkCookedGuardrail(food, activeGrams) : null;
    const isExpanded = expandedId === food.id;

    const { base, qualifier } = formatFoodDisplayName(food.name);
    const showBrand =
      food.brand && !String(food.name || '').toLowerCase().includes(String(food.brand).toLowerCase());
    return html`
      <div class="result-item" key="${keyPrefix}${food.id}" data-testid="food-row-${food.id}">
        <div class="result-top">
          <div
            class="result-info"
            role="button"
            tabIndex="0"
            onClick=${() => openAdjuster(food)}
            onKeyDown=${(e) => onRowKey(e, () => openAdjuster(food))}
          >
            <div class="result-name">
              ${base}${qualifier ? html`<span class="entry-qual"> (${qualifier})</span>` : null}${showBrand ? html`<span class="entry-qual"> · ${food.brand}</span>` : null}
            </div>
            <div class="result-meta num">
              ${`${qtyLabel} · ${round0(defMacros.kcal)} kcal · P ${round0(defMacros.protein)}g`}
            </div>
          </div>
          <button
            class="quick-add-hit"
            onClick=${() => handleQuickCommit(food)}
            aria-label=${t(locale, 'omnibox.add_item_aria', { name: food.name })}
            data-testid="add-food-${food.id}"
          >
            <span class="quick-add-dot">${IconPlus(16)}</span>
          </button>
        </div>

        ${guardrail
          ? html`
              <div class="guardrail-pill" data-testid="cooked-guardrail">
                <span class="guardrail-text">
                  ${IconAlert(14)}
                  <span>${t(locale, `guardrail.${guardrail.code}`, { grams: guardrail.grams, suggestedGrams: guardrail.suggestedGrams })}</span>
                </span>
                <button
                  class="btn sm"
                  onClick=${() => {
                    setExpandedId(food.id);
                    setCustomGrams(String(guardrail.suggestedGrams));
                    setCustomUnitLabel(t(locale, 'omnibox.raw_weight_label'));
                  }}
                >
                  ${t(locale, 'guardrail.use_suggested', { grams: guardrail.suggestedGrams })}
                </button>
              </div>
            `
          : null}

        ${isExpanded
          ? html`
              <div class="adjuster-box">
                <div class="chip-row">
                  ${(food.servings || []).map(
                    (s) => html`
                      <button
                        key=${s.label}
                        class="chip ${Math.abs(activeGrams - s.grams) < 0.5 ? 'active' : ''}"
                        onClick=${() => {
                          setCustomGrams(String(round0(s.grams)));
                          setCustomUnitLabel(s.label);
                        }}
                      >
                        ${s.label} (${round0(s.grams)}g)
                      </button>
                    `
                  )}
                  ${[50, 100, 150].map(
                    (g) => html`
                      <button
                        key=${g}
                        class="chip ${Math.abs(activeGrams - g) < 0.5 ? 'active' : ''}"
                        onClick=${() => {
                          setCustomGrams(String(g));
                          setCustomUnitLabel('');
                        }}
                      >
                        ${g}g
                      </button>
                    `
                  )}
                </div>
                <div class="adjuster-row">
                  <input
                    class="input num"
                    type="text"
                    inputmode="decimal"
                    value=${customGrams}
                    onInput=${(e) => {
                      setCustomGrams(e.target.value);
                      setCustomUnitLabel('');
                    }}
                    onKeyDown=${(e) => {
                      if (e.key === 'Enter') handleAdjustedCommit(food);
                    }}
                    aria-label=${t(locale, 'omnibox.grams_aria')}
                  />
                  <span class="muted-note num" style="min-width:0;flex:1">
                    ${round0(preview.kcal)} kcal · P ${round0(preview.protein)} · C ${round0(preview.carbs)} · ${fatAbbr} ${round0(preview.fat)}
                  </span>
                  <button
                    class="btn sm primary"
                    onClick=${() => handleAdjustedCommit(food)}
                  >
                    ${t(locale, 'common.add')}
                  </button>
                </div>
                ${food.source === 'off' || food.barcode
                  ? html`
                      <div>
                        <button class="link-btn" onClick=${() => onOpenLabelForm(food)}>
                          ${t(locale, 'omnibox.fix_label')}
                        </button>
                      </div>
                    `
                  : null}
              </div>
            `
          : null}
      </div>
    `;
  }

  function renderTemplateRow(tpl, keyPrefix = '') {
    const items = Array.isArray(tpl.items) ? tpl.items : [];
    const totalKcal = round0(items.reduce((s, i) => s + (i.kcal || 0), 0));
    const totalP = round0(items.reduce((s, i) => s + (i.protein || 0), 0));
    const rowKey = `${keyPrefix}${tpl.id}`;
    const isExpanded = expandedTplId === rowKey;

    return html`
      <div class="result-item" key=${rowKey} data-testid="template-row-${tpl.id}">
        <div class="result-top">
          <div
            class="result-info"
            role="button"
            tabIndex="0"
            aria-expanded=${isExpanded}
            onClick=${() => {
              setExpandedTplId((cur) => (cur === rowKey ? null : rowKey));
              setExpandedId(null);
            }}
            onKeyDown=${(e) =>
              onRowKey(e, () => {
                setExpandedTplId((cur) => (cur === rowKey ? null : rowKey));
                setExpandedId(null);
              })}
          >
            <div class="result-name">${tpl.name}</div>
            <div class="result-meta num">
              ${`${formatItemCount(items.length, locale)} · ${totalKcal} kcal · P ${totalP}g`}
            </div>
          </div>
          <button
            class="quick-add-hit"
            onClick=${() => onLogTemplate(tpl, 1, slot)}
            aria-label=${t(locale, 'omnibox.add_item_aria', { name: tpl.name })}
            data-testid="add-template-${tpl.id}"
          >
            <span class="quick-add-dot">${IconPlus(16)}</span>
          </button>
        </div>

        ${isExpanded
          ? html`
              <div class="adjuster-box">
                <div class="tpl-preview-list">
                  ${items.map(
                    (it, idx) => html`
                      <span key=${idx} class="num">
                        ${it.name} · ${formatUnitLabel(it.grams, it.unit_label)}
                      </span>
                    `
                  )}
                </div>
                <div class="tpl-scale-row">
                  <button class="btn sm" onClick=${() => { onLogTemplate(tpl, 0.5, slot); setExpandedTplId(null); }}>
                    ½×
                  </button>
                  <button class="btn sm primary" onClick=${() => { onLogTemplate(tpl, 1, slot); setExpandedTplId(null); }}>
                    1×
                  </button>
                  <button class="btn sm" onClick=${() => { onLogTemplate(tpl, 2, slot); setExpandedTplId(null); }}>
                    2×
                  </button>
                </div>
              </div>
            `
          : null}
      </div>
    `;
  }

  return html`
    <div class="sheet-body flush" data-testid="omnibox-view">
      <div class="omnibox-top-controls">
        <div class="segmented slot-segmented" role="radiogroup" aria-label=${t(locale, 'omnibox.slot_group_aria')}>
          ${MEAL_SLOTS.map(
            (s) => html`
              <button
                key=${s}
                role="radio"
                aria-checked=${s === slot}
                data-slot=${s}
                class="seg-btn slot-theme-${s} ${s === slot ? 'active' : ''}"
                onClick=${() => onSlotChange(s)}
              >
                <span class="seg-slot-dot"></span>
                <span>${slotLabel(locale, s)}</span>
              </button>
            `
          )}
        </div>

        <div class="search-bar">
          <span class="search-bar-icon">${IconSearch(17)}</span>
          <input
            ref=${inputRef}
            class="input"
            type="text"
            placeholder=${t(locale, 'omnibox.search_placeholder')}
            value=${query}
            onInput=${(e) => {
              setQuery(e.target.value);
              if (offState.searchedFor) setOffState({ loading: false, results: [], error: null, searchedFor: '' });
            }}
            enterkeyhint="search"
            data-testid="omnibox-input"
          />
          <button class="icon-btn" onClick=${() => onOpenScanner('')} aria-label=${t(locale, 'omnibox.scanner_aria')}>
            ${IconBarcode(18)}
          </button>
        </div>

        ${isIdle
          ? html`
              <div class="omnibox-filter-row">
                <div class="segmented" role="tablist" aria-label=${t(locale, 'omnibox.filter_aria')}>
                  <button
                    role="tab"
                    aria-selected=${tab === 'all'}
                    class="seg-btn ${tab === 'all' ? 'active' : ''}"
                    onClick=${() => setTab('all')}
                  >
                    ${t(locale, 'omnibox.tab_all')}
                  </button>
                  <button
                    role="tab"
                    aria-selected=${tab === 'templates'}
                    class="seg-btn ${tab === 'templates' ? 'active' : ''}"
                    onClick=${() => setTab('templates')}
                  >
                    ${t(locale, 'omnibox.tab_templates')}
                  </button>
                  <button
                    role="tab"
                    aria-selected=${tab === 'personal'}
                    class="seg-btn ${tab === 'personal' ? 'active' : ''}"
                    onClick=${() => setTab('personal')}
                  >
                    ${t(locale, 'omnibox.tab_personal')}
                  </button>
                </div>
                <button
                  class="kcal-chip"
                  data-testid="open-quick-add"
                  onClick=${() => {
                    setQuery('+');
                    setTimeout(() => inputRef.current?.focus(), 20);
                  }}
                >
                  ${IconBolt(14)}
                  <span>${t(locale, 'omnibox.quick_add_chip')}</span>
                </button>
              </div>
            `
          : null}
      </div>

      ${parsed.mode === 'quick_add'
        ? html`
            <div class="result-item highlight" data-testid="quick-add-card">
              <div class="result-top">
                <div class="result-info">
                  <div class="result-name">${parsed.label || t(locale, 'omnibox.quick_add_fallback')}</div>
                  <div class="result-meta num">
                    ${round0(parsed.kcal)} kcal · P ${round0(parsed.protein || 0)}g · C ${round0(parsed.carbs || 0)}g · ${fatAbbr} ${round0(parsed.fat || 0)}g
                  </div>
                </div>
                <button
                  class="quick-add-hit"
                  aria-label=${t(locale, 'omnibox.quick_add_aria')}
                  onClick=${() => {
                    const inferredSlot = inferQuickAddSlot(query, parsed.slot || slot);
                    onLogQuickAdd(parsed, inferredSlot);
                    setQuery('');
                  }}
                  data-testid="quick-add-commit"
                >
                  <span class="quick-add-dot">${IconPlus(16)}</span>
                </button>
              </div>
            </div>
          `
        : null}

      ${parsed.mode === 'barcode'
        ? html`
            <div class="result-item highlight">
              <div class="result-top">
                <div class="result-info">
                  <div class="result-name num">EAN ${parsed.ean}</div>
                  <div class="result-meta">${t(locale, 'omnibox.barcode_hint')}</div>
                </div>
                <button class="btn sm primary" onClick=${() => onOpenScanner(parsed.ean)}>
                  ${t(locale, 'common.search')}
                </button>
              </div>
            </div>
          `
        : null}

      ${isIdle && tab === 'all'
        ? html`
            ${frequentItems.length > 0
              ? html`
                  <div class="section-kicker" data-testid="section-frequenti">
                    <span class="kicker-dot amber"></span>
                    <span>${t(locale, 'omnibox.section_frequent')}</span>
                  </div>
                  <div data-testid="frequenti-list">
                    ${frequentItems.map((entry) =>
                      entry.kind === 'template'
                        ? renderTemplateRow(entry.item, 'freq-tpl:')
                        : renderFoodRow(entry.item, 'freq-food:')
                    )}
                  </div>
                `
              : null}

            ${previewTemplates.length > 0
              ? html`
                  <div class="section-kicker">
                    <span class="kicker-dot indigo"></span>
                    <span>${t(locale, 'omnibox.section_templates')}</span>
                  </div>
                  <div data-testid="idle-templates-list">
                    ${previewTemplates.map((tpl) => renderTemplateRow(tpl, 'tpl:'))}
                  </div>
                  ${sortedTemplates.length > previewTemplates.length
                    ? html`
                        <button
                          class="see-all-row"
                          onClick=${() => setTab('templates')}
                          data-testid="see-all-templates"
                        >
                          <span>${t(locale, 'omnibox.see_all', { count: sortedTemplates.length })}</span>
                          ${IconChevronRight(15)}
                        </button>
                      `
                    : null}
                `
              : null}

            ${previewPersonal.length > 0
              ? html`
                  <div class="section-kicker">
                    <span class="kicker-dot teal"></span>
                    <span>${t(locale, 'omnibox.section_personal')}</span>
                  </div>
                  <div data-testid="idle-personal-list">
                    ${previewPersonal.map((f) => renderFoodRow(f, 'p:'))}
                  </div>
                  ${sortedPersonal.length > previewPersonal.length
                    ? html`
                        <button
                          class="see-all-row"
                          onClick=${() => setTab('personal')}
                          data-testid="see-all-personal"
                        >
                          <span>${t(locale, 'omnibox.see_all', { count: sortedPersonal.length })}</span>
                          ${IconChevronRight(15)}
                        </button>
                      `
                    : null}
                `
              : null}
          `
        : null}

      ${isIdle && tab === 'templates'
        ? html`
            <div class="section-kicker">
              <span class="kicker-dot indigo"></span>
              <span>${t(locale, 'omnibox.section_templates')} (${sortedTemplates.length})</span>
            </div>
            ${sortedTemplates.length === 0
              ? html`<div class="empty-state">${t(locale, 'omnibox.empty_templates')}</div>`
              : sortedTemplates.map((tpl) => renderTemplateRow(tpl, 'all-tpl:'))}
          `
        : null}

      ${isIdle && tab === 'personal'
        ? html`
            <div class="section-kicker">
              <span class="kicker-dot teal"></span>
              <span>${t(locale, 'omnibox.section_personal')} (${sortedPersonal.length})</span>
            </div>
            ${sortedPersonal.length === 0
              ? html`<div class="empty-state">${t(locale, 'omnibox.empty_personal')}</div>`
              : sortedPersonal.map((f) => renderFoodRow(f, 'all-p:'))}
          `
        : null}

      ${!isIdle && local.templates.length > 0
        ? html`
            <div class="section-kicker">
              <span class="kicker-dot indigo"></span>
              <span>${t(locale, 'omnibox.section_templates')}</span>
            </div>
            ${local.templates.map((tpl) => renderTemplateRow(tpl, 's-tpl:'))}
          `
        : null}

      ${!isIdle && local.personal.length > 0
        ? html`
            <div class="section-kicker">
              <span class="kicker-dot teal"></span>
              <span>${t(locale, 'omnibox.section_personal')}</span>
            </div>
            ${local.personal.map((f) => renderFoodRow(f, 's-p:'))}
          `
        : null}

      ${!isIdle && local.base.length > 0
        ? html`
            <div class="section-kicker">
              <span class="kicker-dot emerald"></span>
              <span>${t(locale, 'omnibox.section_base')}</span>
            </div>
            ${local.base.map((f) => renderFoodRow(f, 's-b:'))}
          `
        : null}

      ${offState.results.length > 0
        ? html`
            <div class="section-kicker">
              <span class="kicker-dot blue"></span>
              <span>${t(locale, 'omnibox.section_off')}</span>
            </div>
            ${offState.results.map((item) => renderFoodRow(item.food, 'off:'))}
          `
        : null}

      ${offState.error ? html`<div class="error-box" style="margin:8px 16px">${offState.error}</div>` : null}

      ${!isIdle && parsed.mode === 'search' && searchQ.length >= 2
        ? html`
            <button
              class="command-row"
              onClick=${runOffSearch}
              disabled=${offState.loading}
              data-testid="off-search-btn"
            >
              <span class="command-row-left">
                ${IconSearch(16)}
                <span>${offState.loading
                  ? t(locale, 'omnibox.off_searching')
                  : t(locale, 'omnibox.off_search_cta', { query: searchQ })}</span>
              </span>
              ${IconChevronRight(15)}
            </button>
          `
        : null}

      <button class="command-row muted" onClick=${() => onOpenLabelForm(null)} data-testid="open-label-form">
        <span class="command-row-left">
          ${IconPlus(16)}
          <span>${t(locale, 'omnibox.new_label_cta')}</span>
        </span>
        ${IconChevronRight(15)}
      </button>

      ${lastAddedToast
        ? html`
            <div class="inline-toast" data-testid="inline-added-toast">
              <span>${lastAddedToast.text}</span>
              <button class="link-btn accent" onClick=${onUndoLast}>${t(locale, 'omnibox.undo')}</button>
            </div>
          `
        : null}
    </div>
  `;
}
