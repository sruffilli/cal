// Main (and only) screen: Oggi / Today.
// Graphical 2-ring SVG Hero HUD + compact Carbs/Fat pills + expandable Sat/Salt/Tags +
// 4 distinct color-coded meal cards (collapsed by default with 1-line preview) +
// calm 2-control floating bottom thumb dock.

import { html, useState } from '../vendor/preact.mjs';
import { MEAL_SLOTS, round0, round1 } from '/core/schema.js';
import { getYesterdaySlotItems } from '/core/summary.js';
import { DEFAULT_LOCALE, formatDateLabel, formatDecimal1, formatItemCount, t } from '../i18n/index.js';
import {
  IconBarcode,
  IconBookmark,
  IconChart,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconCloud,
  IconGear,
  IconMoon,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconSpark,
  IconSunrise,
  IconTrash,
  IconUtensils,
} from './icons.js';

export function slotLabel(locale, slot) {
  return t(locale, `slot.${slot}`);
}

const SLOT_ICONS = {
  breakfast: IconSunrise,
  lunch: IconUtensils,
  dinner: IconMoon,
  snacks: IconSpark,
};

const KNOWN_QUALIFIER_TOKEN =
  '(?:crud[oaei]|cott[oaei]|secc[oaei]|non\\s+zuccherat[oaei]|fresc[oaei]|freschi|in\\s+scatola|sgocciolat[oaei]|raw|dry|cooked|unsweetened|fresh|canned|drained|whole|skinless|plain|boiled|grilled|baked|roasted|steamed|dried|frozen|unpeeled|peeled|low[\\s-]fat|non[\\s-]fat|skimmed|semi[\\s-]skimmed|salted|unsalted|light|dark|ground|sliced|grated)';
const KNOWN_QUALIFIER_RE = new RegExp(`^${KNOWN_QUALIFIER_TOKEN}(?:\\s*[,/]\\s*${KNOWN_QUALIFIER_TOKEN})*$`, 'i');

/**
 * Splits a trailing parenthetical qualifier (IT or EN: e.g. "(crudo)", "(raw)",
 * "(dry)", "(non zuccherato)", "(unsweetened)", "(drained)") so the main food
 * name renders crisply and the qualifier sits quietly beside it.
 */
export function formatFoodDisplayName(name) {
  const raw = String(name || '').trim();
  const match = raw.match(/^(.+?)\s*\(([^)]{2,36})\)\s*$/);
  if (!match) return { base: raw, qualifier: null };
  return { base: match[1].trim(), qualifier: match[2].trim() };
}

export function stripPreviewName(name) {
  const { base, qualifier } = formatFoodDisplayName(name);
  const effective = qualifier && !KNOWN_QUALIFIER_RE.test(qualifier) ? `${base} (${qualifier})` : base;
  const slashIdx = effective.indexOf(' / ');
  return slashIdx > 0 ? effective.slice(0, slashIdx).trim() : effective;
}

/**
 * Single clean quantity sub-label: human serving label OR grams/ml — never both side-by-side.
 */
function formatSingleQty(grams, unitLabel) {
  const hasGrams = grams != null && Number.isFinite(Number(grams));
  const rawLabel = unitLabel == null ? '' : String(unitLabel).trim();
  if (!hasGrams && !rawLabel) return '';
  const g0 = hasGrams ? round0(Number(grams)) : 0;
  const norm = rawLabel.replace(/\s+/g, '').toLowerCase();
  if (rawLabel && norm !== 'g' && norm !== 'ml' && norm !== `${g0}g` && norm !== `${g0}ml`) {
    return rawLabel;
  }
  if (!hasGrams) return rawLabel;
  return norm === 'ml' || norm === `${g0}ml` ? `${g0}ml` : `${g0}g`;
}

function buildMealPreview(items, templateById, locale) {
  if (!items || items.length === 0) return { text: '', countLabel: '' };
  const buckets = new Map();
  for (const item of items) {
    const tid = item.template_id;
    const tplName = tid ? templateById.get(tid)?.name : null;
    const label = tplName ? stripPreviewName(tplName) : stripPreviewName(item.name);
    const key = tplName ? `tpl:${tid}` : label.toLowerCase();
    const prev = buckets.get(key);
    if (prev) {
      if (!tplName) prev.count += 1;
      prev.kcal += item.kcal || 0;
    } else {
      buckets.set(key, { label, count: 1, kcal: item.kcal || 0 });
    }
  }
  const sorted = [...buckets.values()].sort((a, b) => b.kcal - a.kcal);
  const maxShown = 3;
  const shown = sorted.slice(0, maxShown).map((b) => (b.count > 1 ? `${b.label} ×${b.count}` : b.label));
  const suffix = sorted.length > maxShown ? '…' : '';
  return {
    text: `${shown.join(', ')}${suffix}`,
    countLabel: items.length >= 4 ? t(locale, 'oggi.count_label', { count: items.length }) : '',
  };
}

function groupSlotItems(items, templateById, locale) {
  const tplCounts = new Map();
  for (const item of items) {
    if (item.template_id) {
      tplCounts.set(item.template_id, (tplCounts.get(item.template_id) || 0) + 1);
    }
  }

  // First pass: identify non-template duplicate buckets
  const dupBuckets = new Map();
  for (const item of items) {
    const isGroupedTpl = item.template_id && tplCounts.get(item.template_id) >= 2;
    if (isGroupedTpl) continue;
    const key = `${item.food_id || String(item.name || '').toLowerCase()}||${item.grams ?? 'null'}||${item.unit_label || ''}`;
    const list = dupBuckets.get(key) || [];
    list.push(item);
    dupBuckets.set(key, list);
  }

  const rows = [];
  const emittedTpl = new Set();
  const emittedDup = new Set();

  for (const item of items) {
    const tid = item.template_id;
    if (tid && tplCounts.get(tid) >= 2) {
      if (emittedTpl.has(tid)) continue;
      emittedTpl.add(tid);
      const groupItems = items.filter((x) => x.template_id === tid);
      const tpl = templateById.get(tid);
      const fallbackName = groupItems[0]?.name
        ? `${stripPreviewName(groupItems[0].name)}…`
        : t(locale, 'oggi.saved_meal_fallback');
      rows.push({
        kind: 'group',
        key: `grp:${tid}`,
        templateId: tid,
        name: tpl?.name || fallbackName,
        items: groupItems,
        kcal: round0(groupItems.reduce((s, x) => s + (x.kcal || 0), 0)),
        protein: round1(groupItems.reduce((s, x) => s + (x.protein || 0), 0)),
      });
      continue;
    }

    const dKey = `${item.food_id || String(item.name || '').toLowerCase()}||${item.grams ?? 'null'}||${item.unit_label || ''}`;
    const dupItems = dupBuckets.get(dKey) || [];
    if (dupItems.length >= 2) {
      if (emittedDup.has(dKey)) continue;
      emittedDup.add(dKey);
      const totalGrams = dupItems.every((x) => x.grams != null)
        ? round0(dupItems.reduce((s, x) => s + (Number(x.grams) || 0), 0))
        : null;
      rows.push({
        kind: 'dup',
        key: `dup:${dKey}`,
        name: dupItems[0].name,
        items: dupItems,
        count: dupItems.length,
        totalGrams,
        unit_label: dupItems[0].unit_label,
        kcal: round0(dupItems.reduce((s, x) => s + (x.kcal || 0), 0)),
        protein: round1(dupItems.reduce((s, x) => s + (x.protein || 0), 0)),
      });
      continue;
    }

    rows.push({ kind: 'entry', key: item.id, entry: item });
  }

  const isSingleTemplateGroup =
    rows.length === 1 && rows[0].kind === 'group' && rows[0].items.length === items.length;

  return { rows, isSingleTemplateGroup };
}

function renderProteinBadge(protein) {
  const p = round0(protein || 0);
  if (p < 1) return html`<span class="entry-p-slot" aria-hidden="true"></span>`;
  if (p >= 10) {
    return html`<span class="entry-p-slot"><span class="entry-p high num">${p}P</span></span>`;
  }
  return html`<span class="entry-p-slot"><span class="entry-p low num">${p}P</span></span>`;
}

function ProgressRing({
  size = 118,
  stroke = 9,
  value,
  target,
  stretch = null,
  gradId,
  gradColors,
  unit = '',
  label,
  dotColor,
  valueTestId,
  neutral = true,
  locale = DEFAULT_LOCALE,
}) {
  const r = (size - stroke) / 2;
  const cx = size / 2;
  const cy = size / 2;
  const circ = 2 * Math.PI * r;
  const safeTarget = Math.max(1, target || 1);
  const scaleMax = stretch && stretch > safeTarget ? stretch : safeTarget;
  const pct = Math.max(0, Math.min(1, (value || 0) / scaleMax));
  const offset = circ * (1 - pct);
  const over = (value || 0) > safeTarget;
  const delta = Math.round((value || 0) - safeTarget);

  const effectiveGradId = over
    ? neutral
      ? `${gradId}-over-neutral`
      : `${gradId}-over-alert`
    : gradId;

  const stopA = over ? (neutral ? '#64748b' : '#f87171') : gradColors[0];
  const stopB = over ? (neutral ? '#94a3b8' : '#e06c5e') : gradColors[1];

  let tickLine = null;
  if (stretch && stretch > safeTarget) {
    const angle = (safeTarget / scaleMax) * 2 * Math.PI - Math.PI / 2;
    const x1 = cx + (r - stroke * 0.62) * Math.cos(angle);
    const y1 = cy + (r - stroke * 0.62) * Math.sin(angle);
    const x2 = cx + (r + stroke * 0.62) * Math.cos(angle);
    const y2 = cy + (r + stroke * 0.62) * Math.sin(angle);
    tickLine = html`
      <line
        x1=${x1.toFixed(2)}
        y1=${y1.toFixed(2)}
        x2=${x2.toFixed(2)}
        y2=${y2.toFixed(2)}
        class="ring-tick"
      />
    `;
  }

  return html`
    <div class="hud-ring-col">
      <div class="ring-wrap" style="width:${size}px;height:${size}px">
        <svg class="ring-svg" width=${size} height=${size} viewBox="0 0 ${size} ${size}" aria-hidden="true">
          <defs>
            <linearGradient id=${effectiveGradId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stop-color=${stopA} />
              <stop offset="100%" stop-color=${stopB} />
            </linearGradient>
          </defs>
          <circle class="ring-track" cx=${cx} cy=${cy} r=${r} stroke-width=${stroke} />
          <circle
            class="ring-progress"
            cx=${cx}
            cy=${cy}
            r=${r}
            stroke-width=${stroke}
            stroke="url(#${effectiveGradId})"
            stroke-dasharray=${circ.toFixed(2)}
            stroke-dashoffset=${offset.toFixed(2)}
            stroke-opacity=${value > 0 ? 1 : 0}
            transform="rotate(-90 ${cx} ${cy})"
          />
          ${tickLine}
        </svg>
        <div class="ring-center">
          <div class="ring-value num">
            <span data-testid=${valueTestId}>${round0(value)}</span>${unit
              ? html`<span class="ring-unit">${unit}</span>`
              : null}
          </div>
          <div class="ring-target num">/ ${round0(target)}${unit}</div>
        </div>
      </div>
      <div class="ring-caption">
        <span class="ring-label">
          <span class="ring-dot" style="background:${dotColor}"></span>
          <span>${label}</span>
        </span>
        <span class="ring-delta num ${over ? (neutral ? 'over-neutral' : 'over-alert') : ''}">
          ${over ? `+${delta}${unit}` : t(locale, 'oggi.ring_left', { amount: Math.abs(delta), unit })}
        </span>
      </div>
    </div>
  `;
}

export function Oggi({
  day,
  todayStr,
  onShiftDay,
  onGoToday,
  profiles,
  activeProfile,
  onSelectProfile,
  summary,
  allEntries,
  templates = [],
  prefs,
  tagDefs,
  syncState,
  locale = DEFAULT_LOCALE,
  onSyncTap,
  onOpenProgress,
  onOpenSettings,
  onOpenOmnibox,
  onOpenScanner,
  onCopyYesterday,
  onUpdateEntryGrams,
  onDeleteEntry,
  onDeleteEntries,
  onSaveSlotTemplate,
  isFirstRun,
}) {
  const [showExtra, setShowExtra] = useState(false);
  const [expandedSlots, setExpandedSlots] = useState({});
  const [expandedGroups, setExpandedGroups] = useState({});
  const [editingId, setEditingId] = useState(null);
  const [editGrams, setEditGrams] = useState('');
  const [savingSlot, setSavingSlot] = useState(null);
  const [templateName, setTemplateName] = useState('');

  const { totals, targets, bySlot, tagCounts } = summary;
  const neutral = prefs.neutralColors !== false;
  const proteinFirst = Boolean(prefs.proteinFirst);
  const stretch = activeProfile?.stretch_protein || null;
  const fatAbbr = t(locale, 'settings.macro_f');

  const templateById = new Map();
  for (const tpl of templates) {
    if (tpl && !tpl.deleted_at) templateById.set(tpl.id, tpl);
  }

  const proteinRing = {
    key: 'protein',
    label: t(locale, 'oggi.ring_protein'),
    value: totals.protein,
    target: targets.protein,
    stretch,
    unit: 'g',
    gradId: 'ring-grad-protein',
    gradColors: ['#2dd4bf', '#06b6d4'],
    dotColor: 'var(--protein)',
  };

  const kcalRing = {
    key: 'kcal',
    label: t(locale, 'oggi.ring_kcal'),
    value: totals.kcal,
    target: targets.kcal,
    stretch: null,
    unit: '',
    gradId: 'ring-grad-kcal',
    gradColors: ['#818cf8', '#3b82f6'],
    dotColor: 'var(--kcal-ring)',
  };

  const ring1 = proteinFirst ? proteinRing : kcalRing;
  const ring2 = proteinFirst ? kcalRing : proteinRing;

  const carbPct = Math.min(100, (Math.max(0, totals.carbs) / Math.max(1, targets.carbs)) * 100);
  const fatPct = Math.min(100, (Math.max(0, totals.fat) / Math.max(1, targets.fat)) * 100);

  const showSyncPill =
    syncState.authExpired ||
    syncState.status === 'offline' ||
    (syncState.pendingCount > 0 && syncState.status === 'error');

  const visibleTags = (Array.isArray(tagDefs) ? tagDefs : []).filter((def) => {
    const tc = tagCounts[def.id];
    return tc && (tc.count > 0 || tc.exceeded);
  });

  function toggleSlot(slot) {
    setExpandedSlots((prev) => ({ ...prev, [slot]: !prev[slot] }));
  }

  function toggleGroup(groupKey) {
    setExpandedGroups((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }));
  }

  function startEdit(entry) {
    if (editingId === entry.id) {
      setEditingId(null);
      return;
    }
    setEditingId(entry.id);
    setEditGrams(entry.grams != null ? String(entry.grams) : '');
  }

  function commitEdit(entry) {
    const num = Number(String(editGrams).replace(',', '.'));
    if (Number.isFinite(num) && num > 0) {
      onUpdateEntryGrams(entry, num);
    }
    setEditingId(null);
  }

  function submitTemplate(slot) {
    const clean = templateName.trim();
    if (!clean) return;
    onSaveSlotTemplate(slot, clean);
    setSavingSlot(null);
    setTemplateName('');
  }

  function renderEntryItem(entry) {
    const { base, qualifier } = formatFoodDisplayName(entry.name);
    const qtyText = formatSingleQty(entry.grams, entry.unit_label);
    return html`
      <div key=${entry.id} class="entry-item">
        <button
          class="entry-row"
          onClick=${() => startEdit(entry)}
          data-testid="entry-row"
        >
          <span class="entry-left">
            <span class="entry-title-line">
              <span class="entry-name">${base}</span>
              ${qualifier ? html`<span class="entry-qual">(${qualifier})</span>` : null}
            </span>
            ${qtyText ? html`<span class="entry-sub num">${qtyText}</span>` : null}
          </span>
          <span class="entry-right num">
            <span class="entry-kcal">${round0(entry.kcal)}</span>
            ${renderProteinBadge(entry.protein)}
          </span>
        </button>

        ${editingId === entry.id
          ? html`
              <div class="entry-editor">
                <div class="entry-editor-macros num">
                  ${`P ${round1(entry.protein)}g · C ${round1(entry.carbs)}g · ${fatAbbr} ${round1(entry.fat)}g${entry.grams != null ? ` · ${round0(entry.grams)}g` : ''}`}
                </div>
                <div class="entry-editor-row">
                  ${entry.grams != null
                    ? html`
                        <label class="muted-note" for="edit-${entry.id}">${t(locale, 'oggi.grams_label')}</label>
                        <input
                          id="edit-${entry.id}"
                          class="input num"
                          type="text"
                          inputmode="decimal"
                          value=${editGrams}
                          onInput=${(e) => setEditGrams(e.target.value)}
                          onKeyDown=${(e) => {
                            if (e.key === 'Enter') commitEdit(entry);
                          }}
                        />
                        <button class="btn sm primary" onClick=${() => commitEdit(entry)}>
                          ${t(locale, 'common.save')}
                        </button>
                      `
                    : null}
                  <button
                    class="btn sm danger"
                    style="margin-left:auto"
                    onClick=${() => {
                      onDeleteEntry(entry);
                      setEditingId(null);
                    }}
                  >
                    ${t(locale, 'common.delete')}
                  </button>
                </div>
              </div>
            `
          : null}
      </div>
    `;
  }

  return html`
    <div class="app-shell">
      <header class="top-header">
        <div class="date-nav">
          <button class="icon-btn" onClick=${() => onShiftDay(-1)} aria-label=${t(locale, 'date.prev_day')}>
            ${IconChevronLeft(18)}
          </button>
          <button class="date-label" onClick=${onGoToday} title=${t(locale, 'date.go_today')}>
            ${formatDateLabel(day, todayStr, locale)}
          </button>
          <button class="icon-btn" onClick=${() => onShiftDay(1)} aria-label=${t(locale, 'date.next_day')}>
            ${IconChevronRight(18)}
          </button>
        </div>

        <div class="header-actions">
          ${profiles.length >= 2
            ? html`
                <div class="profile-select-wrap hit-44">
                  <div class="profile-select-pill" aria-hidden="true">
                    <span class="profile-select-text">${activeProfile?.name || t(locale, 'oggi.profile_default')}</span>
                  </div>
                  <span class="profile-select-chevron" aria-hidden="true">${IconChevronDown(14)}</span>
                  <select
                    class="profile-select-native"
                    data-testid="profile-select"
                    aria-label=${t(locale, 'oggi.profile_aria')}
                    value=${activeProfile?.id || ''}
                    onChange=${(e) => onSelectProfile(e.target.value)}
                  >
                    ${profiles.map(
                      (p) => html`<option key=${p.id} value=${p.id}>${p.name}</option>`
                    )}
                  </select>
                </div>
              `
            : null}
          <button class="icon-btn" onClick=${onOpenProgress} aria-label=${t(locale, 'oggi.progress_aria')} data-testid="open-progress">
            ${IconChart(18)}
          </button>
          <button class="icon-btn" onClick=${onOpenSettings} aria-label=${t(locale, 'oggi.settings_aria')} data-testid="open-settings">
            ${IconGear(18)}
          </button>
        </div>
      </header>

      ${showSyncPill
        ? html`
            <div class="sync-strip">
              <button
                class="sync-pill ${syncState.authExpired ? 'auth' : syncState.status === 'offline' ? 'offline' : ''}"
                onClick=${onSyncTap}
                data-testid="sync-pill"
              >
                ${IconCloud(15)}
                <span>
                  ${syncState.authExpired
                    ? t(locale, 'oggi.sync_auth')
                    : syncState.status === 'offline'
                    ? t(locale, 'oggi.sync_offline')
                    : t(locale, 'oggi.sync_pending', { count: syncState.pendingCount })}
                </span>
              </button>
            </div>
          `
        : null}

      <main class="main-content">
        ${isFirstRun
          ? html`
              <div class="setup-banner">
                <span class="setup-banner-text">${t(locale, 'oggi.setup_banner')}</span>
                <button class="btn sm" onClick=${onOpenSettings}>${t(locale, 'oggi.setup_cta')}</button>
              </div>
            `
          : null}

        <button
          class="hud-card"
          onClick=${() => setShowExtra((s) => !s)}
          aria-expanded=${showExtra}
          data-testid="hud-card"
        >
          <div class="hud-rings-row">
            <${ProgressRing}
              ...${ring1}
              valueTestId="hud-primary-val"
              neutral=${neutral}
              locale=${locale}
            />
            <${ProgressRing}
              ...${ring2}
              valueTestId=${proteinFirst ? 'hud-kcal-val' : 'hud-protein-val'}
              neutral=${neutral}
              locale=${locale}
            />
          </div>

          <div class="hud-macro-pills">
            <div class="macro-pill carbo">
              <div class="macro-pill-top">
                <span class="macro-pill-label">
                  <span class="macro-dot carbo"></span>
                  <span>${t(locale, 'oggi.macro_carbs')}</span>
                </span>
                <span class="macro-pill-val num">
                  <strong>${round0(totals.carbs)}</strong>/${round0(targets.carbs)}g
                </span>
              </div>
              <div class="macro-mini-track">
                <div class="macro-mini-fill carbo" style="width:${carbPct}%"></div>
              </div>
            </div>

            <div class="macro-pill grassi">
              <div class="macro-pill-top">
                <span class="macro-pill-label">
                  <span class="macro-dot grassi"></span>
                  <span>${t(locale, 'oggi.macro_fat')}</span>
                </span>
                <span class="macro-pill-val num">
                  <strong>${round0(totals.fat)}</strong>/${round0(targets.fat)}g
                </span>
              </div>
              <div class="macro-mini-track">
                <div class="macro-mini-fill grassi" style="width:${fatPct}%"></div>
              </div>
            </div>
          </div>

          ${showExtra
            ? html`
                <div class="hud-extra-panel" data-testid="hud-extra-panel">
                  <div class="hud-extra num">
                    <span>${t(locale, 'oggi.extra_sat')} <strong>${formatDecimal1(totals.sat_fat, locale)}g</strong></span>
                    <span>${t(locale, 'oggi.extra_salt')} <strong>${formatDecimal1(totals.salt, locale)}g</strong></span>
                    ${stretch
                      ? html`<span>${t(locale, 'oggi.extra_stretch')} <strong>${round0(stretch)}g</strong></span>`
                      : null}
                  </div>
                  ${visibleTags.length > 0
                    ? html`
                        <div class="tag-badges" data-testid="tag-badges">
                          ${visibleTags.map((def) => {
                            const tc = tagCounts[def.id];
                            const atMax = tc.max != null && tc.count >= tc.max;
                            const overMax = tc.max != null && tc.count > tc.max;
                            const badgeCls = overMax
                              ? `exceeded ${neutral ? 'at-max' : 'alert'}`
                              : atMax
                              ? 'at-max'
                              : '';
                            return html`
                              <span
                                key=${def.id}
                                class="tag-badge num ${badgeCls}"
                                data-testid="tag-badge-${def.id}"
                              >
                                ${`${def.icon ? `${def.icon} ` : ''}${def.label} ${tc.max != null ? `${tc.count}/${tc.max}` : tc.count}`}
                              </span>
                            `;
                          })}
                        </div>
                      `
                    : null}
                </div>
              `
            : null}

          <div class="hud-expand-row" aria-hidden="true">
            <span class="hud-chevron ${showExtra ? 'open' : ''}">${IconChevronDown(14)}</span>
          </div>
        </button>

        <div class="slots-stack">
          ${MEAL_SLOTS.map((slot) => {
            const label = slotLabel(locale, slot);
            const info = bySlot[slot] || { kcal: 0, carbs: 0, protein: 0, fat: 0, items: [] };
            const items = info.items || [];
            const yesterdayItems =
              items.length === 0 ? getYesterdaySlotItems(allEntries, day, slot) : [];
            const isEmpty = items.length === 0;
            const isSlotOpen = !isEmpty && Boolean(expandedSlots[slot]);
            const { rows, isSingleTemplateGroup } = groupSlotItems(items, templateById, locale);
            const preview = buildMealPreview(items, templateById, locale);
            const SlotIcon = SLOT_ICONS[slot] || IconSpark;
            const slotProtein = round0(info.protein);

            return html`
              <section
                class="slot-card slot-theme-${slot} ${isEmpty ? 'is-empty' : 'is-filled'} ${isSlotOpen ? 'is-open' : ''}"
                key=${slot}
                data-testid="slot-${slot}"
              >
                <div class="slot-card-head">
                  ${isEmpty
                    ? html`
                        <button
                          class="slot-card-main"
                          onClick=${() => onOpenOmnibox(slot, { autoFocus: false })}
                          aria-label=${t(locale, 'oggi.add_to_slot_aria', { slot: label })}
                        >
                          <span class="slot-badge muted">${SlotIcon(19)}</span>
                          <span class="slot-head-text">
                            <span class="slot-title empty">${label}</span>
                            <span class="slot-preview empty">
                              ${yesterdayItems.length > 0
                                ? t(locale, 'oggi.yesterday_count', { count: yesterdayItems.length })
                                : t(locale, 'oggi.empty')}
                            </span>
                          </span>
                        </button>
                        ${yesterdayItems.length > 0
                          ? html`
                              <button
                                class="slot-yesterday-btn"
                                onClick=${() => onCopyYesterday(slot, yesterdayItems)}
                                data-testid="come-ieri-${slot}"
                                aria-label=${t(locale, 'oggi.come_ieri_aria', { slot: label })}
                              >
                                <span class="slot-yesterday-pill">
                                  ${IconRefresh(12)}
                                  <span>${t(locale, 'oggi.come_ieri')}</span>
                                </span>
                              </button>
                            `
                          : null}
                      `
                    : html`
                        <button
                          class="slot-card-main"
                          onClick=${() => toggleSlot(slot)}
                          aria-expanded=${isSlotOpen}
                          data-testid="slot-toggle-${slot}"
                        >
                          <span class="slot-badge">${SlotIcon(19)}</span>
                          <span class="slot-head-text">
                            <span class="slot-title-row">
                              <span class="slot-title">${label}</span>
                              <span class="slot-chevron ${isSlotOpen ? 'open' : ''}">${IconChevronDown(13)}</span>
                            </span>
                            <span class="slot-preview">
                              ${isSlotOpen
                                ? html`<span class="slot-preview-count num">${formatItemCount(items.length, locale)}</span>`
                                : html`
                                    <span class="slot-preview-names">${preview.text}</span>
                                    ${preview.countLabel
                                      ? html`<span class="slot-preview-count num">${preview.countLabel}</span>`
                                      : null}
                                  `}
                            </span>
                          </span>
                          <span class="slot-totals num">
                            <span class="slot-kcal-line">
                              <strong class="slot-kcal">${round0(info.kcal)}</strong>
                              <span class="slot-kcal-unit">kcal</span>
                            </span>
                            ${slotProtein >= 1
                              ? html`
                                  <span class="slot-p-pill ${slotProtein >= 10 ? 'high' : 'low'}">
                                    ${slotProtein}P
                                  </span>
                                `
                              : null}
                          </span>
                        </button>
                      `}

                  <button
                    class="slot-add-btn"
                    onClick=${() => onOpenOmnibox(slot, { autoFocus: false })}
                    aria-label=${t(locale, 'oggi.add_to_slot_aria', { slot: label })}
                    data-testid="slot-add-${slot}"
                  >
                    <span class="slot-add-dot">${IconPlus(17)}</span>
                  </button>
                </div>

                ${isSlotOpen
                  ? html`
                      <div class="slot-body">
                        <div class="entry-list">
                          ${rows.map((r) => {
                            if (r.kind === 'entry') return renderEntryItem(r.entry);

                            if (r.kind === 'dup') {
                              const isOpen = Boolean(expandedGroups[r.key]);
                              const { base, qualifier } = formatFoodDisplayName(r.name);
                              const dupSub = r.totalGrams != null
                                ? `${r.totalGrams}g`
                                : formatSingleQty(null, r.unit_label);
                              return html`
                                <div key=${r.key} class="entry-item">
                                  <button
                                    class="entry-row group-header"
                                    onClick=${() => toggleGroup(r.key)}
                                    aria-expanded=${isOpen}
                                    data-testid="dup-row"
                                  >
                                    <span class="entry-left">
                                      <span class="entry-title-line">
                                        <span class="dup-count-badge num">${r.count}×</span>
                                        <span class="entry-name">${base}</span>
                                        ${qualifier ? html`<span class="entry-qual">(${qualifier})</span>` : null}
                                      </span>
                                      <span class="entry-sub num">
                                        ${dupSub
                                          ? t(locale, 'oggi.dup_sub_with_qty', { qty: dupSub })
                                          : t(locale, 'oggi.dup_sub')}
                                      </span>
                                    </span>
                                    <span class="entry-right num">
                                      <span class="entry-kcal">${round0(r.kcal)}</span>
                                      ${renderProteinBadge(r.protein)}
                                    </span>
                                  </button>

                                  ${isOpen
                                    ? html`
                                        <div class="group-children">
                                          ${r.items.map((child) => renderEntryItem(child))}
                                        </div>
                                      `
                                    : null}
                                </div>
                              `;
                            }

                            const isOpen = Boolean(expandedGroups[r.key]);
                            return html`
                              <div key=${r.key} class="entry-item">
                                <button
                                  class="entry-row group-header"
                                  onClick=${() => toggleGroup(r.key)}
                                  aria-expanded=${isOpen}
                                  data-testid="template-group-${r.templateId}"
                                >
                                  <span class="entry-left">
                                    <span class="entry-title-line">
                                      <span class="entry-chevron ${isOpen ? 'open' : ''}">${IconChevronRight(14)}</span>
                                      <span class="entry-name">${r.name}</span>
                                    </span>
                                    <span class="entry-sub num">${t(locale, 'oggi.group_sub', { count: r.items.length })}</span>
                                  </span>
                                  <span class="entry-right num">
                                    <span class="entry-kcal">${round0(r.kcal)}</span>
                                    ${renderProteinBadge(r.protein)}
                                  </span>
                                </button>

                                ${isOpen
                                  ? html`
                                      <div class="group-children">
                                        ${r.items.map((child) => renderEntryItem(child))}
                                        <div class="group-actions">
                                          <button
                                            class="link-btn danger"
                                            data-testid="delete-template-group-${r.templateId}"
                                            onClick=${() => {
                                              const ids = r.items.map((x) => x.id);
                                              setExpandedGroups((prev) => ({ ...prev, [r.key]: false }));
                                              if (onDeleteEntries) {
                                                onDeleteEntries(ids, t(locale, 'toast.deleted_named', { name: r.name }));
                                              } else {
                                                r.items.forEach((x) => onDeleteEntry(x));
                                              }
                                            }}
                                          >
                                            ${IconTrash(15)}
                                            <span>${t(locale, 'oggi.delete_meal')}</span>
                                          </button>
                                        </div>
                                      </div>
                                    `
                                  : null}
                              </div>
                            `;
                          })}
                        </div>

                        ${!isSingleTemplateGroup
                          ? savingSlot === slot
                            ? html`
                                <div class="slot-save-bar">
                                  <input
                                    class="input"
                                    placeholder=${t(locale, 'oggi.save_meal_placeholder')}
                                    value=${templateName}
                                    onInput=${(e) => setTemplateName(e.target.value)}
                                    onKeyDown=${(e) => {
                                      if (e.key === 'Enter') submitTemplate(slot);
                                    }}
                                    aria-label=${t(locale, 'oggi.save_meal_aria')}
                                  />
                                  <button class="btn sm primary" onClick=${() => submitTemplate(slot)}>
                                    ${t(locale, 'common.save')}
                                  </button>
                                  <button class="btn sm" onClick=${() => setSavingSlot(null)}>
                                    ${t(locale, 'common.cancel')}
                                  </button>
                                </div>
                              `
                            : html`
                                <div class="slot-footer">
                                  <button
                                    class="slot-save-btn"
                                    data-testid="save-slot-template-${slot}"
                                    aria-label=${t(locale, 'oggi.save_slot_aria', { slot: label })}
                                    onClick=${() => {
                                      setSavingSlot(slot);
                                      setTemplateName('');
                                    }}
                                  >
                                    ${IconBookmark(14)}
                                    <span>${t(locale, 'oggi.save_as_meal')}</span>
                                  </button>
                                </div>
                              `
                          : null}
                      </div>
                    `
                  : null}
              </section>
            `;
          })}
        </div>
      </main>

      <div class="thumb-bar-wrap">
        <div class="thumb-dock">
          <button
            class="thumb-search"
            onClick=${() => onOpenOmnibox(null, { autoFocus: true })}
            data-testid="open-omnibox"
          >
            <span class="thumb-search-icon">${IconSearch(17)}</span>
            <span>${t(locale, 'oggi.dock_placeholder')}</span>
          </button>
          <span class="dock-sep" aria-hidden="true"></span>
          <button
            class="thumb-action"
            onClick=${onOpenScanner}
            aria-label=${t(locale, 'oggi.dock_scanner_aria')}
            data-testid="open-scanner"
          >
            ${IconBarcode(19)}
          </button>
        </div>
      </div>
    </div>
  `;
}
