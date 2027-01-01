// Plain IndexedDB wrapper for Cal PWA (zero dependencies).
// Database: cal-db (v1)
// Object stores:
//   foods (keyPath: 'id')
//   entries (keyPath: 'id', index: 'by_day' on 'day')
//   templates (keyPath: 'id')
//   profiles (keyPath: 'id')
//   day_meta (keyPath: 'day')
//   meta (keyPath: 'key')
//   outbox (keyPath: 'op_id')
//   off_cache (keyPath: 'ean')

const DB_NAME = 'cal-db';
const DB_VERSION = 1;

let dbPromise = null;

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

export function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('foods')) {
        db.createObjectStore('foods', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('entries')) {
        const entries = db.createObjectStore('entries', { keyPath: 'id' });
        entries.createIndex('by_day', 'day', { unique: false });
      }
      if (!db.objectStoreNames.contains('templates')) {
        db.createObjectStore('templates', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('profiles')) {
        db.createObjectStore('profiles', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('day_meta')) {
        db.createObjectStore('day_meta', { keyPath: 'day' });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('outbox')) {
        db.createObjectStore('outbox', { keyPath: 'op_id' });
      }
      if (!db.objectStoreNames.contains('off_cache')) {
        db.createObjectStore('off_cache', { keyPath: 'ean' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
  return dbPromise;
}

export async function getAll(storeName) {
  const db = await openDb();
  const tx = db.transaction(storeName, 'readonly');
  const res = await reqToPromise(tx.objectStore(storeName).getAll());
  await txDone(tx);
  return res || [];
}

export async function getOne(storeName, key) {
  const db = await openDb();
  const tx = db.transaction(storeName, 'readonly');
  const res = await reqToPromise(tx.objectStore(storeName).get(key));
  await txDone(tx);
  return res ?? null;
}

export async function putOne(storeName, value) {
  const db = await openDb();
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).put(value);
  await txDone(tx);
  return value;
}

export async function putMany(storeName, values) {
  if (!values || values.length === 0) return;
  const db = await openDb();
  const tx = db.transaction(storeName, 'readwrite');
  const store = tx.objectStore(storeName);
  for (const v of values) store.put(v);
  await txDone(tx);
}

export async function deleteOne(storeName, key) {
  const db = await openDb();
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).delete(key);
  await txDone(tx);
}

export async function getEntriesByDay(day) {
  const db = await openDb();
  const tx = db.transaction('entries', 'readonly');
  const idx = tx.objectStore('entries').index('by_day');
  const res = await reqToPromise(idx.getAll(day));
  await txDone(tx);
  return res || [];
}

export async function getMeta(key, fallback = null) {
  const row = await getOne('meta', key);
  return row ? row.value : fallback;
}

export async function setMeta(key, value) {
  await putOne('meta', { key, value });
}

export async function loadSnapshot() {
  const db = await openDb();
  const names = ['foods', 'entries', 'templates', 'profiles', 'day_meta', 'meta', 'outbox'];
  const tx = db.transaction(names, 'readonly');
  const out = {};
  const tasks = names.map((n) =>
    reqToPromise(tx.objectStore(n).getAll()).then((rows) => {
      out[n] = rows || [];
    })
  );
  await Promise.all(tasks);
  await txDone(tx);
  return out;
}

export async function queueOps(ops) {
  if (!ops || ops.length === 0) return;
  const db = await openDb();
  const tx = db.transaction('outbox', 'readwrite');
  const store = tx.objectStore('outbox');
  for (const op of ops) store.put(op);
  await txDone(tx);
}

export async function clearOutboxOps(opIds) {
  if (!opIds || opIds.length === 0) return;
  const db = await openDb();
  const tx = db.transaction('outbox', 'readwrite');
  const store = tx.objectStore('outbox');
  for (const id of opIds) store.delete(id);
  await txDone(tx);
}

export async function getOffCache(ean) {
  return getOne('off_cache', ean);
}

export async function setOffCache(ean, payload) {
  await putOne('off_cache', { ean, ...payload, cached_at: Date.now() });
}

export async function clearUserStores() {
  const db = await openDb();
  const names = ['foods', 'entries', 'templates', 'profiles', 'day_meta', 'meta', 'outbox'];
  const tx = db.transaction(names, 'readwrite');
  for (const name of names) {
    tx.objectStore(name).clear();
  }
  await txDone(tx);
}
