import { createApp } from './http.js';

function log(entry) {
  process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`);
}

let app;
try {
  app = createApp({ env: process.env, log });
} catch (err) {
  log({ level: 'error', msg: 'startup_failed', error: err?.message || String(err) });
  process.exit(1);
}

const port = Number(process.env.PORT || 8080);
const host = process.env.HOST || '0.0.0.0';

try {
  const addr = await app.listen(port, host);
  log({
    level: 'info',
    msg: 'server_started',
    host: typeof addr === 'object' && addr ? addr.address : host,
    port: typeof addr === 'object' && addr ? addr.port : port,
    auth_mode: app.auth.mode,
    db_path: process.env.DB_PATH || '/data/cal.sqlite',
  });
} catch (err) {
  log({ level: 'error', msg: 'listen_failed', error: err?.message || String(err) });
  process.exit(1);
}

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log({ level: 'info', msg: 'shutting_down', signal });
  await app.close();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
