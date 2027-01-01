#!/usr/bin/env node
// Stages static PWA assets into .wrangler-assets/ for Cloudflare Workers Static Assets.
// Zero dependencies; stdlib fs only.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '.wrangler-assets');

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

fs.cpSync(path.join(ROOT, 'web'), OUT, { recursive: true });
fs.mkdirSync(path.join(OUT, 'core'), { recursive: true });
fs.cpSync(path.join(ROOT, 'src', 'core'), path.join(OUT, 'core'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'data'), { recursive: true });
fs.copyFileSync(
  path.join(ROOT, 'data', 'base-foods-it.json'),
  path.join(OUT, 'data', 'base-foods-it.json'),
);

process.stdout.write(`Staged static assets into ${path.relative(ROOT, OUT)}/\n`);
