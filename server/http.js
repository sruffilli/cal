// Thin Node.js HTTP adapter bridging node:http <-> Fetch Request/Response
// and serving static PWA files with strict Cache-Control headers & traversal checks.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from '../src/core/schema.js';
import { createAuthVerifier, resolveAuthConfig } from './auth.js';
import { openDatabase } from './db-node.js';
import { DEFAULT_OFF_USER_AGENT, createOffClient } from './off.js';
import { handleApi, jsonResponse } from './router.js';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(SERVER_DIR, '..');
const WEB_DIR = path.join(APP_ROOT, 'web');
const CORE_DIR = path.join(APP_ROOT, 'src', 'core');
const DATA_DIR = path.join(APP_ROOT, 'data');

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
});

function defaultLog(entry) {
  process.stdout.write(`${JSON.stringify(entry)}\n`);
}

function sendText(res, status, text) {
  const payload = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': payload.length,
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

function loadBaseFoodsByLocale(dataDir) {
  const map = {};
  for (const loc of SUPPORTED_LOCALES) {
    try {
      const p = path.join(dataDir, `base-foods-${loc}.json`);
      if (!fs.existsSync(p)) {
        map[loc] = [];
        continue;
      }
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      map[loc] = Array.isArray(parsed?.foods) ? parsed.foods : [];
    } catch {
      map[loc] = [];
    }
  }
  return map;
}

function safeResolve(baseDir, relPath) {
  const normalizedBase = path.resolve(baseDir);
  const resolved = path.resolve(normalizedBase, relPath);
  if (resolved !== normalizedBase && !resolved.startsWith(normalizedBase + path.sep)) {
    return null;
  }
  return resolved;
}

function hasTraversalSegment(rawPath, decodedPath) {
  if (rawPath.includes('..') || rawPath.includes('\\') || rawPath.includes('\0')) return true;
  if (decodedPath.includes('..') || decodedPath.includes('\\') || decodedPath.includes('\0')) return true;
  return false;
}

function serveFile(req, res, filePath, { contentType, cacheControl }) {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      sendText(res, 404, 'Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime = contentType || MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': cacheControl,
      'Content-Length': stat.size,
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) sendText(res, 500, 'Read error');
      else res.destroy();
    });
    stream.pipe(res);
  });
}

async function nodeReqToFetchRequest(req, rawUrl) {
  const url = `http://localhost${rawUrl}`;
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v == null) continue;
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item);
    } else {
      headers.set(k, v);
    }
  }
  let body = undefined;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    body = Buffer.concat(chunks);
  }
  return new Request(url, { method: req.method, headers, body });
}

async function writeFetchResponse(res, response) {
  const buf = Buffer.from(await response.arrayBuffer());
  const outHeaders = {};
  response.headers.forEach((v, k) => {
    outHeaders[k] = v;
  });
  outHeaders['content-length'] = String(buf.length);
  res.writeHead(response.status, outHeaders);
  res.end(buf);
}

export function createApp(options = {}) {
  const env = options.env || {};
  const now = options.now || (() => Date.now());
  const log = options.log || defaultLog;
  const webDir = options.webDir || WEB_DIR;
  const coreDir = options.coreDir || CORE_DIR;
  const dataDir = options.dataDir || DATA_DIR;

  const authConfig = resolveAuthConfig({
    env,
    allowDevAuth: options.allowDevAuth,
    cfTeamDomain: options.cfTeamDomain,
    cfAud: options.cfAud,
    devUserEmail: options.devUserEmail,
    jwksUrl: options.jwksUrl,
  });

  const auth = createAuthVerifier(authConfig, {
    jwksFetch: options.jwksFetch || globalThis.fetch,
    now,
    clockSkewSec: options.clockSkewSec ?? 30,
    jwksRefreshCooldownMs: options.jwksRefreshCooldownMs ?? 30_000,
  });

  const dbPath = options.dbPath ?? env.DB_PATH ?? '/data/cal.sqlite';
  const db = openDatabase(dbPath, { now });
  const baseFoodsByLocale = loadBaseFoodsByLocale(dataDir);
  const baseFoods = baseFoodsByLocale[DEFAULT_LOCALE]?.length
    ? baseFoodsByLocale[DEFAULT_LOCALE]
    : (baseFoodsByLocale.it || []);

  const offUserAgent = options.offUserAgent ?? env.OFF_USER_AGENT ?? DEFAULT_OFF_USER_AGENT;
  const off = createOffClient({
    db,
    offFetch: options.offFetch || globalThis.fetch,
    userAgent: offUserAgent,
    now,
  });

  function handleStatic(req, res, rawPathname, pathname) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendText(res, 405, 'Method not allowed');
      return;
    }
    if (hasTraversalSegment(rawPathname, pathname)) {
      sendText(res, 403, 'Forbidden');
      return;
    }
    if (pathname === '/') {
      serveFile(req, res, path.join(webDir, 'index.html'), {
        contentType: 'text/html; charset=utf-8',
        cacheControl: 'no-store',
      });
      return;
    }
    if (pathname === '/manifest.webmanifest') {
      serveFile(req, res, path.join(webDir, 'manifest.webmanifest'), {
        contentType: 'application/manifest+json; charset=utf-8',
        cacheControl: 'private',
      });
      return;
    }
    if (pathname === '/sw.js') {
      serveFile(req, res, path.join(webDir, 'sw.js'), {
        contentType: 'application/javascript; charset=utf-8',
        cacheControl: 'no-store, no-cache, must-revalidate',
      });
      return;
    }
    if (pathname === '/AGENTS.md' || pathname === '/agents.md') {
      serveFile(req, res, path.join(webDir, 'AGENTS.md'), {
        contentType: 'text/markdown; charset=utf-8',
        cacheControl: 'private, no-cache',
      });
      return;
    }
    const baseFoodsMatch = /^\/data\/base-foods-([a-z]{2})\.json$/.exec(pathname);
    if (baseFoodsMatch && SUPPORTED_LOCALES.includes(baseFoodsMatch[1])) {
      serveFile(req, res, path.join(dataDir, `base-foods-${baseFoodsMatch[1]}.json`), {
        contentType: 'application/json; charset=utf-8',
        cacheControl: 'private, no-cache',
      });
      return;
    }
    if (pathname.startsWith('/icons/')) {
      const rel = pathname.slice('/icons/'.length);
      const target = safeResolve(path.join(webDir, 'icons'), rel);
      if (!target) { sendText(res, 403, 'Forbidden'); return; }
      serveFile(req, res, target, { cacheControl: 'private, max-age=86400' });
      return;
    }
    if (pathname.startsWith('/core/')) {
      const rel = pathname.slice('/core/'.length);
      const target = safeResolve(coreDir, rel);
      if (!target) { sendText(res, 403, 'Forbidden'); return; }
      serveFile(req, res, target, {
        contentType: pathname.endsWith('.js') || pathname.endsWith('.mjs')
          ? 'application/javascript; charset=utf-8'
          : undefined,
        cacheControl: 'private, no-cache',
      });
      return;
    }
    if (
      pathname.startsWith('/vendor/') ||
      pathname.startsWith('/ui/') ||
      pathname.startsWith('/i18n/') ||
      /^\/[^/]+\.(?:js|mjs|css)$/.test(pathname)
    ) {
      const target = safeResolve(webDir, pathname.slice(1));
      if (!target) { sendText(res, 403, 'Forbidden'); return; }
      serveFile(req, res, target, { cacheControl: 'private, no-cache' });
      return;
    }
    sendText(res, 404, 'Not found');
  }

  const server = http.createServer(async (req, res) => {
    const startMs = Date.now();
    const rawUrl = req.url || '/';
    const qIdx = rawUrl.indexOf('?');
    const rawPathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;

    let pathname;
    try {
      pathname = decodeURIComponent(rawPathname);
    } catch {
      await writeFetchResponse(res, jsonResponse({ error: 'bad_request' }, 400));
      return;
    }

    try {
      if (pathname.startsWith('/api/')) {
        const fetchReq = await nodeReqToFetchRequest(req, rawUrl);
        const response = await handleApi(fetchReq, {
          db,
          auth,
          off,
          baseFoods,
          baseFoodsByLocale,
          now,
          clientIp: req.socket?.remoteAddress || 'unknown',
          agentAuthFailMax: options.agentAuthFailMax,
          agentKeyMaxReqs: options.agentKeyMaxReqs,
        });
        await writeFetchResponse(res, response);
      } else {
        handleStatic(req, res, rawPathname, pathname);
      }
    } catch (err) {
      log({
        level: 'error',
        msg: 'unhandled_request_error',
        method: req.method,
        path: rawPathname,
        error: err?.message || String(err),
      });
      if (!res.headersSent) {
        await writeFetchResponse(res, jsonResponse({ error: 'internal_error' }, 500));
      } else {
        res.destroy();
      }
    } finally {
      if (pathname.startsWith('/api/') && pathname !== '/api/health') {
        log({
          level: 'info',
          msg: 'http_request',
          method: req.method,
          path: pathname,
          status: res.statusCode,
          duration_ms: Date.now() - startMs,
        });
      }
    }
  });

  return {
    server,
    db,
    auth,
    off,
    listen(port = 8080, host = '0.0.0.0') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.removeListener('error', reject);
          resolve(server.address());
        });
      });
    },
    close() {
      return new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => {
          db.close();
          resolve();
        });
      });
    },
  };
}
