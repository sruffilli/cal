// Android Chrome device capabilities for Cal PWA.
// Native BarcodeDetector (ML Kit), rear camera with torch/zoom/focus,
// haptics, wakeLock, and persistent storage request. Zero dependencies.

export const BARCODE_FORMATS = ['ean_13', 'ean_8', 'upc_a'];

export function hasBarcodeDetector() {
  return typeof window !== 'undefined' && 'BarcodeDetector' in window;
}

export async function createBarcodeDetector() {
  if (!hasBarcodeDetector()) return null;
  try {
    if (typeof window.BarcodeDetector.getSupportedFormats === 'function') {
      const supported = await window.BarcodeDetector.getSupportedFormats();
      const desired = BARCODE_FORMATS.filter((f) => supported.includes(f));
      return new window.BarcodeDetector({ formats: desired.length ? desired : BARCODE_FORMATS });
    }
  } catch {
    /* fall through to direct construction */
  }
  try {
    return new window.BarcodeDetector({ formats: BARCODE_FORMATS });
  } catch {
    return null;
  }
}

export async function openRearCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('Fotocamera non disponibile');
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: { ideal: 'environment' },
      width: { ideal: 1280 },
      height: { ideal: 720 },
    },
  });
  const track = stream.getVideoTracks()[0] || null;
  const caps = track && typeof track.getCapabilities === 'function' ? track.getCapabilities() : {};

  // Attempt continuous autofocus when supported
  if (track && caps.focusMode && Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
    track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  }

  return {
    stream,
    track,
    supportsTorch: Boolean(caps.torch),
    supportsZoom: Boolean(caps.zoom && caps.zoom.max > caps.zoom.min),
    zoomRange: caps.zoom ? { min: caps.zoom.min, max: caps.zoom.max, step: caps.zoom.step || 0.1 } : null,
    supportsFocus: Boolean(caps.focusMode && caps.focusMode.includes('continuous')),
    async setTorch(on) {
      if (!track || !caps.torch) return false;
      try {
        await track.applyConstraints({ advanced: [{ torch: Boolean(on) }] });
        return true;
      } catch {
        return false;
      }
    },
    async setZoom(value) {
      if (!track || !caps.zoom) return false;
      try {
        const clamped = Math.max(caps.zoom.min, Math.min(caps.zoom.max, value));
        await track.applyConstraints({ advanced: [{ zoom: clamped }] });
        return true;
      } catch {
        return false;
      }
    },
    stop() {
      for (const t of stream.getTracks()) {
        try {
          t.stop();
        } catch {
          /* ignore */
        }
      }
    },
  };
}

export function vibrate(pattern = 40) {
  try {
    if (navigator.vibrate) navigator.vibrate(pattern);
  } catch {
    /* ignore */
  }
}

export async function acquireWakeLock() {
  try {
    if (navigator.wakeLock && navigator.wakeLock.request) {
      return await navigator.wakeLock.request('screen');
    }
  } catch {
    /* ignore */
  }
  return null;
}

export async function requestPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      return await navigator.storage.persist();
    }
  } catch {
    /* ignore */
  }
  return false;
}
