// Service Worker for Cal PWA.
// Cache-first for app shell, /core/*, /i18n/*, and /data/base-foods-*.json.
// STRICTLY bypasses /api/* and /cdn-cgi/* (Cloudflare Access + live sync).

const CACHE_NAME = 'cal-shell-v8';

const SHELL_ASSETS = [
  '/',
  '/styles.css',
  '/app.js',
  '/db.js',
  '/sync.js',
  '/device.js',
  '/manifest.webmanifest',
  '/vendor/preact.mjs',
  '/i18n/index.js',
  '/i18n/en.js',
  '/i18n/it.js',
  '/ui/icons.js',
  '/ui/Oggi.js',
  '/ui/Omnibox.js',
  '/ui/Scanner.js',
  '/ui/LabelForm.js',
  '/ui/Progress.js',
  '/ui/Settings.js',
  '/core/schema.js',
  '/core/parser.js',
  '/core/search.js',
  '/core/summary.js',
  '/data/base-foods-en.json',
  '/data/base-foods-it.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
];

function shouldBypass(url) {
  if (url.origin !== self.location.origin) return true;
  if (url.pathname.startsWith('/api/')) return true;
  if (url.pathname.startsWith('/cdn-cgi/')) return true;
  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          SHELL_ASSETS.map((asset) =>
            fetch(asset, { credentials: 'include', redirect: 'manual', cache: 'reload' }).then((res) => {
              if (res && res.ok && res.type !== 'opaqueredirect') {
                return cache.put(asset, res);
              }
              return undefined;
            })
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (shouldBypass(url)) return;

  // Navigation requests: network-first (bypassing HTTP disk cache) with cached
  // shell fallback so CF Access redirects work naturally while offline still boots instantly.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((res) => {
          if (res && res.ok && !res.redirected && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put('/', copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('/'))
    );
    return;
  }

  // Static shell, /core/*, /i18n/*, /data/base-foods-*.json: cache-first, revalidate in bg.
  event.respondWith(
    caches.match(req).then((cached) => {
      const fetchAndUpdate = fetch(req, { credentials: 'include', redirect: 'manual', cache: 'no-cache' })
        .then((res) => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => null);

      if (cached) {
        // Non-blocking background refresh
        event.waitUntil(fetchAndUpdate);
        return cached;
      }
      return fetchAndUpdate.then((res) => res || Response.error());
    })
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
