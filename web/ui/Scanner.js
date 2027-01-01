// Barcode scanner view inside bottom sheet.
// Uses Android Chrome native BarcodeDetector + rear camera (torch/zoom),
// collapses gracefully on camera error with localized copy + auto-focused EAN input.

import { html, useState, useEffect, useRef } from '../vendor/preact.mjs';
import { computeMacrosForGrams, round0 } from '/core/schema.js';
import { DEFAULT_LOCALE, t } from '../i18n/index.js';
import {
  hasBarcodeDetector,
  createBarcodeDetector,
  openRearCamera,
  vibrate,
  acquireWakeLock,
} from '../device.js';
import { IconAlert, IconBarcode } from './icons.js';

function friendlyCameraError(err, locale) {
  const name = err?.name || '';
  const msg = String(err?.message || '').toLowerCase();
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || msg.includes('denied')) {
    return t(locale, 'scanner.cam_denied');
  }
  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    msg.includes('requested device not found') ||
    msg.includes('not found')
  ) {
    return t(locale, 'scanner.cam_unavailable');
  }
  if (name === 'NotReadableError' || msg.includes('in use')) {
    return t(locale, 'scanner.cam_busy');
  }
  return t(locale, 'scanner.cam_unavailable');
}

export function Scanner({
  slot,
  initialEan = '',
  personalFoods,
  locale = DEFAULT_LOCALE,
  onLookupBarcode,
  onLogFood,
  onOpenLabelForm,
}) {
  const videoRef = useRef(null);
  const eanInputRef = useRef(null);
  const camRef = useRef(null);
  const rafRef = useRef(null);
  const busyRef = useRef(false);
  const wakeRef = useRef(null);

  const [manualEan, setManualEan] = useState(initialEan);
  const [statusMsg, setStatusMsg] = useState({ key: 'scanner.status_aim', vars: null });
  const [camErrorKey, setCamErrorKey] = useState(null);
  const [camErrorRaw, setCamErrorRaw] = useState(null);
  const [torchOn, setTorchOn] = useState(false);
  const [zoomOn, setZoomOn] = useState(false);
  const [caps, setCaps] = useState({ torch: false, zoom: false, zoomRange: null });
  const [detectorReady, setDetectorReady] = useState(hasBarcodeDetector());

  const [result, setResult] = useState(null);
  const [missEan, setMissEan] = useState(null);
  const [selectedGrams, setSelectedGrams] = useState(100);
  const [selectedUnit, setSelectedUnit] = useState('100g');
  const [looking, setLooking] = useState(false);

  async function handleEan(rawEan) {
    const clean = String(rawEan || '').replace(/\D/g, '');
    if (!/^\d{8,14}$/.test(clean) || busyRef.current) return;
    busyRef.current = true;
    setLooking(true);
    setMissEan(null);
    setResult(null);
    setStatusMsg({ key: 'scanner.status_searching_ean', vars: { ean: clean } });

    vibrate(40);

    const localHit = personalFoods.find((f) => !f.deleted_at && f.barcode === clean);
    if (localHit) {
      const defServing = localHit.servings?.[0];
      const g = localHit.last_grams || defServing?.grams || 100;
      const ul = localHit.last_grams ? null : defServing?.label || null;
      setSelectedGrams(g);
      setSelectedUnit(ul || '100g');
      setResult({ food: localHit, warnings: [], local: true, ean: clean });
      setStatusMsg({ key: 'scanner.status_found_local', vars: null });
      setLooking(false);
      return;
    }

    const res = await onLookupBarcode(clean);
    setLooking(false);
    if (res && res.found && res.food) {
      const defServing = res.food.servings?.[0];
      const g = defServing?.grams || 100;
      setSelectedGrams(g);
      setSelectedUnit(defServing?.label || '100g');
      setResult({ food: res.food, warnings: res.warnings || [], cached: res.cached, ean: clean });
      setStatusMsg({ key: 'scanner.status_found', vars: null });
    } else if (res && res.rateLimited) {
      setStatusMsg({ key: 'scanner.status_rate_limited', vars: { seconds: res.retryAfterS || 60 } });
      busyRef.current = false;
    } else if (res && res.authExpired) {
      setStatusMsg({ key: 'scanner.status_auth_expired', vars: null });
      setMissEan(clean);
    } else {
      setStatusMsg({ key: 'scanner.status_not_found', vars: null });
      setMissEan(clean);
    }
  }

  function resetScan() {
    setResult(null);
    setMissEan(null);
    setManualEan('');
    setStatusMsg({ key: 'scanner.status_aim', vars: null });
    busyRef.current = false;
  }

  useEffect(() => {
    let active = true;

    async function startCamera() {
      const detector = await createBarcodeDetector();
      if (!active) return;
      if (!detector) {
        setDetectorReady(false);
        setCamErrorKey('scanner.cam_unsupported');
        setTimeout(() => eanInputRef.current?.focus(), 60);
        return;
      }
      setDetectorReady(true);

      try {
        const cam = await openRearCamera();
        if (!active) {
          cam.stop();
          return;
        }
        camRef.current = cam;
        setCaps({ torch: cam.supportsTorch, zoom: cam.supportsZoom, zoomRange: cam.zoomRange });
        if (videoRef.current) {
          videoRef.current.srcObject = cam.stream;
          await videoRef.current.play().catch(() => {});
        }
        wakeRef.current = await acquireWakeLock();

        const tick = async () => {
          if (!active) return;
          if (!busyRef.current && videoRef.current && videoRef.current.readyState >= 2) {
            try {
              const codes = await detector.detect(videoRef.current);
              if (codes && codes.length > 0 && codes[0].rawValue) {
                void handleEan(codes[0].rawValue);
              }
            } catch {
              /* ignore single frame errors */
            }
          }
          rafRef.current = setTimeout(tick, 180);
        };
        void tick();
      } catch (err) {
        if (!active) return;
        setCamErrorRaw(err);
        setTimeout(() => eanInputRef.current?.focus(), 60);
      }
    }

    if (initialEan) {
      void handleEan(initialEan);
    }
    void startCamera();

    return () => {
      active = false;
      if (rafRef.current) clearTimeout(rafRef.current);
      if (camRef.current) {
        camRef.current.stop();
        camRef.current = null;
      }
      if (wakeRef.current) {
        wakeRef.current.release?.().catch(() => {});
        wakeRef.current = null;
      }
    };
  }, []);

  async function toggleTorch() {
    if (!camRef.current) return;
    const next = !torchOn;
    const ok = await camRef.current.setTorch(next);
    if (ok) setTorchOn(next);
  }

  async function toggleZoom() {
    if (!camRef.current || !caps.zoomRange) return;
    const next = !zoomOn;
    const target = next ? Math.min(2, caps.zoomRange.max) : caps.zoomRange.min;
    const ok = await camRef.current.setZoom(target);
    if (ok) setZoomOn(next);
  }

  function confirmAdd(chainNext = false) {
    if (!result?.food) return;
    const g = Number(String(selectedGrams).replace(',', '.')) || 100;
    onLogFood(result.food, g, selectedUnit || `${round0(g)}g`, slot, { closeAfter: !chainNext });
    if (chainNext) {
      resetScan();
    }
  }

  const camErrorText = camErrorKey
    ? t(locale, camErrorKey)
    : camErrorRaw
    ? friendlyCameraError(camErrorRaw, locale)
    : null;
  const statusText = looking ? t(locale, 'scanner.status_searching') : t(locale, statusMsg.key, statusMsg.vars);
  const preview = result?.food ? computeMacrosForGrams(result.food, Number(selectedGrams) || 100) : null;

  return html`
    <div class="sheet-body" data-testid="scanner-view">
      <div class="camera-box ${camErrorText ? 'collapsed' : ''}">
        ${camErrorText
          ? html`
              <div class="camera-placeholder">
                ${IconBarcode(18)}
                <span>${camErrorText}</span>
              </div>
            `
          : html`
              <video ref=${videoRef} playsinline autoplay muted></video>
              <div class="scan-frame"></div>
              <div class="camera-controls">
                ${caps.torch
                  ? html`<button class="cam-ctl-btn" onClick=${toggleTorch}>
                      ${torchOn ? t(locale, 'scanner.torch_on') : t(locale, 'scanner.torch')}
                    </button>`
                  : null}
                ${caps.zoom
                  ? html`<button class="cam-ctl-btn" onClick=${toggleZoom}>
                      ${zoomOn ? '1×' : '2×'}
                    </button>`
                  : null}
              </div>
            `}
      </div>

      ${!camErrorText || looking || result || missEan
        ? html`
            <div class="muted-note" style="text-align:center" data-testid="scanner-status">
              ${statusText}
              ${!detectorReady ? t(locale, 'scanner.manual_mode') : ''}
            </div>
          `
        : null}

      ${result?.food
        ? html`
            <div class="scan-card" data-testid="scan-result-card">
              <div>
                <div class="result-name">
                  ${result.food.name}${result.food.brand ? ` · ${result.food.brand}` : ''}
                </div>
                <div class="result-meta num">
                  EAN ${result.ean} · ${round0(preview.kcal)} kcal · P ${round0(preview.protein)}g · C ${round0(preview.carbs)}g · ${t(locale, 'settings.macro_f')} ${round0(preview.fat)}g
                </div>
              </div>

              ${(result.warnings || []).length > 0
                ? html`
                    <div class="guardrail-pill">
                      <span class="guardrail-text">${IconAlert(14)}<span>${t(locale, 'scanner.verify_label', { warnings: result.warnings.join(', ') })}</span></span>
                    </div>
                  `
                : null}

              <div class="chip-row">
                ${(result.food.servings || []).map(
                  (s) => html`
                    <button
                      key=${s.label}
                      class="chip ${Math.abs(Number(selectedGrams) - s.grams) < 0.5 ? 'active' : ''}"
                      onClick=${() => {
                        setSelectedGrams(s.grams);
                        setSelectedUnit(s.label);
                      }}
                    >
                      ${s.label} (${round0(s.grams)}g)
                    </button>
                  `
                )}
                <button
                  class="chip ${Math.abs(Number(selectedGrams) - 100) < 0.5 ? 'active' : ''}"
                  onClick=${() => {
                    setSelectedGrams(100);
                    setSelectedUnit('100g');
                  }}
                >
                  100g
                </button>
              </div>

              <div class="adjuster-row">
                <input
                  class="input num"
                  type="text"
                  inputmode="decimal"
                  value=${selectedGrams}
                  onInput=${(e) => {
                    setSelectedGrams(e.target.value);
                    setSelectedUnit('');
                  }}
                  aria-label=${t(locale, 'oggi.grams_label')}
                />
                <button class="btn primary" style="flex:1" onClick=${() => confirmAdd(false)} data-testid="scan-confirm-add">
                  ${t(locale, 'common.add')}
                </button>
              </div>

              <div class="grid-2">
                <button class="btn sm" onClick=${() => confirmAdd(true)}>
                  ${t(locale, 'scanner.scan_another')}
                </button>
                <button class="btn sm" onClick=${() => onOpenLabelForm(result.food, result.ean)}>
                  ${t(locale, 'scanner.fix_label')}
                </button>
              </div>
            </div>
          `
        : null}

      ${missEan
        ? html`
            <div class="scan-card" data-testid="scan-miss-card">
              <div class="result-name num">${t(locale, 'scanner.miss_title', { ean: missEan })}</div>
              <div class="result-meta">${t(locale, 'scanner.miss_hint')}</div>
              <button
                class="btn primary full"
                onClick=${() => onOpenLabelForm(null, missEan)}
                data-testid="scan-open-label-form"
              >
                ${t(locale, 'scanner.new_label_cta')}
              </button>
            </div>
          `
        : null}

      <form
        class="search-input-wrap"
        onSubmit=${(e) => {
          e.preventDefault();
          busyRef.current = false;
          void handleEan(manualEan);
        }}
      >
        <input
          ref=${eanInputRef}
          class="input num"
          type="text"
          inputmode="numeric"
          placeholder=${t(locale, 'scanner.manual_placeholder')}
          value=${manualEan}
          onInput=${(e) => setManualEan(e.target.value)}
          data-testid="manual-ean-input"
        />
        <button class="btn primary" type="submit" data-testid="manual-ean-submit">
          ${t(locale, 'common.search')}
        </button>
      </form>
    </div>
  `;
}
