// Omnibox view inside bottom sheet.
// 0ms local search, quick-add parser (+450 35p), crudo/cotto guardrail,
// idle 3-way segmented filter (Tutti | Pasti | I tuoi) + quiet +kcal chip,
// mixed Frequenti (frecency + default_slot templates AND personal foods),
// hairline rows with a single 44x44 tonal '+' button per row.

import { html, useState, useEffect, useRef, useMemo } from '../vendor/preact.mjs';
import { MEAL_SLOTS, computeMacrosForGrams, formatUnitLabel, round0 } from '/core/schema.js';
import { parseOmniboxInput, resolveGrams } from '/core/parser.js';
import { searchFoods, checkCookedGuardrail } from '/core/search.js';
import { SLOT_LABELS, formatFoodDisplayName } from './Oggi.js';
import { IconAlert, IconBarcode, IconBolt, IconChevronRight, IconPlus, IconSearch } from './icons.js';

const NATURAL_IT_SORT = (a, b) =>
  String(a || '').localeCompare(String(b || ''), 'it', { numeric: true, sensitivity: 'base' });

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

export function Omnibox({
  slot,
  onSlotChange,
  initialQuery = '',
  autoFocus = true,
  personalFoods,
  baseFoods,
  templates,
  allEntries = [],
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
    const t = setTimeout(() => inputRef.current?.focus(), 60);
    return () => clearTimeout(t);
  }, [autoFocus]);

  const parsed = useMemo(() => parseOmniboxInput(query), [query]);
  const isIdle = query.trim() === '';
  const searchQ = parsed.mode === 'search' ? parsed.query : '';

  const templateStats = useMemo(() => buildTemplateStats(allEntries), [allEntries]);

  const sortedTemplates = useMemo(
    () =>
      templates
        .filter((t) => t && !t.deleted_at)
        .slice()
        .sort((a, b) => NATURAL_IT_SORT(a.name, b.name)),
    [templates]
  );

  const sortedPersonal = useMemo(
    () =>
      personalFoods
        .filter((f) => f && !f.deleted_at)
        .slice()
        .sort((a, b) => {
          const diff = (b.use_count || 0) - (a.use_count || 0);
          if (diff !== 0) return diff;
          return NATURAL_IT_SORT(a.name, b.name);
        }),
    [personalFoods]
  );

  const frequentItems = useMemo(() => {
    const scoredTpls = sortedTemplates.map((t) => {
      const st = templateStats.get(t.id);
      const slotBoost = t.default_slot === slot ? 1000 : 0;
      const frecScore = st ? st.count * 25 : 0;
      const recency = st?.lastAt || 0;
      return { kind: 'template', item: t, score: slotBoost + frecScore, recency };
    });
    scoredTpls.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.recency !== a.recency) return b.recency - a.recency;
      return NATURAL_IT_SORT(a.item.name, b.item.name);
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
      return NATURAL_IT_SORT(a.item.name, b.item.name);
    });

    // Guarantee both templates and personal foods appear in Frequenti when both exist
    const picked = [];
    const maxTpl = scoredFoods.length > 0 ? 3 : 5;
    const maxFood = scoredTpls.length > 0 ? 2 : 5;
    picked.push(...scoredTpls.slice(0, maxTpl));
    picked.push(...scoredFoods.slice(0, maxFood));

    // Fill remaining up to 5 if one side had fewer entries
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
  }, [sortedTemplates, sortedPersonal, templateStats, slot]);

  const freqTplIds = useMemo(
    () => new Set(frequentItems.filter((x) => x.kind === 'template').map((x) => x.item.id)),
    [frequentItems]
  );
  const freqFoodIds = useMemo(
    () => new Set(frequentItems.filter((x) => x.kind === 'food').map((x) => x.item.id)),
    [frequentItems]
  );
  const previewTemplates = useMemo(() => {
    const rest = sortedTemplates.filter((t) => !freqTplIds.has(t.id));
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
    });
  }, [isIdle, parsed, searchQ, personalFoods, baseFoods, templates]);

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
        error: `Troppi tentativi su OFF. Riprova tra ${res.retryAfterS || 60}s.`,
        searchedFor: q,
      });
    } else if (res.authExpired) {
      setOffState({
        loading: false,
        results: [],
        error: 'Sessione scaduta: usa i risultati locali o crea da etichetta.',
        searchedFor: q,
      });
    } else {
      setOffState({
        loading: false,
        results: [],
        error: 'Open Food Facts non raggiungibile ora.',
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
            aria-label="Aggiungi ${food.name}"
            data-testid="add-food-${food.id}"
          >
            <span class="quick-add-dot">${IconPlus(16)}</span>
          </button>
        </div>

        ${guardrail
          ? html`
              <div class="guardrail-pill" data-testid="cooked-guardrail">
                <span class="guardrail-text">${IconAlert(14)}<span>${guardrail.message}</span></span>
                <button
                  class="btn sm"
                  onClick=${() => {
                    setExpandedId(food.id);
                    setCustomGrams(String(guardrail.suggestedGrams));
                    setCustomUnitLabel('peso a crudo');
                  }}
                >
                  Usa ${guardrail.suggestedGrams}g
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
                    aria-label="Grammi"
                  />
                  <span class="muted-note num" style="min-width:0;flex:1">
                    ${round0(preview.kcal)} kcal · P ${round0(preview.protein)} · C ${round0(preview.carbs)} · G ${round0(preview.fat)}
                  </span>
                  <button
                    class="btn sm primary"
                    onClick=${() => handleAdjustedCommit(food)}
                  >
                    Aggiungi
                  </button>
                </div>
                ${food.source === 'off' || food.barcode
                  ? html`
                      <div>
                        <button class="link-btn" onClick=${() => onOpenLabelForm(food)}>
                          Correggi etichetta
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

  function renderTemplateRow(t, keyPrefix = '') {
    const items = Array.isArray(t.items) ? t.items : [];
    const totalKcal = round0(items.reduce((s, i) => s + (i.kcal || 0), 0));
    const totalP = round0(items.reduce((s, i) => s + (i.protein || 0), 0));
    const rowKey = `${keyPrefix}${t.id}`;
    const isExpanded = expandedTplId === rowKey;

    return html`
      <div class="result-item" key=${rowKey} data-testid="template-row-${t.id}">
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
            <div class="result-name">${t.name}</div>
            <div class="result-meta num">
              ${`${items.length} ${items.length === 1 ? 'voce' : 'voci'} · ${totalKcal} kcal · P ${totalP}g`}
            </div>
          </div>
          <button
            class="quick-add-hit"
            onClick=${() => onLogTemplate(t, 1, slot)}
            aria-label="Aggiungi ${t.name}"
            data-testid="add-template-${t.id}"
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
                  <button class="btn sm" onClick=${() => { onLogTemplate(t, 0.5, slot); setExpandedTplId(null); }}>
                    ½×
                  </button>
                  <button class="btn sm primary" onClick=${() => { onLogTemplate(t, 1, slot); setExpandedTplId(null); }}>
                    1×
                  </button>
                  <button class="btn sm" onClick=${() => { onLogTemplate(t, 2, slot); setExpandedTplId(null); }}>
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
        <div class="segmented slot-segmented" role="radiogroup" aria-label="Pasto di destinazione">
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
                <span>${SLOT_LABELS[s]}</span>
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
            placeholder='Es. "120 pasta" o "+450 35p"'
            value=${query}
            onInput=${(e) => {
              setQuery(e.target.value);
              if (offState.searchedFor) setOffState({ loading: false, results: [], error: null, searchedFor: '' });
            }}
            enterkeyhint="search"
            data-testid="omnibox-input"
          />
          <button class="icon-btn" onClick=${() => onOpenScanner('')} aria-label="Scanner">
            ${IconBarcode(18)}
          </button>
        </div>

        ${isIdle
          ? html`
              <div class="omnibox-filter-row">
                <div class="segmented" role="tablist" aria-label="Filtro elenco">
                  <button
                    role="tab"
                    aria-selected=${tab === 'all'}
                    class="seg-btn ${tab === 'all' ? 'active' : ''}"
                    onClick=${() => setTab('all')}
                  >
                    Tutti
                  </button>
                  <button
                    role="tab"
                    aria-selected=${tab === 'templates'}
                    class="seg-btn ${tab === 'templates' ? 'active' : ''}"
                    onClick=${() => setTab('templates')}
                  >
                    Pasti
                  </button>
                  <button
                    role="tab"
                    aria-selected=${tab === 'personal'}
                    class="seg-btn ${tab === 'personal' ? 'active' : ''}"
                    onClick=${() => setTab('personal')}
                  >
                    I tuoi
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
                  <span>+ kcal</span>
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
                  <div class="result-name">${parsed.label || 'Aggiunta rapida'}</div>
                  <div class="result-meta num">
                    ${round0(parsed.kcal)} kcal · P ${round0(parsed.protein || 0)}g · C ${round0(parsed.carbs || 0)}g · G ${round0(parsed.fat || 0)}g
                  </div>
                </div>
                <button
                  class="quick-add-hit"
                  aria-label="Aggiungi rapido"
                  onClick=${() => {
                    const lower = query.toLowerCase();
                    const inferredSlot = MEAL_SLOTS.find((ms) => new RegExp(`\\b${ms}\\b`).test(lower)) || parsed.slot || slot;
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
                  <div class="result-meta">Cerca nei tuoi alimenti o su Open Food Facts</div>
                </div>
                <button class="btn sm primary" onClick=${() => onOpenScanner(parsed.ean)}>
                  Cerca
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
                    <span>Frequenti</span>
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
                    <span>Pasti salvati</span>
                  </div>
                  <div data-testid="idle-templates-list">
                    ${previewTemplates.map((t) => renderTemplateRow(t, 'tpl:'))}
                  </div>
                  ${sortedTemplates.length > previewTemplates.length
                    ? html`
                        <button
                          class="see-all-row"
                          onClick=${() => setTab('templates')}
                          data-testid="see-all-templates"
                        >
                          <span>Vedi tutti (${sortedTemplates.length})</span>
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
                    <span>I tuoi</span>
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
                          <span>Vedi tutti (${sortedPersonal.length})</span>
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
              <span>Pasti salvati (${sortedTemplates.length})</span>
            </div>
            ${sortedTemplates.length === 0
              ? html`<div class="empty-state">Nessun pasto salvato.</div>`
              : sortedTemplates.map((t) => renderTemplateRow(t, 'all-tpl:'))}
          `
        : null}

      ${isIdle && tab === 'personal'
        ? html`
            <div class="section-kicker">
              <span class="kicker-dot teal"></span>
              <span>I tuoi (${sortedPersonal.length})</span>
            </div>
            ${sortedPersonal.length === 0
              ? html`<div class="empty-state">Nessun alimento personale ancora.</div>`
              : sortedPersonal.map((f) => renderFoodRow(f, 'all-p:'))}
          `
        : null}

      ${!isIdle && local.templates.length > 0
        ? html`
            <div class="section-kicker">
              <span class="kicker-dot indigo"></span>
              <span>Pasti salvati</span>
            </div>
            ${local.templates.map((t) => renderTemplateRow(t, 's-tpl:'))}
          `
        : null}

      ${!isIdle && local.personal.length > 0
        ? html`
            <div class="section-kicker">
              <span class="kicker-dot teal"></span>
              <span>I tuoi</span>
            </div>
            ${local.personal.map((f) => renderFoodRow(f, 's-p:'))}
          `
        : null}

      ${!isIdle && local.base.length > 0
        ? html`
            <div class="section-kicker">
              <span class="kicker-dot emerald"></span>
              <span>Alimenti base</span>
            </div>
            ${local.base.map((f) => renderFoodRow(f, 's-b:'))}
          `
        : null}

      ${offState.results.length > 0
        ? html`
            <div class="section-kicker">
              <span class="kicker-dot blue"></span>
              <span>Open Food Facts</span>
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
                <span>${offState.loading ? 'Ricerca su Open Food Facts…' : `Cerca "${searchQ}" su Open Food Facts`}</span>
              </span>
              ${IconChevronRight(15)}
            </button>
          `
        : null}

      <button class="command-row muted" onClick=${() => onOpenLabelForm(null)} data-testid="open-label-form">
        <span class="command-row-left">
          ${IconPlus(16)}
          <span>Nuovo alimento da etichetta EU</span>
        </span>
        ${IconChevronRight(15)}
      </button>

      ${lastAddedToast
        ? html`
            <div class="inline-toast" data-testid="inline-added-toast">
              <span>${lastAddedToast.text}</span>
              <button class="link-btn accent" onClick=${onUndoLast}>Annulla</button>
            </div>
          `
        : null}
    </div>
  `;
}
