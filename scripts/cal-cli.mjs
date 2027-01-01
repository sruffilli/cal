#!/usr/bin/env node
// Zero-dependency agent CLI for Cal PWA (/api/agent/*).
// Reads CAL_URL, CAL_API_KEY, and optional CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET
// from process env or an optional local .env file (CAL_ENV_FILE or repo-root .env). Always emits pure JSON to stdout.
//
// Commands:
//   context [--day YYYY-MM-DD]
//   search <query> [--off] [--limit N]
//   barcode <ean>
//   log --json '<payload>' | --stdin
//   edit <entry_id> --json '<patch>' | --stdin
//   rm <entry_id>
//   profile <profile_id> [--day YYYY-MM-DD]
//   days [--from YYYY-MM-DD] [--to YYYY-MM-DD]

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ENV_PATH = process.env.CAL_ENV_FILE
  ? path.resolve(process.env.CAL_ENV_FILE)
  : path.resolve(SCRIPT_DIR, '..', '.env');

function loadEnvFallback() {
  const out = {};
  if (!fs.existsSync(ENV_PATH)) return out;
  for (const raw of fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const eq = line.indexOf('=');
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[k] = v;
  }
  return out;
}

function getConfig() {
  const fileEnv = loadEnvFallback();
  const pick = (k) => process.env[k] || fileEnv[k] || '';
  const baseUrl = pick('CAL_URL').replace(/\/+$/, '');
  const apiKey = pick('CAL_API_KEY');
  const cfClientId = pick('CF_ACCESS_CLIENT_ID');
  const cfClientSecret = pick('CF_ACCESS_CLIENT_SECRET');
  if (!baseUrl) throw new Error('CAL_URL is required (set in env or .env)');
  if (!apiKey) throw new Error('CAL_API_KEY is required (set in env or .env)');
  return { baseUrl, apiKey, cfClientId, cfClientSecret };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function localToday() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function apiRequest(cfg, method, urlPath, body = undefined) {
  const headers = {
    Authorization: `Bearer ${cfg.apiKey}`,
    Accept: 'application/json',
  };
  if (cfg.cfClientId && cfg.cfClientSecret) {
    headers['CF-Access-Client-Id'] = cfg.cfClientId;
    headers['CF-Access-Client-Secret'] = cfg.cfClientSecret;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${cfg.baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
    throw new Error(`Redirected by Cloudflare Access (HTTP ${res.status}); check CF_ACCESS_CLIENT_ID/SECRET`);
  }
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Non-JSON response (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}: ${JSON.stringify(json)}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

function parseFlags(args) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (k === 'off' || k === 'stdin') {
        flags[k] = true;
      } else if (i + 1 < args.length) {
        flags[k] = args[++i];
      } else {
        throw new Error(`Missing value for --${k}`);
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

async function readJsonPayload(flags) {
  const raw = flags.stdin ? await readStdin() : flags.json;
  if (!raw) throw new Error('Provide --json <payload> or --stdin');
  return JSON.parse(raw);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === '-h' || cmd === '--help') {
    process.stdout.write(
      'Usage: cal-cli.mjs <context|search|barcode|log|edit|rm|profile|days> [args]\n'
    );
    return;
  }

  const cfg = getConfig();
  const { positional, flags } = parseFlags(rest);
  let result;

  if (cmd === 'context') {
    const day = flags.day || localToday();
    result = await apiRequest(cfg, 'GET', `/api/agent/context?day=${encodeURIComponent(day)}`);
  } else if (cmd === 'search') {
    const q = positional.join(' ').trim();
    const qs = new URLSearchParams({ q });
    if (flags.off) qs.set('off', '1');
    if (flags.limit) qs.set('limit', String(flags.limit));
    result = await apiRequest(cfg, 'GET', `/api/agent/search?${qs.toString()}`);
  } else if (cmd === 'barcode') {
    const ean = (positional[0] || '').trim();
    if (!ean) throw new Error('EAN is required');
    result = await apiRequest(cfg, 'GET', `/api/agent/search?ean=${encodeURIComponent(ean)}`);
  } else if (cmd === 'log') {
    const payload = await readJsonPayload(flags);
    result = await apiRequest(cfg, 'POST', '/api/agent/log', payload);
  } else if (cmd === 'edit') {
    const id = positional[0];
    if (!id) throw new Error('entry_id is required');
    const payload = await readJsonPayload(flags);
    result = await apiRequest(cfg, 'PATCH', `/api/agent/entries/${encodeURIComponent(id)}`, payload);
  } else if (cmd === 'rm') {
    const id = positional[0];
    if (!id) throw new Error('entry_id is required');
    result = await apiRequest(cfg, 'DELETE', `/api/agent/entries/${encodeURIComponent(id)}`);
  } else if (cmd === 'profile') {
    const profileId = positional[0];
    if (!profileId) throw new Error('profile_id is required');
    const day = flags.day || localToday();
    result = await apiRequest(cfg, 'PUT', `/api/agent/day/${encodeURIComponent(day)}/profile`, {
      profile_id: profileId,
    });
  } else if (cmd === 'days') {
    const qs = new URLSearchParams();
    if (flags.from) qs.set('from', flags.from);
    if (flags.to) qs.set('to', flags.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    result = await apiRequest(cfg, 'GET', `/api/agent/days${suffix}`);
  } else {
    throw new Error(`Unknown command: ${cmd}`);
  }

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

main().catch((err) => {
  process.stderr.write(`error: ${err.message}\n`);
  process.exit(1);
});
