#!/usr/bin/env node
// Stage 0 zero-PII and secret scanner for tests/run.sh.
// Scans all non-binary repository files (excluding this scanner itself).

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SELF_PATH = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF_PATH), '..');
const SELF_REL = path.relative(ROOT, SELF_PATH);

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.wrangler',
  '.wrangler-assets',
  'data-vol',
]);

const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.woff', '.woff2',
  '.ttf', '.otf', '.pdf', '.zip', '.gz', '.sqlite', '.db',
]);

const FORBIDDEN_PATTERNS = [
  // Personal identity / email
  { label: 'personal_name_1', re: /simone/i },
  { label: 'personal_name_2', re: /ruffilli/i },
  { label: 'personal_handle', re: /ilruffo/i },
  { label: 'gmail_address', re: /@gmail\.com/i },
  // Personal domains / hosts / LAN
  { label: 'personal_domain', re: /1010010\.it/i },
  { label: 'personal_host_1', re: /babbage/i },
  { label: 'personal_tailnet', re: /tail502a7/i },
  { label: 'personal_host_2', re: /\bjolly\b/i },
  { label: 'personal_host_3', re: /\broger\b/i },
  { label: 'lan_ipv4', re: /192\.168\./ },
  // Internal repo / homelab terms
  { label: 'internal_backup', re: /resticprofile/i },
  { label: 'internal_logs', re: /victorialogs/i },
  { label: 'internal_app_1', re: /fitdata/i },
  { label: 'internal_app_2', re: /stretching-pwa/i },
  { label: 'internal_app_3', re: /via-diaz/i },
  { label: 'internal_doc_1', re: /piano-pasti/i },
  { label: 'internal_profile', re: /simone-profile/i },
  { label: 'internal_path', re: /~\/git\/vault/i },
  // Personal brands / medical / numbered meal strings
  { label: 'personal_brand_1', re: /conad/i },
  { label: 'personal_brand_2', re: /orogel/i },
  { label: 'personal_brand_3', re: /barilla/i },
  { label: 'medical_1', re: /\bafib\b/i },
  { label: 'medical_2', re: /dislipidemia/i },
  { label: 'medical_3', re: /colangite/i },
  { label: 'numbered_dish', re: /piatto [0-9]/i },
  // Secret tokens
  { label: 'api_key_token', re: /cal_[A-Za-z0-9_-]{20,}/ },
];

const CONFIG_FILES = new Set([
  'wrangler.example.jsonc',
  '.env.example',
  'docker-compose.yml',
]);

const FORBIDDEN_FILES = new Set([
  '.env',
  'wrangler.jsonc',
]);

const HEX32_RE = /\b[a-f0-9]{32}\b/gi;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.isFile()) {
      out.push(path.relative(ROOT, full));
    }
  }
  return out;
}

function listTrackedFiles() {
  try {
    const out = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' });
    const files = out.split('\n').map((s) => s.trim()).filter(Boolean);
    return files;
  } catch {
    return [];
  }
}

const hits = [];

const trackedFiles = listTrackedFiles();
const trackedSet = new Set(trackedFiles);

// Fail if forbidden secret/config files are tracked by git.
for (const rel of trackedFiles) {
  if (FORBIDDEN_FILES.has(path.basename(rel)) || /^\.env\.(?!example$).+/.test(path.basename(rel))) {
    hits.push(`${rel}: forbidden secret/config file is tracked in git`);
  }
}

const allFiles = new Set([...walk(ROOT), ...trackedFiles]);
for (const rel of [...allFiles].sort()) {
  if (rel === SELF_REL) continue;
  // Skip untracked/gitignored local config files (e.g. live wrangler.jsonc, .env);
  // tracked copies are already rejected above.
  if (
    !trackedSet.has(rel) &&
    (FORBIDDEN_FILES.has(path.basename(rel)) || /^\.env\.(?!example$).+/.test(path.basename(rel)))
  ) {
    continue;
  }
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) continue;
  const ext = path.extname(rel).toLowerCase();
  if (BINARY_EXTS.has(ext)) continue;

  const buf = fs.readFileSync(full);
  // Skip any unexpected binary file containing NUL bytes.
  if (buf.includes(0)) continue;
  const text = buf.toString('utf8');
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const pat of FORBIDDEN_PATTERNS) {
      if (pat.re.test(line)) {
        hits.push(`${rel}:${i + 1} [${pat.label}]`);
      }
    }
    if (CONFIG_FILES.has(path.basename(rel))) {
      for (const m of line.matchAll(HEX32_RE)) {
        const hex = m[0];
        if (!/^0+$/.test(hex)) {
          hits.push(`${rel}:${i + 1} [non_placeholder_hex32]`);
        }
      }
    }
  }
}

if (hits.length > 0) {
  console.error(`FAIL: check-no-pii found ${hits.length} issue(s):`);
  for (const h of hits) console.error(`  - ${h}`);
  process.exit(1);
}

console.log(`OK: check-no-pii scanned ${allFiles.size - 1} files (0 hits)`);
