#!/usr/bin/env node
// Mint a per-user revocable Bearer API key directly into cal.sqlite.
// Prints JSON { ok, id, email, label, key_prefix, token } to stdout ONCE (only SHA-256 hash is stored).
// Cloudflare Workers + D1 users mint keys in Settings -> Chiavi API.
//
// Usage:
//   node scripts/mint-key.mjs --email user@example.com --label agent --db /data/cal.sqlite

import process from 'node:process';
import { generateApiKeyToken } from '../server/auth.js';
import { openDatabase } from '../server/db-node.js';

function parseArgs(argv) {
  const args = { email: '', label: 'agent', db: '/data/cal.sqlite' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--email' && i + 1 < argv.length) args.email = argv[++i];
    else if (a === '--label' && i + 1 < argv.length) args.label = argv[++i];
    else if (a === '--db' && i + 1 < argv.length) args.db = argv[++i];
    else if (a === '-h' || a === '--help') args.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write('Usage: node scripts/mint-key.mjs --email <email> [--label <label>] [--db <path>]\n');
    return;
  }
  const email = String(args.email || '').trim().toLowerCase();
  if (!email || !email.includes('@')) {
    throw new Error('Valid --email is required');
  }
  const label = String(args.label || '').trim().slice(0, 64) || 'agent';

  const db = openDatabase(args.db);
  try {
    const minted = await generateApiKeyToken();
    const key = await db.createApiKey(email, {
      id: `key:${globalThis.crypto.randomUUID()}`,
      label,
      key_prefix: minted.key_prefix,
      key_hash: minted.key_hash,
      created_at: Date.now(),
    });
    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        id: key.id,
        email,
        label: key.label,
        key_prefix: key.key_prefix,
        token: minted.token,
      })}\n`,
    );
  } finally {
    db.close();
  }
}

main().catch((err) => {
  process.stderr.write(`error: ${err.message}\n`);
  process.exit(1);
});
