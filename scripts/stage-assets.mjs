#!/usr/bin/env node
// Stages static PWA assets into .wrangler-assets/ for Cloudflare Workers Static Assets.
// Copies web/ (incl. web/i18n/*), src/core/, and all data/base-foods-*.json catalogs.
// Zero dependencies; stdlib fs only.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '.wrangler-assets');
const DATA_DIR = path.join(ROOT, 'data');

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

fs.cpSync(path.join(ROOT, 'web'), OUT, { recursive: true });
fs.mkdirSync(path.join(OUT, 'core'), { recursive: true });
fs.cpSync(path.join(ROOT, 'src', 'core'), path.join(OUT, 'core'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'data'), { recursive: true });

const catalogs = fs
  .readdirSync(DATA_DIR)
  .filter((f) => /^base-foods-[a-z]{2}\.json$/.test(f))
  .sort();

for (const file of catalogs) {
  fs.copyFileSync(path.join(DATA_DIR, file), path.join(OUT, 'data', file));
}

process.stdout.write(
  `Staged static assets into ${path.relative(ROOT, OUT)}/ (${catalogs.length} food catalogs: ${catalogs.join(', ')})\n`,
);
