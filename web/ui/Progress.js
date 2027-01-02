// Progress drawer: lean 7d / 30d balance & averages overview with pure inline SVG bars.
// Zero external chart libraries, zero wireframe borders, >=44px touch targets.

import { html, useMemo, useState } from '../vendor/preact.mjs';
import { round0, round1 } from '/core/schema.js';
import { summarizePeriod } from '/core/summary.js';
import { DEFAULT_LOCALE, formatDateLabel, formatDecimal1, t } from '../i18n/index.js';
import { IconChart, IconChevronDown, IconClose } from './icons.js';

function parseLocalDay(dayStr) {
  const [y, m, d] = String(dayStr || '').split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function formatInt(n, locale) {
  const intlLocale = locale === 'it' ? 'it-IT' : 'en-GB';
  return new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 0 }).format(round0(n));
}

function formatSignedInt(n, locale) {
  const val = round0(n);
  if (val === 0) return '0';
  return val > 0 ? `+${formatInt(val, locale)}` : `−${formatInt(Math.abs(val), locale)}`;
}

function formatSignedDec1(n, locale) {
  const val = round1(n);
  if (val === 0) return '0';
  const absStr = formatDecimal1(Math.abs(val), locale);
  return val > 0 ? `+${absStr}` : `−${absStr}`;
}

function formatWeekdayShort(dayStr, locale) {
  const intlLocale = locale === 'it' ? 'it-IT' : 'en-GB';
  const raw = new Intl.DateTimeFormat(intlLocale, { weekday: 'short' }).format(parseLocalDay(dayStr));
  return raw.replace(/\.$/, '').slice(0, 3);
}

function formatDayShort(dayStr, locale) {
  const intlLocale = locale === 'it' ? 'it-IT' : 'en-GB';
  return new Intl.DateTimeFormat(intlLocale, { day: 'numeric', month: 'short' }).format(parseLocalDay(dayStr));
}

function formatWeekRange(startDay, endDay, locale) {
  if (startDay === endDay) return formatDayShort(startDay, locale);
  return `${formatDayShort(startDay, locale)} – ${formatDayShort(endDay, locale)}`;
}

function PeriodChart({
  days,
  metric,
  neutral,
  locale,
  selectedDay,
  onSelectDay,
  endDay,
}) {
  const isKcal = metric === 'kcal';
  const vbW = 356;
  const vbH = 148;
  const padTop = 14;
  const padRight = 6;
  const padBottom = 24;
  const padLeft = 38;
  const plotW = vbW - padLeft - padRight;
  const plotH = vbH - padTop - padBottom;
  const baselineY = padTop + plotH;

  let rawMax = 0;
  for (const d of days) {
    const val = isKcal ? d.kcal : d.protein;
    const tgt = isKcal ? d.targetKcal : d.targetProtein;
    if (val > rawMax) rawMax = val;
    if (tgt > rawMax) rawMax = tgt;
  }
  const step = isKcal ? 200 : 20;
  const minMax = isKcal ? 1000 : 60;
  const scaleMax = Math.max(minMax, Math.ceil((rawMax * 1.1) / step) * step);
  const yFor = (v) => baselineY - Math.max(0, Math.min(1, v / scaleMax)) * plotH;

  const count = days.length || 1;
  const slotW = plotW / count;
  const isDense = count > 10;
  const barW = isDense ? Math.max(4, Math.min(7, slotW * 0.62)) : Math.min(26, slotW * 0.56);
  const barRx = isDense ? 2 : 6;
  const tickPad = isDense ? 1.2 : 4;

  // Pick 5 evenly spaced x-axis labels for 30d view
  const labelIndices = new Set();
  if (!isDense) {
    for (let i = 0; i < count; i += 1) labelIndices.add(i);
  } else {
    const steps = 4;
    for (let s = 0; s <= steps; s += 1) {
      labelIndices.add(Math.round((s * (count - 1)) / steps));
    }
  }

  const metricLabel = t(locale, isKcal ? 'progress.metric_kcal' : 'progress.metric_protein');
  const maxLabel = isKcal ? formatInt(scaleMax, locale) : `${round0(scaleMax)}g`;
  const midLabel = isKcal ? formatInt(scaleMax / 2, locale) : `${round0(scaleMax / 2)}g`;

  return html`
    <svg
      class="progress-svg"
      viewBox="0 0 ${vbW} ${vbH}"
      role="img"
      aria-label=${t(locale, 'progress.chart_aria', { metric: metricLabel })}
      data-testid="progress-svg"
    >
      <line class="chart-grid" x1=${padLeft} y1=${padTop} x2=${vbW - padRight} y2=${padTop} />
      <line class="chart-grid" x1=${padLeft} y1=${(padTop + plotH / 2).toFixed(1)} x2=${vbW - padRight} y2=${(padTop + plotH / 2).toFixed(1)} />
      <line class="chart-baseline" x1=${padLeft} y1=${baselineY} x2=${vbW - padRight} y2=${baselineY} />

      <text class="chart-axis-y" x=${padLeft - 6} y=${padTop + 3} text-anchor="end">${maxLabel}</text>
      <text class="chart-axis-y" x=${padLeft - 6} y=${(padTop + plotH / 2 + 3).toFixed(1)} text-anchor="end">${midLabel}</text>

      ${days.map((d, idx) => {
        const cx = padLeft + idx * slotW + slotW / 2;
        const barX = cx - barW / 2;
        const val = isKcal ? d.kcal : d.protein;
        const tgt = isKcal ? d.targetKcal : d.targetProtein;
        const isSelected = selectedDay === d.day;
        const isEnd = d.day === endDay;

        const targetY = yFor(tgt);
        let barY = baselineY - 3;
        let barH = 3;
        let barClass = 'chart-bar untracked';

        if (d.tracked) {
          const computedY = yFor(val);
          barH = Math.max(4, baselineY - computedY);
          barY = baselineY - barH;
          if (isKcal) {
            const over = val > tgt;
            barClass = over
              ? (neutral ? 'chart-bar over-neutral' : 'chart-bar over-alert')
              : 'chart-bar kcal';
          } else {
            barClass = d.proteinHit ? 'chart-bar protein hit' : 'chart-bar protein';
          }
        }

        const xLabel = isDense
          ? (labelIndices.has(idx) ? formatDayShort(d.day, locale) : '')
          : formatWeekdayShort(d.day, locale);

        let textAnchor = 'middle';
        let labelX = cx;
        if (isDense && idx === 0) {
          textAnchor = 'start';
          labelX = padLeft;
        } else if (isDense && idx === count - 1) {
          textAnchor = 'end';
          labelX = vbW - padRight;
        }

        return html`
          <g
            key=${d.day}
            class="chart-col ${isSelected ? 'selected' : ''}"
            role="button"
            tabindex="0"
            data-testid="chart-bar-${d.day}"
            data-day=${d.day}
            aria-label="${formatDateLabel(d.day, endDay, locale)}: ${d.tracked ? (isKcal ? `${round0(val)} kcal` : `${formatDecimal1(val, locale)}g`) : t(locale, 'progress.untracked')}"
            onClick=${() => onSelectDay(isSelected ? null : d.day)}
            onKeyDown=${(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSelectDay(isSelected ? null : d.day);
              }
            }}
          >
            ${isSelected
              ? html`
                  <rect
                    class="chart-select-bg"
                    x=${(padLeft + idx * slotW + 1).toFixed(1)}
                    y=${(padTop - 2).toFixed(1)}
                    width=${Math.max(4, slotW - 2).toFixed(1)}
                    height=${(plotH + 22).toFixed(1)}
                    rx="7"
                  />
                `
              : null}

            <rect
              class="chart-hit"
              x=${(padLeft + idx * slotW).toFixed(1)}
              y="0"
              width=${slotW.toFixed(1)}
              height=${vbH}
              fill="transparent"
            />

            <rect
              class=${barClass}
              x=${barX.toFixed(1)}
              y=${barY.toFixed(1)}
              width=${barW.toFixed(1)}
              height=${barH.toFixed(1)}
              rx=${barRx}
            />

            <line
              class="chart-target-tick"
              x1=${(barX - tickPad).toFixed(1)}
              y1=${targetY.toFixed(1)}
              x2=${(barX + barW + tickPad).toFixed(1)}
              y2=${targetY.toFixed(1)}
            />

            ${xLabel
              ? html`
                  <text
                    class="chart-axis-x ${isSelected || isEnd ? 'emphasis' : ''}"
                    x=${labelX.toFixed(1)}
                    y=${vbH - 7}
                    text-anchor=${textAnchor}
                  >
                    ${xLabel}
                  </text>
                `
              : null}
          </g>
        `;
      })}
    </svg>
  `;
}

export function Progress({
  entries,
  dayMetaList,
  profiles,
  endDay,
  todayStr,
  prefs,
  locale = DEFAULT_LOCALE,
  onJumpToDay,
  onClose,
}) {
  const [period, setPeriod] = useState(7); // 7 | 30
  const [metric, setMetric] = useState('kcal'); // 'kcal' | 'protein'
  const [selectedDay, setSelectedDay] = useState(null);
  const [expandedWeeks, setExpandedWeeks] = useState({});

  const neutral = prefs.neutralColors !== false;
  const showSatSalt = Boolean(prefs.showSatSalt);

  const summary = useMemo(
    () => summarizePeriod(entries, dayMetaList, profiles, endDay, period),
    [entries, dayMetaList, profiles, endDay, period],
  );

  const activeSelected = useMemo(() => {
    if (!selectedDay) return null;
    return summary.days.find((d) => d.day === selectedDay) || null;
  }, [summary.days, selectedDay]);

  const newestFirstDays = useMemo(() => [...summary.days].reverse(), [summary.days]);

  function handlePeriodChange(nextPeriod) {
    setPeriod(nextPeriod);
    setSelectedDay((cur) => {
      if (!cur) return null;
      return nextPeriod === 30 ? cur : null;
    });
  }

  function toggleWeek(startDay) {
    setExpandedWeeks((prev) => ({ ...prev, [startDay]: !prev[startDay] }));
  }

  const balanceOver = summary.balanceKcal > 0;
  const balanceColorClass = balanceOver
    ? (neutral ? 'over-neutral' : 'over-alert')
    : (summary.balanceKcal < 0 ? 'kcal-tone' : '');

  const carbPct = Math.min(100, (Math.max(0, summary.avgCarbs) / Math.max(1, summary.avgTargetCarbs)) * 100);
  const fatPct = Math.min(100, (Math.max(0, summary.avgFat) / Math.max(1, summary.avgTargetFat)) * 100);

  function renderDayRow(d, nested = false) {
    const deltaCls = d.deltaKcal > 0 ? (neutral ? 'over-neutral' : 'over-alert') : '';
    return html`
      <button
        key=${d.day}
        type="button"
        class="progress-day-row ${nested ? 'nested' : ''}"
        data-testid="progress-day-${d.day}"
        onClick=${() => onJumpToDay(d.day)}
      >
        <span class="progress-day-left">
          <span class="progress-day-date">${formatDateLabel(d.day, todayStr, locale)}</span>
          <span class="progress-day-profile">${d.profileName}</span>
        </span>
        ${d.tracked
          ? html`
              <span class="progress-day-right num">
                <span class="progress-day-kcal-col">
                  <strong class="progress-day-kcal">${formatInt(d.kcal, locale)}</strong>
                  <span class="progress-day-delta ${deltaCls}">${formatSignedInt(d.deltaKcal, locale)}</span>
                </span>
                <span class="entry-p-slot">
                  <span class="entry-p ${d.proteinHit ? 'high' : 'low'} num">${round0(d.protein)}P</span>
                </span>
              </span>
            `
          : html`<span class="progress-day-empty">—</span>`}
      </button>
    `;
  }

  return html`
    <div class="backdrop" data-testid="progress-drawer">
      <div class="sheet drawer progress-drawer">
        <div class="sheet-handle-row progress-header">
          <span class="sheet-title">${t(locale, 'progress.title')}</span>
          <button
            class="icon-btn"
            onClick=${onClose}
            aria-label=${t(locale, 'progress.close_aria')}
            data-testid="progress-close-btn"
          >
            ${IconClose(18)}
          </button>
        </div>

        <div class="sheet-body progress-body">
          <div class="segmented progress-period-seg" role="radiogroup" aria-label=${t(locale, 'progress.period_aria')}>
            <button
              type="button"
              role="radio"
              aria-checked=${period === 7}
              data-testid="period-7"
              class="seg-btn ${period === 7 ? 'active' : ''}"
              onClick=${() => handlePeriodChange(7)}
            >
              ${t(locale, 'progress.period_7')}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked=${period === 30}
              data-testid="period-30"
              class="seg-btn ${period === 30 ? 'active' : ''}"
              onClick=${() => handlePeriodChange(30)}
            >
              ${t(locale, 'progress.period_30')}
            </button>
          </div>

          ${summary.trackedCount === 0
            ? html`
                <section class="progress-card progress-empty" data-testid="progress-empty">
                  <div class="progress-empty-icon">${IconChart(24)}</div>
                  <div class="progress-empty-title">${t(locale, 'progress.empty_title')}</div>
                  <p class="progress-empty-body">${t(locale, 'progress.empty_body')}</p>
                </section>
              `
            : html`
                <section class="progress-card progress-hero" data-testid="progress-balance-card">
                  <div class="progress-hero-grid">
                    <div class="progress-hero-tile">
                      <div class="progress-tile-label">
                        <span class="ring-dot" style="background:var(--kcal-ring)"></span>
                        <span>${t(locale, 'progress.hero_balance')}</span>
                      </div>
                      <div class="progress-tile-val num ${balanceColorClass}" data-testid="progress-balance-kcal">
                        ${formatSignedInt(summary.balanceKcal, locale)}<span class="progress-tile-unit"> kcal</span>
                      </div>
                      <div class="progress-tile-sub num">
                        ${t(locale, 'progress.avg_line', {
                          avg: formatInt(summary.avgKcal, locale),
                          target: formatInt(summary.avgTargetKcal, locale),
                          delta: formatSignedInt(summary.avgDeltaKcal, locale),
                        })}
                      </div>
                      <div class="progress-tile-meta num">
                        ${t(locale, 'progress.tracked_of', {
                          tracked: summary.trackedCount,
                          total: summary.totalDays,
                        })}
                      </div>
                    </div>

                    <div class="progress-hero-tile divider">
                      <div class="progress-tile-label">
                        <span class="ring-dot" style="background:var(--protein)"></span>
                        <span>${t(locale, 'progress.hero_protein')}</span>
                      </div>
                      <div class="progress-tile-val num protein-tone" data-testid="progress-avg-protein">
                        ${round0(summary.avgProtein)}g<span class="progress-tile-unit">${t(locale, 'progress.per_day')}</span>
                      </div>
                      <div class="progress-tile-sub num">
                        ${t(locale, 'progress.protein_target_line', {
                          hit: summary.proteinHitDays,
                          tracked: summary.trackedCount,
                          rate: summary.proteinHitRate,
                        })}
                      </div>
                      <div class="progress-tile-meta num">
                        ${t(locale, 'progress.total_balance', {
                          delta: `${formatSignedDec1(summary.balanceProtein, locale)}g`,
                        })}
                      </div>
                    </div>
                  </div>

                  <div class="hud-macro-pills progress-macro-pills">
                    <div class="macro-pill carbo">
                      <div class="macro-pill-top">
                        <span class="macro-pill-label">
                          <span class="macro-dot carbo"></span>
                          <span>${t(locale, 'oggi.macro_carbs')}</span>
                        </span>
                        <span class="macro-pill-val num">
                          <strong>${round0(summary.avgCarbs)}</strong>/${round0(summary.avgTargetCarbs)}g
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
                          <strong>${round0(summary.avgFat)}</strong>/${round0(summary.avgTargetFat)}g
                        </span>
                      </div>
                      <div class="macro-mini-track">
                        <div class="macro-mini-fill grassi" style="width:${fatPct}%"></div>
                      </div>
                    </div>
                  </div>

                  ${showSatSalt
                    ? html`
                        <div class="progress-sat-salt num" data-testid="progress-sat-salt">
                          ${t(locale, 'progress.avg_sat_salt', {
                            sat: formatDecimal1(summary.avgSatFat, locale),
                            salt: formatDecimal1(summary.avgSalt, locale),
                          })}
                        </div>
                      `
                    : null}
                </section>

                <section class="progress-card progress-chart-card" data-testid="progress-chart">
                  <div class="segmented progress-metric-seg" role="radiogroup" aria-label=${t(locale, 'progress.metric_aria')}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked=${metric === 'kcal'}
                      data-testid="metric-kcal"
                      class="seg-btn ${metric === 'kcal' ? 'active metric-kcal' : ''}"
                      onClick=${() => setMetric('kcal')}
                    >
                      <span class="metric-dot kcal"></span>
                      <span>${t(locale, 'progress.metric_kcal')}</span>
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked=${metric === 'protein'}
                      data-testid="metric-protein"
                      class="seg-btn ${metric === 'protein' ? 'active metric-protein' : ''}"
                      onClick=${() => setMetric('protein')}
                    >
                      <span class="metric-dot protein"></span>
                      <span>${t(locale, 'progress.metric_protein')}</span>
                    </button>
                  </div>

                  <div class="progress-svg-wrap">
                    <${PeriodChart}
                      days=${summary.days}
                      metric=${metric}
                      neutral=${neutral}
                      locale=${locale}
                      selectedDay=${activeSelected?.day || null}
                      onSelectDay=${setSelectedDay}
                      endDay=${endDay}
                    />
                  </div>

                  ${activeSelected
                    ? html`
                        <div class="progress-detail-banner" data-testid="progress-detail-banner">
                          <div class="progress-detail-text">
                            <div class="progress-detail-title">
                              <strong>${formatDateLabel(activeSelected.day, todayStr, locale)}</strong>
                              <span class="progress-detail-sep">·</span>
                              <span class="progress-detail-profile">${activeSelected.profileName}</span>
                            </div>
                            <div class="progress-detail-sub num">
                              ${activeSelected.tracked
                                ? `${formatInt(activeSelected.kcal, locale)} / ${formatInt(activeSelected.targetKcal, locale)} kcal (${formatSignedInt(activeSelected.deltaKcal, locale)}) · ${formatDecimal1(activeSelected.protein, locale)}g P`
                                : t(locale, 'progress.untracked')}
                            </div>
                          </div>
                          <button
                            type="button"
                            class="btn sm progress-open-btn"
                            data-testid="progress-open-day"
                            onClick=${() => onJumpToDay(activeSelected.day)}
                          >
                            ${t(locale, 'progress.open_day')}
                          </button>
                        </div>
                      `
                    : html`<div class="progress-chart-hint">${t(locale, 'progress.chart_hint')}</div>`}
                </section>

                <div class="settings-group-label progress-section-label">
                  ${t(locale, period === 7 ? 'progress.breakdown_days' : 'progress.breakdown_weeks')}
                </div>

                ${period === 7
                  ? html`
                      <section class="progress-card progress-list-card" data-testid="progress-days-list">
                        ${newestFirstDays.map((d) => renderDayRow(d, false))}
                      </section>
                    `
                  : html`
                      <section class="progress-card progress-list-card" data-testid="progress-weeks-list">
                        ${summary.weeks.map((w) => {
                          const isOpen = Boolean(expandedWeeks[w.startDay]);
                          const wDeltaCls = w.balanceKcal > 0 ? (neutral ? 'over-neutral' : 'over-alert') : '';
                          return html`
                            <div key=${w.startDay} class="progress-week-block">
                              <button
                                type="button"
                                class="progress-week-row"
                                aria-expanded=${isOpen}
                                data-testid="progress-week-${w.startDay}"
                                onClick=${() => toggleWeek(w.startDay)}
                              >
                                <span class="progress-week-left">
                                  <span class="progress-week-title">${formatWeekRange(w.startDay, w.endDay, locale)}</span>
                                  <span class="progress-week-sub num">
                                    ${t(locale, 'progress.week_avg_line', {
                                      tracked: w.trackedCount,
                                      total: w.totalDays,
                                      kcal: w.trackedCount ? formatInt(w.avgKcal, locale) : '—',
                                      protein: w.trackedCount ? round0(w.avgProtein) : '—',
                                    })}
                                  </span>
                                </span>
                                <span class="progress-week-right num">
                                  <span class="progress-week-meta">
                                    <strong class="progress-week-bal ${wDeltaCls}">
                                      ${w.trackedCount ? formatSignedInt(w.balanceKcal, locale) : '—'}
                                    </strong>
                                    ${w.trackedCount
                                      ? html`
                                          <span class="progress-week-hits">
                                            ${t(locale, 'progress.week_hits', {
                                              hit: w.proteinHitDays,
                                              tracked: w.trackedCount,
                                            })}
                                          </span>
                                        `
                                      : null}
                                  </span>
                                  <span class="slot-chevron ${isOpen ? 'open' : ''}">${IconChevronDown(14)}</span>
                                </span>
                              </button>

                              ${isOpen
                                ? html`
                                    <div class="progress-week-days">
                                      ${[...w.days].reverse().map((d) => renderDayRow(d, true))}
                                    </div>
                                  `
                                : null}
                            </div>
                          `;
                        })}
                      </section>
                    `}
              `}
        </div>
      </div>
    </div>
  `;
}
