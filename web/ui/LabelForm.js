// 12-second EU Reg. 1169/2011 Nutrition Label Form.
// Strict single-column vertical package order inside one borderless inset table:
//   Energy -> Fat -> of which saturates -> Carbs -> Protein -> Salt
// Sticky 48px "Save and Add" footer stays pinned above --kb-offset.

import { html, useState, useRef, useEffect } from '../vendor/preact.mjs';
import { numFromRaw, checkMacroSanity, validateFood } from '/core/schema.js';
import { DEFAULT_LOCALE, t } from '../i18n/index.js';
import { makeId } from '../sync.js';
import { IconAlert, IconCheck, IconPlus } from './icons.js';

export function LabelForm({
  slot,
  initialFood = null,
  initialEan = '',
  locale = DEFAULT_LOCALE,
  onSaveAndLog,
}) {
  const isOverride = Boolean(initialFood && (initialFood.source === 'off' || initialFood.barcode));
  const hasMeta = Boolean(initialFood?.brand || initialEan || initialFood?.barcode);
  const defaultServingLabel = t(locale, 'label.serving_label_default');
  const [name, setName] = useState(initialFood?.name || '');
  const [brand, setBrand] = useState(initialFood?.brand || '');
  const [barcode, setBarcode] = useState(initialEan || initialFood?.barcode || '');
  const [showMeta, setShowMeta] = useState(hasMeta);
  const [perUnit, setPerUnit] = useState(initialFood?.per_unit || '100g');
  const [kcal, setKcal] = useState(initialFood?.kcal != null ? String(initialFood.kcal) : '');
  const [fat, setFat] = useState(initialFood?.fat != null ? String(initialFood.fat) : '');
  const [satFat, setSatFat] = useState(initialFood?.sat_fat != null ? String(initialFood.sat_fat) : '');
  const [carbs, setCarbs] = useState(initialFood?.carbs != null ? String(initialFood.carbs) : '');
  const [protein, setProtein] = useState(initialFood?.protein != null ? String(initialFood.protein) : '');
  const [salt, setSalt] = useState(initialFood?.salt != null ? String(initialFood.salt) : '');
  const [servingGrams, setServingGrams] = useState(
    initialFood?.servings?.[0]?.grams != null ? String(initialFood.servings[0].grams) : ''
  );
  const [servingLabel, setServingLabel] = useState(initialFood?.servings?.[0]?.label || defaultServingLabel);
  const [errors, setErrors] = useState([]);

  const formRef = useRef(null);
  const nameRef = useRef(null);
  const kcalRef = useRef(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (initialFood?.name) kcalRef.current?.focus();
      else nameRef.current?.focus();
    }, 60);
    return () => clearTimeout(timer);
  }, []);

  function advanceOnEnter(e) {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const inputs = [...(formRef.current?.querySelectorAll('input[data-eu-step]') || [])];
    const idx = inputs.indexOf(e.target);
    if (idx >= 0 && idx < inputs.length - 1) {
      inputs[idx + 1].focus();
    }
  }

  const parsedPer100 = {
    kcal: numFromRaw(kcal),
    fat: numFromRaw(fat),
    sat_fat: numFromRaw(satFat),
    carbs: numFromRaw(carbs),
    protein: numFromRaw(protein),
    salt: numFromRaw(salt),
  };

  const sanity =
    parsedPer100.kcal != null &&
    parsedPer100.fat != null &&
    parsedPer100.carbs != null &&
    parsedPer100.protein != null
      ? checkMacroSanity(parsedPer100)
      : { ok: true, warnings: [] };

  function handleSubmit(e) {
    e.preventDefault();
    const cleanName = name.trim();
    const sg = numFromRaw(servingGrams);
    const servings =
      sg != null && sg > 0 ? [{ label: servingLabel.trim() || defaultServingLabel, grams: sg }] : [];
    const cleanBarcode = barcode.replace(/\D/g, '') || null;

    const candidate = {
      id: initialFood?.id && initialFood.id.startsWith('food:') ? initialFood.id : makeId('food'),
      name: cleanName,
      brand: brand.trim() || null,
      barcode: cleanBarcode,
      source: isOverride ? 'off_override' : 'custom',
      state: 'ready',
      per_unit: perUnit,
      kcal: parsedPer100.kcal,
      fat: parsedPer100.fat,
      sat_fat: parsedPer100.sat_fat,
      carbs: parsedPer100.carbs,
      protein: parsedPer100.protein,
      salt: parsedPer100.salt,
      servings,
      tags: initialFood?.tags || [],
      last_grams: sg != null && sg > 0 ? sg : 100,
      use_count: (initialFood?.use_count || 0) + 1,
      updated_at: Date.now(),
      deleted_at: null,
    };

    const res = validateFood(candidate);
    if (!res.ok) {
      setErrors(res.errors || [t(locale, 'label.check_required')]);
      return;
    }

    const logGrams = sg != null && sg > 0 ? sg : 100;
    const logUnitLabel = sg != null && sg > 0 ? servingLabel.trim() || defaultServingLabel : perUnit;
    setErrors([]);
    onSaveAndLog(res.food, logGrams, logUnitLabel, slot);
  }

  const opt = t(locale, 'common.optional');

  return html`
    <form
      ref=${formRef}
      onSubmit=${handleSubmit}
      data-testid="label-form"
      style="display:flex;flex-direction:column;flex:1;min-height:0"
    >
      <div class="sheet-body">
        <div class="lf-subtitle-row">
          <span class="lf-subtitle">
            ${barcode ? html`EAN <strong class="num">${barcode}</strong> · ` : null}
            Reg. EU 1169/2011
          </span>
          <div class="segmented inline" role="radiogroup" aria-label=${t(locale, 'label.per_aria')}>
            <button
              type="button"
              role="radio"
              aria-checked=${perUnit === '100g'}
              class="seg-btn ${perUnit === '100g' ? 'active' : ''}"
              onClick=${() => setPerUnit('100g')}
            >
              100g
            </button>
            <button
              type="button"
              role="radio"
              aria-checked=${perUnit === '100ml'}
              class="seg-btn ${perUnit === '100ml' ? 'active' : ''}"
              onClick=${() => setPerUnit('100ml')}
            >
              100ml
            </button>
          </div>
        </div>

        <div class="inset-group">
          <div class="inset-row">
            <label class="inset-label" for="lf-name">${t(locale, 'label.name')}</label>
            <input
              ref=${nameRef}
              id="lf-name"
              data-eu-step="0"
              data-testid="lf-name"
              class="inset-input"
              placeholder=${t(locale, 'label.name_placeholder')}
              value=${name}
              onInput=${(e) => setName(e.target.value)}
              onKeyDown=${advanceOnEnter}
              enterkeyhint="next"
              required
            />
          </div>

          ${showMeta
            ? html`
                <div class="inset-row">
                  <label class="inset-label" for="lf-brand">${t(locale, 'label.brand')}</label>
                  <input
                    id="lf-brand"
                    class="inset-input"
                    placeholder=${opt}
                    value=${brand}
                    onInput=${(e) => setBrand(e.target.value)}
                  />
                </div>
                <div class="inset-row">
                  <label class="inset-label" for="lf-ean">${t(locale, 'label.ean')}</label>
                  <input
                    id="lf-ean"
                    class="inset-input num"
                    inputmode="numeric"
                    placeholder=${opt}
                    value=${barcode}
                    onInput=${(e) => setBarcode(e.target.value)}
                  />
                </div>
              `
            : null}
        </div>

        ${!showMeta
          ? html`
              <button type="button" class="optional-toggle" onClick=${() => setShowMeta(true)}>
                ${IconPlus(15)}
                <span>${t(locale, 'label.meta_toggle')}</span>
              </button>
            `
          : null}

        <div class="inset-group">
          <div class="inset-row">
            <label class="inset-label" for="lf-kcal">${t(locale, 'label.kcal')}</label>
            <input
              ref=${kcalRef}
              id="lf-kcal"
              data-eu-step="1"
              data-testid="lf-kcal"
              class="inset-input num"
              type="text"
              inputmode="decimal"
              enterkeyhint="next"
              placeholder="0"
              value=${kcal}
              onInput=${(e) => setKcal(e.target.value)}
              onKeyDown=${advanceOnEnter}
              required
            />
          </div>

          <div class="inset-row">
            <label class="inset-label" for="lf-fat">${t(locale, 'label.fat')}</label>
            <input
              id="lf-fat"
              data-eu-step="2"
              data-testid="lf-fat"
              class="inset-input num"
              type="text"
              inputmode="decimal"
              enterkeyhint="next"
              placeholder="0"
              value=${fat}
              onInput=${(e) => setFat(e.target.value)}
              onKeyDown=${advanceOnEnter}
              required
            />
          </div>

          <div class="inset-row indent">
            <label class="inset-label" for="lf-sat">${t(locale, 'label.sat_fat')}</label>
            <input
              id="lf-sat"
              data-eu-step="3"
              data-testid="lf-sat"
              class="inset-input num"
              type="text"
              inputmode="decimal"
              enterkeyhint="next"
              placeholder=${opt}
              value=${satFat}
              onInput=${(e) => setSatFat(e.target.value)}
              onKeyDown=${advanceOnEnter}
            />
          </div>

          <div class="inset-row">
            <label class="inset-label" for="lf-carbs">${t(locale, 'label.carbs')}</label>
            <input
              id="lf-carbs"
              data-eu-step="4"
              data-testid="lf-carbs"
              class="inset-input num"
              type="text"
              inputmode="decimal"
              enterkeyhint="next"
              placeholder="0"
              value=${carbs}
              onInput=${(e) => setCarbs(e.target.value)}
              onKeyDown=${advanceOnEnter}
              required
            />
          </div>

          <div class="inset-row">
            <label class="inset-label" for="lf-protein">${t(locale, 'label.protein')}</label>
            <input
              id="lf-protein"
              data-eu-step="5"
              data-testid="lf-protein"
              class="inset-input num"
              type="text"
              inputmode="decimal"
              enterkeyhint="next"
              placeholder="0"
              value=${protein}
              onInput=${(e) => setProtein(e.target.value)}
              onKeyDown=${advanceOnEnter}
              required
            />
          </div>

          <div class="inset-row">
            <label class="inset-label" for="lf-salt">${t(locale, 'label.salt')}</label>
            <input
              id="lf-salt"
              data-eu-step="6"
              data-testid="lf-salt"
              class="inset-input num"
              type="text"
              inputmode="decimal"
              enterkeyhint="next"
              placeholder=${opt}
              value=${salt}
              onInput=${(e) => setSalt(e.target.value)}
              onKeyDown=${advanceOnEnter}
            />
          </div>
        </div>

        <div class="inset-group">
          <div class="inset-row">
            <label class="inset-label" for="lf-sg">${t(locale, 'label.serving_grams')}</label>
            <input
              id="lf-sg"
              data-eu-step="7"
              data-testid="lf-serving-grams"
              class="inset-input num"
              type="text"
              inputmode="decimal"
              enterkeyhint="done"
              placeholder=${t(locale, 'label.serving_grams_placeholder')}
              value=${servingGrams}
              onInput=${(e) => setServingGrams(e.target.value)}
            />
          </div>
          <div class="inset-row">
            <label class="inset-label" for="lf-sl">${t(locale, 'label.serving_label')}</label>
            <input
              id="lf-sl"
              class="inset-input"
              placeholder=${t(locale, 'label.serving_label_placeholder')}
              value=${servingLabel}
              onInput=${(e) => setServingLabel(e.target.value)}
            />
          </div>
        </div>

        ${!sanity.ok
          ? html`
              <div class="guardrail-pill">
                <span class="guardrail-text">${IconAlert(14)}<span>${t(locale, 'label.verify_values', { warnings: sanity.warnings.join(' · ') })}</span></span>
              </div>
            `
          : null}

        ${errors.length > 0 ? html`<div class="error-box">${errors.join(' · ')}</div>` : null}
      </div>

      <div class="sheet-footer">
        <button type="submit" class="btn primary tall full" data-testid="lf-submit">
          <span>${t(locale, 'label.submit')}</span>
          ${IconCheck(16)}
        </button>
      </div>
    </form>
  `;
}
