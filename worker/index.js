// Cloudflare Workers entrypoint for Cal (100% Free tier: Workers + D1 + Static Assets).
// Delegates all /api/* routes to the shared Fetch router (server/router.js).

import baseFoodsEnData from '../data/base-foods-en.json' with { type: 'json' };
import baseFoodsItData from '../data/base-foods-it.json' with { type: 'json' };
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from '../src/core/schema.js';
import { createAuthVerifier, resolveAuthConfig } from '../server/auth.js';
import { DEFAULT_OFF_USER_AGENT, createOffClient } from '../server/off.js';
import { handleApi, jsonResponse } from '../server/router.js';
import { createD1Store } from './db-d1.js';

const BASE_FOODS_BY_LOCALE = Object.freeze({
  en: Array.isArray(baseFoodsEnData?.foods) ? baseFoodsEnData.foods : [],
  it: Array.isArray(baseFoodsItData?.foods) ? baseFoodsItData.foods : [],
});
const BASE_FOODS = BASE_FOODS_BY_LOCALE[DEFAULT_LOCALE];

function isSupportedBaseFoodsPath(pathname) {
  const m = /^\/data\/base-foods-([a-z]{2})\.json$/.exec(pathname);
  return Boolean(m && SUPPORTED_LOCALES.includes(m[1]));
}

function cacheControlForPath(pathname) {
  if (pathname === '/') return 'no-store';
  if (pathname === '/manifest.webmanifest') return 'private';
  if (pathname === '/sw.js') return 'no-store, no-cache, must-revalidate';
  if (pathname === '/AGENTS.md' || pathname === '/agents.md') return 'private, no-cache';
  if (isSupportedBaseFoodsPath(pathname)) return 'private, no-cache';
  if (pathname.startsWith('/icons/')) return 'private, max-age=86400';
  return 'private, no-cache';
}

function contentTypeOverride(pathname) {
  if (pathname === '/manifest.webmanifest') return 'application/manifest+json; charset=utf-8';
  if (pathname === '/sw.js') return 'application/javascript; charset=utf-8';
  if (pathname === '/AGENTS.md' || pathname === '/agents.md') return 'text/markdown; charset=utf-8';
  if (isSupportedBaseFoodsPath(pathname)) return 'application/json; charset=utf-8';
  return null;
}

function hasTraversal(rawPath, decodedPath) {
  return (
    rawPath.includes('..') ||
    rawPath.includes('\\') ||
    rawPath.includes('\0') ||
    decodedPath.includes('..') ||
    decodedPath.includes('\\') ||
    decodedPath.includes('\0')
  );
}

export function createWorkerHandler({
  jwksFetch,
  offFetch,
  now = () => Date.now(),
  agentAuthFailMax,
  agentKeyMaxReqs,
} = {}) {
  // Reuse auth verifiers per Worker isolate so JWKS keyCache and refresh cooldown persist across requests.
  const verifierCache = new Map();

  function getAuthVerifier(authConfig) {
    const key = `${authConfig.mode}|${authConfig.issuer || ''}|${authConfig.aud || ''}|${authConfig.devUserEmail || ''}`;
    let auth = verifierCache.get(key);
    if (!auth) {
      auth = createAuthVerifier(authConfig, {
        jwksFetch: jwksFetch || globalThis.fetch,
        now,
      });
      verifierCache.set(key, auth);
    }
    return auth;
  }

  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        return jsonResponse({ error: 'bad_request' }, 400);
      }

      if (hasTraversal(url.pathname, pathname)) {
        return new Response('Forbidden', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }

      if (pathname.startsWith('/api/')) {
        let authConfig;
        try {
          authConfig = resolveAuthConfig({ env });
        } catch (err) {
          return jsonResponse({ error: 'auth_config_error', message: err.message }, 500);
        }
        const auth = getAuthVerifier(authConfig);
        const db = createD1Store(env.DB, { now });
        const off = createOffClient({
          db,
          offFetch: offFetch || globalThis.fetch,
          userAgent: env.OFF_USER_AGENT || DEFAULT_OFF_USER_AGENT,
          now,
        });
        try {
          return await handleApi(request, {
            db,
            auth,
            off,
            baseFoods: BASE_FOODS,
            baseFoodsByLocale: BASE_FOODS_BY_LOCALE,
            now,
            clientIp: request.headers.get('cf-connecting-ip') || 'unknown',
            agentAuthFailMax,
            agentKeyMaxReqs,
          });
        } catch (err) {
          console.error(JSON.stringify({ level: 'error', msg: 'worker_error', path: pathname, error: err?.message || String(err) }));
          return jsonResponse({ error: 'internal_error' }, 500);
        }
      }

      // Static assets served from Workers Static Assets binding with strict Cache-Control headers.
      if (!env.ASSETS || typeof env.ASSETS.fetch !== 'function') {
        return new Response('Not found', { status: 404 });
      }

      let assetReq = request;
      if (pathname === '/agents.md') {
        const mapped = new URL(request.url);
        mapped.pathname = '/AGENTS.md';
        assetReq = new Request(mapped.toString(), request);
      } else if (pathname === '/AGENTS.md') {
        assetReq = request;
      }

      const assetRes = await env.ASSETS.fetch(assetReq);
      if (assetRes.status === 404) return assetRes;

      const headers = new Headers(assetRes.headers);
      headers.set('Cache-Control', cacheControlForPath(pathname));
      headers.set('X-Content-Type-Options', 'nosniff');
      const ct = contentTypeOverride(pathname);
      if (ct) headers.set('Content-Type', ct);
      return new Response(assetRes.body, { status: assetRes.status, headers });
    },
  };
}

export default createWorkerHandler();
