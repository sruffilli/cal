// Root Preact application for Cal PWA.
// Local-first IndexedDB state, non-blocking delta sync, SW registration,
// live EN/IT locale switching with per-locale base food catalogs,
// visualViewport keyboard offset handling, and 1-screen + 1-sheet + 1-drawer layout.

import { html, render, useState, useEffect, useMemo, useRef, useCallback } from './vendor/preact.mjs';
import {
  DEFAULT_PREFS,
  DEFAULT_PROFILE,
  defaultSlotForHour,
  computeMacrosForGrams,
  normalizeSlot,
  validateProfileExport,
} from '/core/schema.js';
import { summarizeDay, scaleTemplateItems, mergeProfileImport } from '/core/summary.js';
import { resolveLocale, t } from './i18n/index.js';
import { loadSnapshot, putOne, putMany, setMeta } from './db.js';
import { createSyncEngine, makeId } from './sync.js';
import { requestPersistentStorage } from './device.js';
import { Oggi, slotLabel } from './ui/Oggi.js';
import { Omnibox } from './ui/Omnibox.js';
import { Scanner } from './ui/Scanner.js';
import { LabelForm } from './ui/LabelForm.js';
import { Progress } from './ui/Progress.js';
import { Settings } from './ui/Settings.js';
import { IconBack, IconClose } from './ui/icons.js';

export const APP_VERSION = 'v8';

function localDayString(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftDayString(dayStr, delta) {
  const [y, m, d] = dayStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + delta);
  return localDayString(dt);
}

function App() {
  const todayStr = localDayString();
  const [day, setDay] = useState(todayStr);
  const [baseFoods, setBaseFoods] = useState([]);
  const [personalFoods, setPersonalFoods] = useState([]);
  const [entries, setEntries] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [profiles, setProfiles] = useState([DEFAULT_PROFILE]);
  const [dayMetaList, setDayMetaList] = useState([]);
  const [prefs, setPrefs] = useState(DEFAULT_PREFS);
  const [tagDefs, setTagDefs] = useState([]);
  const [isFirstRun, setIsFirstRun] = useState(false);

  const [sheet, setSheet] = useState(null); // null | { view: 'omnibox'|'scanner'|'label', slot, initialQuery?, initialEan?, initialFood?, autoFocus? }
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [progressOpen, setProgressOpen] = useState(false);
  const [lastAddedToast, setLastAddedToast] = useState(null);
  const [globalToast, setGlobalToast] = useState(null);
  const toastTimerRef = useRef(null);

  const [syncState, setSyncState] = useState({
    status: 'idle',
    authExpired: false,
    syncPaused: false,
    pendingCount: 0,
    lastSyncAt: 0,
    userEmail: null,
    lastError: null,
  });
  const [apiKeys, setApiKeys] = useState([]);

  const locale = useMemo(
    () => resolveLocale(prefs.lang, typeof navigator !== 'undefined' ? navigator.language : 'en'),
    [prefs.lang]
  );
  const localeRef = useRef(locale);
  localeRef.current = locale;

  const syncRef = useRef(null);
  const navStackRef = useRef([]);
  const navDepthRef = useRef(0);
  const sheetRef = useRef(null);
  sheetRef.current = sheet;

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale;
    }
    syncRef.current?.setLocale(locale);
  }, [locale]);

  // Dynamically load bundled base food catalog matching the active locale (cached by SW)
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch(`/data/base-foods-${locale}.json`, { credentials: 'include' });
        if (res.ok) {
          const data = await res.json();
          if (alive && Array.isArray(data.foods)) {
            setBaseFoods(data.foods);
          }
        }
      } catch {
        /* offline before first cache */
      }
    })();
    return () => {
      alive = false;
    };
  }, [locale]);

  const applyNavFrame = useCallback((frame) => {
    if (!frame) {
      setSheet(null);
      setSettingsOpen(false);
      setProgressOpen(false);
      return;
    }
    if (frame.kind === 'settings') {
      setSheet(null);
      setProgressOpen(false);
      setSettingsOpen(true);
      return;
    }
    if (frame.kind === 'progress') {
      setSheet(null);
      setSettingsOpen(false);
      setProgressOpen(true);
      return;
    }
    setSettingsOpen(false);
    setProgressOpen(false);
    setSheet(frame.sheet);
  }, []);

  const pushNavFrame = useCallback(
    (frame) => {
      const nextDepth = navDepthRef.current + 1;
      navStackRef.current = [...navStackRef.current.slice(0, navDepthRef.current), frame];
      navDepthRef.current = nextDepth;
      if (typeof window !== 'undefined' && window.history?.pushState) {
        window.history.pushState({ calDepth: nextDepth }, '');
      }
      applyNavFrame(frame);
    },
    [applyNavFrame]
  );

  const closeAllOverlays = useCallback(() => {
    const depth = navDepthRef.current;
    navStackRef.current = [];
    navDepthRef.current = 0;
    applyNavFrame(null);
    if (depth > 0 && typeof window !== 'undefined' && window.history?.go) {
      window.history.go(-depth);
    }
  }, [applyNavFrame]);

  const stepBackOverlay = useCallback(() => {
    if (navDepthRef.current > 0 && typeof window !== 'undefined' && window.history?.back) {
      window.history.back();
      return;
    }
    setSheet((cur) => (cur ? { ...cur, view: 'omnibox', initialQuery: '', autoFocus: false } : null));
  }, []);

  const reloadLocal = useCallback(async () => {
    const snap = await loadSnapshot();
    const metaMap = new Map((snap.meta || []).map((r) => [r.key, r.value]));
    const activeProfiles = (snap.profiles || [])
      .filter((p) => !p.deleted_at)
      .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));

    // Seamlessly normalize legacy Italian slot IDs from pre-v7 IndexedDB caches
    const normalizedEntries = (snap.entries || []).map((e) =>
      e ? { ...e, slot: normalizeSlot(e.slot) || 'snacks' } : e
    );
    const normalizedTemplates = (snap.templates || [])
      .filter((tpl) => !tpl.deleted_at)
      .map((tpl) => ({
        ...tpl,
        default_slot: tpl.default_slot ? (normalizeSlot(tpl.default_slot) || null) : null,
      }));

    setPersonalFoods(snap.foods || []);
    setEntries(normalizedEntries);
    setTemplates(normalizedTemplates);
    setDayMetaList(snap.day_meta || []);

    if (activeProfiles.length > 0) {
      setProfiles(activeProfiles);
      setIsFirstRun(false);
    } else {
      setProfiles([DEFAULT_PROFILE]);
      setIsFirstRun(true);
    }

    const storedPrefs = metaMap.get('user_prefs');
    if (storedPrefs) {
      setPrefs({ ...DEFAULT_PREFS, ...(storedPrefs.prefs || {}) });
      setTagDefs(Array.isArray(storedPrefs.tags) ? storedPrefs.tags : []);
    }
  }, []);

  const showGlobalToast = useCallback((msg, undoIds = null, extra = null) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setGlobalToast({ msg, undoIds, ...(extra || {}) });
    if (extra?.sticky) return;
    const duration = undoIds && undoIds.length > 0 ? 4000 : 2500;
    toastTimerRef.current = setTimeout(() => {
      setGlobalToast(null);
    }, duration);
  }, []);

  // Init: local DB, sync engine, SW, visualViewport keyboard offset
  useEffect(() => {
    let alive = true;
    const engine = createSyncEngine({
      onStateChange: (st) => {
        if (alive) setSyncState(st);
      },
      onPulled: async () => {
        if (alive) await reloadLocal();
      },
    });
    engine.setLocale(localeRef.current);
    syncRef.current = engine;

    // Read-only test handle for diagnostics/E2E assertions
    window.__calDebug = {
      exportLast: null,
      forceSync: () => engine.syncNow({ force: true }),
      getSyncState: () => engine.getState(),
      getLocale: () => localeRef.current,
    };

    (async () => {
      await reloadLocal();
      void requestPersistentStorage();

      await engine.init();
      const me = await engine.checkMe();
      if (alive && me?.userSwitched) {
        await reloadLocal();
      }
      const syncRes = await engine.syncNow();
      if (alive && syncRes.ok && syncRes.pulled > 0) {
        await reloadLocal();
      }
    })();

    // Service Worker registration (updateViaCache: 'none' bypasses HTTP cache for sw.js)
    const hadSwController = Boolean('serviceWorker' in navigator && navigator.serviceWorker.controller);
    const onSwControllerChange = () => {
      if (!hadSwController || !alive) return;
      showGlobalToast(t(localeRef.current, 'toast.update_ready'), null, {
        actionLabel: t(localeRef.current, 'common.reload'),
        onAction: () => window.location.reload(),
        sticky: true,
      });
    };
    if ('serviceWorker' in navigator && window.location.protocol !== 'file:') {
      navigator.serviceWorker.addEventListener('controllerchange', onSwControllerChange);
      navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {});
    }

    // Android visualViewport keyboard resizing for bottom sheet
    const vv = window.visualViewport;
    const updateKb = () => {
      if (!vv) return;
      const offset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      document.documentElement.style.setProperty('--kb-offset', `${offset}px`);
    };
    if (vv) {
      vv.addEventListener('resize', updateKb);
      vv.addEventListener('scroll', updateKb);
      updateKb();
    }

    if (typeof window !== 'undefined' && window.history?.replaceState) {
      const hasReloadParam = new URLSearchParams(window.location.search || '').has('_r');
      if (hasReloadParam) {
        window.history.replaceState({ calDepth: 0 }, '', '/');
      } else {
        window.history.replaceState({ calDepth: 0 }, '');
      }
    }
    navStackRef.current = [];
    navDepthRef.current = 0;

    const onPopState = (e) => {
      const rawDepth = e.state && typeof e.state.calDepth === 'number' ? e.state.calDepth : 0;
      const targetDepth = Math.max(0, Math.min(rawDepth, navStackRef.current.length));
      navStackRef.current = navStackRef.current.slice(0, targetDepth);
      navDepthRef.current = targetDepth;
      applyNavFrame(targetDepth > 0 ? navStackRef.current[targetDepth - 1] : null);
    };
    window.addEventListener('popstate', onPopState);

    return () => {
      alive = false;
      window.removeEventListener('popstate', onPopState);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('controllerchange', onSwControllerChange);
      }
      if (vv) {
        vv.removeEventListener('resize', updateKb);
        vv.removeEventListener('scroll', updateKb);
      }
    };
  }, [reloadLocal, applyNavFrame, showGlobalToast]);

  const activeProfile = useMemo(() => {
    const dm = dayMetaList.find((m) => m.day === day);
    if (dm) {
      const hit = profiles.find((p) => p.id === dm.profile_id && !p.deleted_at);
      if (hit) return hit;
    }
    return profiles[0] || DEFAULT_PROFILE;
  }, [dayMetaList, day, profiles]);

  const dayEntries = useMemo(
    () => entries.filter((e) => !e.deleted_at && e.day === day),
    [entries, day]
  );

  const summary = useMemo(
    () => summarizeDay(dayEntries, activeProfile, tagDefs),
    [dayEntries, activeProfile, tagDefs]
  );

  const foodMap = useMemo(() => {
    const m = new Map();
    for (const f of baseFoods) m.set(f.id, f);
    for (const f of personalFoods) {
      if (!f.deleted_at) m.set(f.id, f);
    }
    return m;
  }, [baseFoods, personalFoods]);

  async function persistEntries(newEntries, toastText = null, { showGlobal = true } = {}) {
    setEntries((prev) => {
      const map = new Map(prev.map((e) => [e.id, e]));
      for (const ne of newEntries) map.set(ne.id, ne);
      return [...map.values()];
    });
    await putMany('entries', newEntries);
    await syncRef.current.enqueueBatch(newEntries.map((record) => ({ kind: 'entries', record })));
    const ids = newEntries.map((e) => e.id);
    if (toastText) {
      setLastAddedToast({ text: toastText, ids });
      if (showGlobal) showGlobalToast(toastText, ids);
    }
  }

  async function persistFood(food) {
    setPersonalFoods((prev) => {
      const map = new Map(prev.map((f) => [f.id, f]));
      map.set(food.id, food);
      return [...map.values()];
    });
    await putOne('foods', food);
    await syncRef.current.enqueue('foods', food);
  }

  async function handleLogFood(food, grams, unitLabel, slot, { closeAfter = false } = {}) {
    const now = Date.now();
    const canonSlot = normalizeSlot(slot) || defaultSlotForHour(new Date().getHours());
    const macros = computeMacrosForGrams(food, grams);
    const entry = {
      id: makeId('ent'),
      day,
      slot: canonSlot,
      food_id: food.id,
      name: food.name,
      grams,
      unit_label: unitLabel || null,
      kcal: macros.kcal,
      carbs: macros.carbs,
      protein: macros.protein,
      fat: macros.fat,
      sat_fat: macros.sat_fat,
      salt: macros.salt,
      tags: Array.isArray(food.tags) ? food.tags : [],
      template_id: null,
      updated_at: now,
      deleted_at: null,
    };

    const shouldShowGlobal = closeAfter || !sheet || sheet.view !== 'omnibox';
    await persistEntries(
      [entry],
      t(locale, 'toast.added_food', { name: food.name, grams: Math.round(grams) }),
      { showGlobal: shouldShowGlobal }
    );

    if (!String(food.id).startsWith('base:')) {
      await persistFood({
        ...food,
        last_grams: grams,
        use_count: (food.use_count || 0) + 1,
        updated_at: now,
        deleted_at: null,
      });
    }

    if (closeAfter) closeAllOverlays();
  }

  async function handleLogQuickAdd(parsed, slot) {
    const now = Date.now();
    const canonSlot = normalizeSlot(slot) || defaultSlotForHour(new Date().getHours());
    const entry = {
      id: makeId('ent'),
      day,
      slot: canonSlot,
      food_id: null,
      name: parsed.label || t(locale, 'omnibox.quick_add_fallback'),
      grams: null,
      unit_label: null,
      kcal: parsed.kcal || 0,
      carbs: parsed.carbs || 0,
      protein: parsed.protein || 0,
      fat: parsed.fat || 0,
      sat_fat: null,
      salt: null,
      tags: [],
      template_id: null,
      updated_at: now,
      deleted_at: null,
    };
    const shouldShowGlobal = !sheet || sheet.view !== 'omnibox';
    await persistEntries(
      [entry],
      t(locale, 'toast.added_quick', { kcal: Math.round(entry.kcal) }),
      { showGlobal: shouldShowGlobal }
    );
  }

  async function handleLogTemplate(template, factor = 1, slotOverride = null) {
    const targetSlot =
      normalizeSlot(slotOverride) ||
      normalizeSlot(template.default_slot) ||
      defaultSlotForHour(new Date().getHours());
    const now = Date.now();
    const drafts = scaleTemplateItems(template, factor, foodMap);
    const created = drafts.map((d) => ({
      ...d,
      id: makeId('ent'),
      day,
      slot: targetSlot,
      template_id: template.id,
      tags: [...new Set([...(d.tags || []), ...(template.tags || [])])],
      updated_at: now,
      deleted_at: null,
    }));
    if (created.length === 0) return;
    const factorLabel = factor === 0.5 ? '½×' : factor === 2 ? '2×' : '1×';
    const shouldShowGlobal = !sheet || sheet.view !== 'omnibox';
    await persistEntries(
      created,
      t(locale, 'toast.added_template', { name: template.name, factor: factorLabel }),
      { showGlobal: shouldShowGlobal }
    );
  }

  async function handleSaveAndLogLabel(food, grams, unitLabel, slot) {
    await persistFood(food);
    await handleLogFood(food, grams, unitLabel, slot, { closeAfter: true });
  }

  async function handleUndoIds(ids) {
    if (!ids || ids.length === 0) return;
    const now = Date.now();
    const tombstones = [];
    for (const id of ids) {
      const existing = entries.find((e) => e.id === id);
      if (existing) tombstones.push({ ...existing, updated_at: now, deleted_at: now });
    }
    if (tombstones.length === 0) return;
    await persistEntries(tombstones, null, { showGlobal: false });
    setLastAddedToast(null);
    setGlobalToast(null);
  }

  async function handleUpdateEntryGrams(entry, newGrams) {
    const now = Date.now();
    let updated;
    if (entry.grams && entry.grams > 0) {
      const ratio = newGrams / entry.grams;
      updated = {
        ...entry,
        grams: newGrams,
        unit_label: null,
        kcal: Math.round((entry.kcal || 0) * ratio),
        carbs: Math.round((entry.carbs || 0) * ratio * 10) / 10,
        protein: Math.round((entry.protein || 0) * ratio * 10) / 10,
        fat: Math.round((entry.fat || 0) * ratio * 10) / 10,
        sat_fat: entry.sat_fat != null ? Math.round(entry.sat_fat * ratio * 10) / 10 : null,
        salt: entry.salt != null ? Math.round(entry.salt * ratio * 10) / 10 : null,
        updated_at: now,
      };
    } else {
      updated = { ...entry, grams: newGrams, updated_at: now };
    }
    await persistEntries([updated]);
  }

  async function handleDeleteEntry(entry) {
    const now = Date.now();
    await persistEntries([{ ...entry, updated_at: now, deleted_at: now }], null, { showGlobal: false });
    showGlobalToast(t(locale, 'toast.deleted_entry', { name: entry.name }), [entry.id]);
  }

  async function handleDeleteEntries(ids, label = null) {
    if (!ids || ids.length === 0) return;
    const now = Date.now();
    const tombstones = [];
    for (const id of ids) {
      const existing = entries.find((e) => e.id === id);
      if (existing) tombstones.push({ ...existing, updated_at: now, deleted_at: now });
    }
    if (tombstones.length === 0) return;
    await persistEntries(tombstones, null, { showGlobal: false });
    showGlobalToast(label || t(locale, 'toast.deleted_meal'), ids);
  }

  async function handleCopyYesterday(slot, yItems) {
    const now = Date.now();
    const canonSlot = normalizeSlot(slot) || 'snacks';
    const clones = yItems.map((item) => ({
      ...item,
      id: makeId('ent'),
      day,
      slot: canonSlot,
      updated_at: now,
      deleted_at: null,
    }));
    await persistEntries(clones, t(locale, 'toast.copied_yesterday', { slot: slotLabel(locale, canonSlot) }));
  }

  async function handleSaveSlotTemplate(slot, name) {
    const canonSlot = normalizeSlot(slot) || 'snacks';
    const slotItems = summary.bySlot[canonSlot]?.items || [];
    if (slotItems.length === 0) return;
    const now = Date.now();
    const tpl = {
      id: makeId('tpl'),
      name,
      default_slot: canonSlot,
      items: slotItems.map((i) => ({
        food_id: i.food_id,
        name: i.name,
        grams: i.grams ?? 100,
        unit_label: i.unit_label || null,
        kcal: i.kcal,
        carbs: i.carbs,
        protein: i.protein,
        fat: i.fat,
        sat_fat: i.sat_fat ?? null,
        salt: i.salt ?? null,
        tags: i.tags || [],
      })),
      tags: [...new Set(slotItems.flatMap((i) => i.tags || []))],
      updated_at: now,
      deleted_at: null,
    };
    setTemplates((prev) => [...prev, tpl]);
    await putOne('templates', tpl);
    await syncRef.current.enqueue('templates', tpl);
    showGlobalToast(t(locale, 'toast.saved_template', { name }));
  }

  async function handleSelectProfile(profileId) {
    const dm = { day, profile_id: profileId, updated_at: Date.now() };
    setDayMetaList((prev) => [...prev.filter((x) => x.day !== day), dm]);
    await putOne('day_meta', dm);
    await syncRef.current.enqueue('day_meta', dm);
  }

  async function handleSaveProfile(profile) {
    setProfiles((prev) => {
      const dropPlaceholder =
        isFirstRun && prev.length === 1 && prev[0].id === DEFAULT_PROFILE.id && profile.id !== DEFAULT_PROFILE.id;
      const base = dropPlaceholder ? [] : prev.filter((p) => p.id !== profile.id);
      return [...base, profile].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
    });
    setIsFirstRun(false);
    await putOne('profiles', profile);
    await syncRef.current.enqueue('profiles', profile);
  }

  async function handleDeleteProfile(profile) {
    const now = Date.now();
    const tomb = { ...profile, updated_at: now, deleted_at: now };
    setProfiles((prev) => prev.filter((p) => p.id !== profile.id));
    await putOne('profiles', tomb);
    await syncRef.current.enqueue('profiles', tomb);
  }

  async function handleDeleteTemplate(tpl) {
    const now = Date.now();
    const tomb = { ...tpl, updated_at: now, deleted_at: now };
    setTemplates((prev) => prev.filter((x) => x.id !== tpl.id));
    await putOne('templates', tomb);
    await syncRef.current.enqueue('templates', tomb);
  }

  async function saveUserPrefs(nextPrefs, nextTags) {
    const record = { prefs: nextPrefs, tags: nextTags, updated_at: Date.now() };
    setPrefs(nextPrefs);
    setTagDefs(nextTags);
    await setMeta('user_prefs', record);
    await syncRef.current.enqueue('user_prefs', record);
  }

  function handleImportJson(rawText) {
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return { ok: false, message: t(locale, 'toast.import_invalid_json') };
    }
    const validation = validateProfileExport(parsed);
    if (!validation.ok) {
      return {
        ok: false,
        message: t(locale, 'toast.import_invalid_format', { errors: (validation.errors || []).join(', ') }),
      };
    }

    const now = Date.now();
    const current = {
      profiles: isFirstRun ? [] : profiles,
      templates,
      foods: personalFoods,
      tags: tagDefs,
      prefs,
    };
    const merged = mergeProfileImport(current, validation.data, now);

    const nextProfiles = (merged.profiles || []).filter((p) => !p.deleted_at);
    const nextTemplates = (merged.templates || []).filter((tpl) => !tpl.deleted_at);
    const nextFoods = merged.foods || [];
    const nextTags = merged.tags || [];
    const nextPrefs = { ...DEFAULT_PREFS, ...(merged.prefs || {}) };

    if (nextProfiles.length > 0) {
      setProfiles(nextProfiles.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)));
      setIsFirstRun(false);
    }
    setTemplates(nextTemplates);
    setPersonalFoods(nextFoods);
    setTagDefs(nextTags);
    setPrefs(nextPrefs);

    (async () => {
      const ops = [];
      for (const p of merged.profiles || []) {
        await putOne('profiles', p);
        ops.push({ kind: 'profiles', record: p });
      }
      for (const tpl of merged.templates || []) {
        await putOne('templates', tpl);
        ops.push({ kind: 'templates', record: tpl });
      }
      for (const f of merged.foods || []) {
        await putOne('foods', f);
        ops.push({ kind: 'foods', record: f });
      }
      const prefRecord = { prefs: nextPrefs, tags: nextTags, updated_at: now };
      await setMeta('user_prefs', prefRecord);
      ops.push({ kind: 'user_prefs', record: prefRecord });
      await syncRef.current.enqueueBatch(ops);
    })();

    const nextLocale = resolveLocale(nextPrefs.lang, typeof navigator !== 'undefined' ? navigator.language : 'en');
    return {
      ok: true,
      message: t(nextLocale, 'toast.import_ok', {
        profiles: nextProfiles.length,
        templates: nextTemplates.length,
        tags: nextTags.length,
      }),
    };
  }

  function handleExportJson() {
    const payload = {
      version: 1,
      exported_at: Date.now(),
      prefs,
      tags: tagDefs,
      profiles,
      foods: personalFoods.filter((f) => !f.deleted_at),
      templates,
    };
    const json = JSON.stringify(payload, null, 2);
    window.__calDebug.exportLast = payload;
    try {
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `cal-profile-${day}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      /* headless download fallback still keeps __calDebug.exportLast */
    }
    showGlobalToast(t(locale, 'toast.exported_json'));
  }

  function handleReauth() {
    window.location.href = '/';
  }

  async function handleClearAppCache() {
    try {
      if (typeof caches !== 'undefined' && caches.keys) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch {
      /* ignore cache delete failures */
    }
    try {
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && navigator.serviceWorker.getRegistrations) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
    } catch {
      /* ignore SW unregister failures */
    }
    window.location.replace(`/?_r=${Date.now()}`);
  }

  function openOmnibox(slotOverride = null, initialQuery = '', autoFocus = true) {
    const targetSlot = normalizeSlot(slotOverride) || defaultSlotForHour(new Date().getHours());
    setLastAddedToast(null);
    pushNavFrame({
      kind: 'sheet',
      sheet: { view: 'omnibox', slot: targetSlot, initialQuery, autoFocus },
    });
  }

  function openScanner(initialEan = '') {
    const targetSlot = sheetRef.current?.slot || defaultSlotForHour(new Date().getHours());
    pushNavFrame({
      kind: 'sheet',
      sheet: { view: 'scanner', slot: targetSlot, initialEan: typeof initialEan === 'string' ? initialEan : '' },
    });
  }

  function openLabelForm(initialFood = null, initialEan = '') {
    const targetSlot = sheetRef.current?.slot || defaultSlotForHour(new Date().getHours());
    pushNavFrame({
      kind: 'sheet',
      sheet: { view: 'label', slot: targetSlot, initialFood, initialEan },
    });
  }

  async function refreshApiKeys() {
    try {
      const data = await syncRef.current.listApiKeys();
      setApiKeys(Array.isArray(data?.keys) ? data.keys : []);
    } catch {
      /* offline or auth expired */
    }
  }

  async function handleCreateApiKey(label) {
    const res = await syncRef.current.createApiKey(label);
    await refreshApiKeys();
    return res;
  }

  async function handleRevokeApiKey(id) {
    await syncRef.current.revokeApiKey(id);
    await refreshApiKeys();
    showGlobalToast(t(locale, 'toast.key_revoked'));
  }

  function openSettings() {
    pushNavFrame({ kind: 'settings' });
    void refreshApiKeys();
  }

  function openProgress() {
    pushNavFrame({ kind: 'progress' });
  }

  function handleJumpToDay(targetDay) {
    setDay(targetDay);
    closeAllOverlays();
  }

  function updateCurrentSheetSlot(nextSlot) {
    const canonSlot = normalizeSlot(nextSlot) || nextSlot;
    setSheet((cur) => {
      if (!cur) return cur;
      const updated = { ...cur, slot: canonSlot };
      if (navDepthRef.current > 0) {
        const top = navStackRef.current[navDepthRef.current - 1];
        if (top && top.kind === 'sheet') {
          navStackRef.current[navDepthRef.current - 1] = { kind: 'sheet', sheet: updated };
        }
      }
      return updated;
    });
  }

  async function handleSyncTap() {
    if (syncState.authExpired) {
      const res = await syncRef.current.syncNow({ force: true });
      if (!res.ok && res.reason === 'auth_expired') {
        handleReauth();
      } else {
        await reloadLocal();
      }
      return;
    }
    const res = await syncRef.current.syncNow({ force: true });
    if (res.ok) {
      await reloadLocal();
      showGlobalToast(t(locale, 'toast.synced'));
    }
  }

  return html`
    <${Oggi}
      day=${day}
      todayStr=${todayStr}
      onShiftDay=${(d) => setDay((cur) => shiftDayString(cur, d))}
      onGoToday=${() => setDay(todayStr)}
      profiles=${profiles}
      activeProfile=${activeProfile}
      onSelectProfile=${handleSelectProfile}
      summary=${summary}
      allEntries=${entries}
      templates=${templates}
      prefs=${prefs}
      tagDefs=${tagDefs}
      syncState=${syncState}
      locale=${locale}
      onSyncTap=${handleSyncTap}
      onOpenProgress=${openProgress}
      onOpenSettings=${openSettings}
      onOpenOmnibox=${(s, opts) => openOmnibox(s, '', opts?.autoFocus !== false)}
      onOpenScanner=${() => openScanner('')}
      onCopyYesterday=${handleCopyYesterday}
      onUpdateEntryGrams=${handleUpdateEntryGrams}
      onDeleteEntry=${handleDeleteEntry}
      onDeleteEntries=${handleDeleteEntries}
      onSaveSlotTemplate=${handleSaveSlotTemplate}
      isFirstRun=${isFirstRun}
    />

    ${sheet
      ? html`
          <div
            class="backdrop"
            onClick=${(e) => {
              if (e.target === e.currentTarget) closeAllOverlays();
            }}
          >
            <div class="sheet ${sheet.slot ? `slot-theme-${sheet.slot}` : ''}" role="dialog" aria-modal="true">
              <div class="sheet-handle-row ${sheet.view === 'label' ? 'has-back' : ''}">
                <div class="sheet-title-wrap">
                  ${sheet.view === 'label'
                    ? html`
                        <button
                          class="icon-btn"
                          onClick=${stepBackOverlay}
                          aria-label=${t(locale, 'common.back')}
                        >
                          ${IconBack(18)}
                        </button>
                      `
                    : null}
                  <span class="sheet-title">
                    ${sheet.view === 'omnibox'
                      ? t(locale, 'omnibox.title')
                      : sheet.view === 'scanner'
                      ? t(locale, 'scanner.title', { slot: slotLabel(locale, sheet.slot) })
                      : t(locale, 'label.title')}
                  </span>
                </div>
                <button class="icon-btn" onClick=${closeAllOverlays} aria-label=${t(locale, 'common.close')} data-testid="sheet-close-btn">
                  ${IconClose(18)}
                </button>
              </div>

              ${sheet.view === 'omnibox'
                ? html`
                    <${Omnibox}
                      slot=${sheet.slot}
                      onSlotChange=${updateCurrentSheetSlot}
                      initialQuery=${sheet.initialQuery || ''}
                      autoFocus=${sheet.autoFocus !== false}
                      personalFoods=${personalFoods}
                      baseFoods=${baseFoods}
                      templates=${templates}
                      allEntries=${entries}
                      locale=${locale}
                      onLogFood=${handleLogFood}
                      onLogQuickAdd=${handleLogQuickAdd}
                      onLogTemplate=${handleLogTemplate}
                      onOpenScanner=${openScanner}
                      onOpenLabelForm=${(f) => openLabelForm(f, f?.barcode || '')}
                      onSearchOff=${(q) => syncRef.current.searchOff(q, 8, locale)}
                      onUndoLast=${() => lastAddedToast && handleUndoIds(lastAddedToast.ids)}
                      lastAddedToast=${lastAddedToast}
                    />
                  `
                : null}

              ${sheet.view === 'scanner'
                ? html`
                    <${Scanner}
                      slot=${sheet.slot}
                      initialEan=${sheet.initialEan || ''}
                      personalFoods=${personalFoods}
                      locale=${locale}
                      onLookupBarcode=${(ean) => syncRef.current.lookupBarcode(ean)}
                      onLogFood=${handleLogFood}
                      onOpenLabelForm=${(f, ean) => openLabelForm(f, ean || '')}
                    />
                  `
                : null}

              ${sheet.view === 'label'
                ? html`
                    <${LabelForm}
                      slot=${sheet.slot}
                      initialFood=${sheet.initialFood}
                      initialEan=${sheet.initialEan || ''}
                      locale=${locale}
                      onSaveAndLog=${handleSaveAndLogLabel}
                    />
                  `
                : null}
            </div>
          </div>
        `
      : null}

    ${progressOpen
      ? html`
          <${Progress}
            entries=${entries}
            dayMetaList=${dayMetaList}
            profiles=${profiles}
            endDay=${day}
            todayStr=${todayStr}
            prefs=${prefs}
            locale=${locale}
            onJumpToDay=${handleJumpToDay}
            onClose=${closeAllOverlays}
          />
        `
      : null}

    ${settingsOpen
      ? html`
          <${Settings}
            profiles=${profiles}
            templates=${templates}
            prefs=${prefs}
            tagDefs=${tagDefs}
            syncState=${syncState}
            locale=${locale}
            onSaveProfile=${handleSaveProfile}
            onDeleteProfile=${handleDeleteProfile}
            onLogTemplate=${handleLogTemplate}
            onDeleteTemplate=${handleDeleteTemplate}
            onUpdatePrefs=${(p) => saveUserPrefs(p, tagDefs)}
            onSaveTags=${(nextTags) => saveUserPrefs(prefs, nextTags)}
            onImportJson=${handleImportJson}
            onExportJson=${handleExportJson}
            apiKeys=${apiKeys}
            onCreateApiKey=${handleCreateApiKey}
            onRevokeApiKey=${handleRevokeApiKey}
            appVersion=${APP_VERSION}
            onClearCache=${handleClearAppCache}
            onManualSync=${handleSyncTap}
            onReauth=${handleReauth}
            onClose=${closeAllOverlays}
          />
        `
      : null}

    ${globalToast && !sheet
      ? html`
          <div class="global-toast" role="status">
            <span class="global-toast-msg">${globalToast.msg}</span>
            <div class="global-toast-actions">
              ${globalToast.undoIds
                ? html`<button class="link-btn accent" onClick=${() => handleUndoIds(globalToast.undoIds)}>${t(locale, 'omnibox.undo')}</button>`
                : globalToast.actionLabel && globalToast.onAction
                ? html`<button class="link-btn accent" onClick=${globalToast.onAction}>${globalToast.actionLabel}</button>`
                : null}
              <button class="icon-btn" onClick=${() => setGlobalToast(null)} aria-label=${t(locale, 'toast.close_aria')}>
                ${IconClose(16)}
              </button>
            </div>
          </div>
        `
      : null}
  `;
}

render(html`<${App} />`, document.getElementById('app'));
