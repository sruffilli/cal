// Optimistic local-first sync engine for Cal PWA.
// Uses fetch(url, { redirect: 'manual' }) so expired Cloudflare Access sessions
// produce opaqueredirect or 401 instead of wiping state or hanging the UI.

import {
  getAll,
  putOne,
  putMany,
  getMeta,
  setMeta,
  queueOps,
  clearOutboxOps,
  clearUserStores,
  getOffCache,
  setOffCache,
} from './db.js';

const OFF_HIT_TTL_MS = 14 * 24 * 3600 * 1000;
const OFF_MISS_TTL_MS = 24 * 3600 * 1000;

export function makeId(prefix = 'id') {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}:${crypto.randomUUID()}`;
  }
  return `${prefix}:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isAuthBlocked(res) {
  if (!res) return false;
  return res.type === 'opaqueredirect' || res.status === 401 || res.status === 302 || res.status === 303;
}

export function createSyncEngine({ onStateChange, onPulled } = {}) {
  let activeLocale = 'en';
  let state = {
    status: 'idle', // 'idle' | 'syncing' | 'ok' | 'offline' | 'auth_expired' | 'error'
    authExpired: false,
    syncPaused: false,
    pendingCount: 0,
    lastSyncAt: 0,
    userEmail: null,
    lastError: null,
  };
  let inflight = null;

  function emit(patch) {
    state = { ...state, ...patch };
    if (onStateChange) onStateChange({ ...state });
  }

  async function refreshPendingCount() {
    const outbox = await getAll('outbox');
    emit({ pendingCount: outbox.length });
    return outbox.length;
  }

  async function safeApiFetch(url, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (options.body && !headers['content-type']) {
      headers['content-type'] = 'application/json';
    }
    const res = await fetch(url, {
      ...options,
      headers,
      credentials: 'include',
      redirect: 'manual',
    });
    if (isAuthBlocked(res)) {
      emit({
        status: 'auth_expired',
        authExpired: true,
        syncPaused: true,
        lastError: 'auth_expired',
      });
      const err = new Error('auth_expired');
      err.code = 'auth_expired';
      throw err;
    }
    return res;
  }

  async function applyIncomingStore(storeName, incoming, keyField = 'id') {
    if (!Array.isArray(incoming) || incoming.length === 0) return;
    const existingList = await getAll(storeName);
    const existingMap = new Map(existingList.map((r) => [r[keyField], r]));
    const toPut = [];
    for (const row of incoming) {
      if (!row || !row[keyField]) continue;
      const cur = existingMap.get(row[keyField]);
      if (!cur || (row.updated_at || 0) >= (cur.updated_at || 0)) {
        toPut.push(row);
      }
    }
    if (toPut.length > 0) {
      await putMany(storeName, toPut);
    }
  }

  async function enqueue(kind, record) {
    const op = {
      op_id: makeId('op'),
      kind, // 'foods' | 'entries' | 'templates' | 'profiles' | 'day_meta' | 'user_prefs'
      record,
      created_at: Date.now(),
    };
    await queueOps([op]);
    await refreshPendingCount();
    // Kick off non-blocking background flush when not paused on auth expiry
    if (!state.authExpired) {
      void flushSoon();
    }
  }

  async function enqueueBatch(items) {
    if (!items || items.length === 0) return;
    const ops = items.map(({ kind, record }) => ({
      op_id: makeId('op'),
      kind,
      record,
      created_at: Date.now(),
    }));
    await queueOps(ops);
    await refreshPendingCount();
    if (!state.authExpired) {
      void flushSoon();
    }
  }

  let flushTimer = null;
  function flushSoon(delayMs = 250) {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void syncNow();
    }, delayMs);
  }

  async function syncNow({ force = false } = {}) {
    if (inflight) return inflight;
    if (state.authExpired && !force) return { ok: false, reason: 'auth_expired' };

    inflight = (async () => {
      emit({ status: 'syncing', lastError: null });
      try {
        // 1. Flush outbox via POST /api/sync
        const outbox = await getAll('outbox');
        if (outbox.length > 0) {
          const payload = {
            foods: [],
            entries: [],
            templates: [],
            profiles: [],
            day_meta: [],
            user_prefs: null,
          };
          // Keep latest op per (kind, key) inside one batch to stay compact
          const dedup = new Map();
          let latestPrefs = null;
          for (const op of outbox.sort((a, b) => (a.created_at || 0) - (b.created_at || 0))) {
            if (op.kind === 'user_prefs') {
              if (!latestPrefs || (op.record?.updated_at || 0) >= (latestPrefs.updated_at || 0)) {
                latestPrefs = op.record;
              }
            } else {
              const key = op.kind === 'day_meta' ? op.record?.day : op.record?.id;
              if (key) dedup.set(`${op.kind}:${key}`, op);
            }
          }
          for (const op of dedup.values()) {
            if (Array.isArray(payload[op.kind])) payload[op.kind].push(op.record);
          }
          if (latestPrefs) payload.user_prefs = latestPrefs;

          const body = {};
          if (payload.foods.length) body.foods = payload.foods;
          if (payload.entries.length) body.entries = payload.entries;
          if (payload.templates.length) body.templates = payload.templates;
          if (payload.profiles.length) body.profiles = payload.profiles;
          if (payload.day_meta.length) body.day_meta = payload.day_meta;
          if (payload.user_prefs) body.user_prefs = payload.user_prefs;

          const pushRes = await safeApiFetch('/api/sync', {
            method: 'POST',
            body: JSON.stringify(body),
          });
          if (!pushRes.ok) {
            throw new Error(`sync push failed (${pushRes.status})`);
          }
          await clearOutboxOps(outbox.map((o) => o.op_id));
        }

        // 2. Pull delta via GET /api/sync?since=...
        const lastSyncAt = Number((await getMeta('last_sync_at', 0)) || 0);
        const pullRes = await safeApiFetch(`/api/sync?since=${encodeURIComponent(lastSyncAt)}`);
        if (!pullRes.ok) {
          throw new Error(`sync pull failed (${pullRes.status})`);
        }
        const delta = await pullRes.json();

        await applyIncomingStore('foods', delta.foods, 'id');
        await applyIncomingStore('entries', delta.entries, 'id');
        await applyIncomingStore('templates', delta.templates, 'id');
        await applyIncomingStore('profiles', delta.profiles, 'id');
        await applyIncomingStore('day_meta', delta.day_meta, 'day');

        let prefsUpdated = false;
        if (delta.user_prefs && delta.user_prefs.updated_at != null) {
          const curPrefs = await getMeta('user_prefs', null);
          if (!curPrefs || (delta.user_prefs.updated_at || 0) >= (curPrefs.updated_at || 0)) {
            await setMeta('user_prefs', delta.user_prefs);
            prefsUpdated = true;
          }
        }

        const nextSync = Number(delta.server_time || Date.now());
        await setMeta('last_sync_at', nextSync);
        const pendingCount = await refreshPendingCount();

        emit({
          status: 'ok',
          authExpired: false,
          syncPaused: false,
          lastSyncAt: nextSync,
          pendingCount,
          lastError: null,
        });
        return {
          ok: true,
          pulled:
            (delta.foods?.length || 0) +
            (delta.entries?.length || 0) +
            (delta.templates?.length || 0) +
            (delta.profiles?.length || 0) +
            (delta.day_meta?.length || 0) +
            (prefsUpdated ? 1 : 0),
        };
      } catch (err) {
        if (err && err.code === 'auth_expired') {
          await refreshPendingCount();
          return { ok: false, reason: 'auth_expired' };
        }
        const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
        await refreshPendingCount();
        emit({
          status: offline ? 'offline' : 'error',
          lastError: offline ? 'offline' : err?.message || 'sync_error',
        });
        return { ok: false, reason: offline ? 'offline' : 'error', error: err };
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  async function lookupBarcode(ean) {
    const clean = String(ean || '').replace(/\D/g, '');
    if (!/^\d{8,14}$/.test(clean)) {
      return { found: false, ean: clean, invalid: true };
    }
    // Check local IndexedDB cache first
    const cached = await getOffCache(clean);
    if (cached) {
      const age = Date.now() - (cached.cached_at || 0);
      const ttl = cached.found ? OFF_HIT_TTL_MS : OFF_MISS_TTL_MS;
      if (age < ttl) {
        return { ...cached, localCached: true };
      }
    }
    try {
      const res = await safeApiFetch(`/api/off/barcode/${encodeURIComponent(clean)}`);
      if (res.status === 404) {
        const miss = { found: false, ean: clean };
        await setOffCache(clean, miss);
        return miss;
      }
      if (res.status === 429) {
        const body = await res.json().catch(() => ({}));
        return { found: false, ean: clean, rateLimited: true, retryAfterS: body.retry_after_s || 60 };
      }
      if (!res.ok) {
        return { found: false, ean: clean, upstreamError: true };
      }
      const data = await res.json();
      if (data && data.found && data.food) {
        await setOffCache(clean, data);
        return data;
      }
      const miss = { found: false, ean: clean };
      await setOffCache(clean, miss);
      return miss;
    } catch (err) {
      if (err && err.code === 'auth_expired') {
        return { found: false, ean: clean, authExpired: true };
      }
      return { found: false, ean: clean, offline: true };
    }
  }

  async function searchOff(query, limit = 8, lang = activeLocale) {
    try {
      const res = await safeApiFetch('/api/off/search', {
        method: 'POST',
        body: JSON.stringify({ q: String(query || '').trim(), limit, lang }),
      });
      if (res.status === 429) {
        const body = await res.json().catch(() => ({}));
        return { ok: false, rateLimited: true, retryAfterS: body.retry_after_s || 60, results: [] };
      }
      if (!res.ok) {
        return { ok: false, upstreamError: true, results: [] };
      }
      const data = await res.json();
      return { ok: true, results: Array.isArray(data.results) ? data.results : [] };
    } catch (err) {
      if (err && err.code === 'auth_expired') {
        return { ok: false, authExpired: true, results: [] };
      }
      return { ok: false, offline: true, results: [] };
    }
  }

  async function checkMe() {
    try {
      const res = await safeApiFetch('/api/me');
      if (res.ok) {
        const data = await res.json();
        const verifiedEmail = typeof data.email === 'string' ? data.email.trim().toLowerCase() : null;
        let userSwitched = false;
        if (verifiedEmail) {
          const storedEmail = await getMeta('user_email', null);
          const normStored = typeof storedEmail === 'string' ? storedEmail.trim().toLowerCase() : null;
          if (normStored && normStored !== verifiedEmail) {
            await clearUserStores();
            await setMeta('user_email', verifiedEmail);
            await setMeta('last_sync_at', 0);
            userSwitched = true;
          } else if (!normStored) {
            await setMeta('user_email', verifiedEmail);
          }
        }
        emit({
          userEmail: verifiedEmail,
          authExpired: false,
          syncPaused: false,
          ...(userSwitched ? { lastSyncAt: 0, pendingCount: 0 } : {}),
        });
        return { ...data, email: verifiedEmail, userSwitched };
      }
    } catch {
      /* state already updated if auth_expired; offline keeps local stores intact */
    }
    return null;
  }

  async function saveLocalRecord(storeName, record, syncKind = storeName) {
    await putOne(storeName, record);
    await enqueue(syncKind, record);
  }

  async function listApiKeys() {
    const res = await safeApiFetch('/api/keys');
    if (!res.ok) throw new Error(`keys list failed (${res.status})`);
    return res.json();
  }

  async function createApiKey(label) {
    const res = await safeApiFetch('/api/keys', {
      method: 'POST',
      body: JSON.stringify({ label }),
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw new Error(errBody.error || `key create failed (${res.status})`);
    }
    return res.json();
  }

  async function revokeApiKey(id) {
    const res = await safeApiFetch(`/api/keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) throw new Error(`key revoke failed (${res.status})`);
    return res.json();
  }

  async function pullAndNotify({ force = false } = {}) {
    const res = await syncNow({ force });
    if (res && res.ok && res.pulled > 0 && onPulled) {
      await onPulled();
    }
    return res;
  }

  async function init() {
    const lastSyncAt = Number((await getMeta('last_sync_at', 0)) || 0);
    const pendingCount = await refreshPendingCount();
    emit({ lastSyncAt, pendingCount });

    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        void pullAndNotify();
      });
      window.addEventListener('offline', () => {
        emit({ status: 'offline', lastError: 'offline' });
      });
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        if (state.authExpired) return;
        if (Date.now() - (state.lastSyncAt || 0) < 15_000) return;
        void pullAndNotify();
      });
    }
    return state;
  }

  return {
    init,
    setLocale: (loc) => {
      if (typeof loc === 'string' && loc) activeLocale = loc;
    },
    getState: () => ({ ...state }),
    enqueue,
    enqueueBatch,
    saveLocalRecord,
    syncNow,
    pullAndNotify,
    lookupBarcode,
    searchOff,
    checkMe,
    listApiKeys,
    createApiKey,
    revokeApiKey,
    refreshPendingCount,
  };
}
