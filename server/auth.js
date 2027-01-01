// Unified Web Crypto auth verifier (zero node:* imports).
// Runs identically on Node.js 24+ and Cloudflare Workers.

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function base64UrlToBytes(str) {
  if (typeof str !== 'string' || !str) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(str)) return null;
  const padded = str.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  try {
    const bin = atob(padded + '='.repeat(padLen));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function bytesToBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function parseJsonSegment(b64u) {
  const bytes = base64UrlToBytes(b64u);
  if (!bytes) return null;
  try {
    const parsed = JSON.parse(textDecoder.decode(bytes));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function normalizeIssuer(teamDomain) {
  const cleaned = String(teamDomain || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  if (!cleaned) return '';
  return `https://${cleaned}`;
}

export function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  if (la.length !== lb.length || la.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < la.length; i += 1) {
    diff |= la.charCodeAt(i) ^ lb.charCodeAt(i);
  }
  return diff === 0;
}

export async function hashApiKey(token) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', textEncoder.encode(String(token || '')));
  return bytesToHex(new Uint8Array(digest));
}

export async function generateApiKeyToken() {
  const raw = new Uint8Array(32);
  globalThis.crypto.getRandomValues(raw);
  const token = `cal_${bytesToBase64Url(raw)}`;
  return {
    token,
    key_prefix: token.slice(0, 12),
    key_hash: await hashApiKey(token),
  };
}

export function resolveAuthConfig(options = {}) {
  const env = options.env || {};
  const nodeEnv = env.NODE_ENV ?? '';
  const allowDevAuthRaw = options.allowDevAuth ?? env.ALLOW_DEV_AUTH;
  const allowDevAuth = allowDevAuthRaw === true || allowDevAuthRaw === '1' || allowDevAuthRaw === 'true';
  const cfTeamDomain = String(options.cfTeamDomain ?? env.CF_ACCESS_TEAM_DOMAIN ?? '').trim();
  const cfAud = String(options.cfAud ?? env.CF_ACCESS_AUD ?? '').trim();
  const devUserEmail = String(options.devUserEmail ?? env.DEV_USER_EMAIL ?? '').trim().toLowerCase();

  if (cfTeamDomain && cfAud) {
    const issuer = normalizeIssuer(cfTeamDomain);
    return {
      mode: 'cf_access',
      teamDomain: issuer.replace(/^https:\/\//, ''),
      issuer,
      aud: cfAud,
      jwksUrl: options.jwksUrl || `${issuer}/cdn-cgi/access/certs`,
    };
  }

  if (allowDevAuth) {
    if (!devUserEmail || !devUserEmail.includes('@')) {
      throw new Error('DEV_USER_EMAIL is required (valid email) when ALLOW_DEV_AUTH=1');
    }
    return {
      mode: 'dev',
      devUserEmail,
    };
  }

  if (nodeEnv === 'test' && allowDevAuthRaw !== '0' && allowDevAuthRaw !== false) {
    return {
      mode: 'dev',
      devUserEmail: devUserEmail && devUserEmail.includes('@') ? devUserEmail : 'test@example.com',
    };
  }

  throw new Error(
    'Refusing to start: CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD are required (or set ALLOW_DEV_AUTH=1 with DEV_USER_EMAIL for local dev).',
  );
}

function getHeader(req, name) {
  if (!req || !req.headers) return '';
  if (typeof req.headers.get === 'function') {
    return req.headers.get(name) || '';
  }
  const val = req.headers[name.toLowerCase()];
  return Array.isArray(val) ? (val[0] || '') : (val || '');
}

export function createAuthVerifier(config, {
  jwksFetch = globalThis.fetch,
  now = () => Date.now(),
  clockSkewSec = 30,
  jwksRefreshCooldownMs = 30_000,
} = {}) {
  if (config.mode === 'dev') {
    return {
      mode: 'dev',
      async verifyRequest() {
        return { email: config.devUserEmail, mode: 'dev' };
      },
      async verifyEdgeJwt() {
        return { ok: true, mode: 'dev' };
      },
    };
  }

  let keyCache = new Map();
  let lastFetchMs = 0;

  async function refreshJwks() {
    const res = await jwksFetch(config.jwksUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`JWKS fetch failed with status ${res.status}`);
    }
    const body = await res.json();
    const keys = Array.isArray(body?.keys) ? body.keys : [];
    const nextCache = new Map();
    for (const jwk of keys) {
      if (!jwk || jwk.kty !== 'RSA' || !jwk.n || !jwk.e) continue;
      if (typeof jwk.kid !== 'string' || !jwk.kid) continue;
      try {
        const keyObj = await globalThis.crypto.subtle.importKey(
          'jwk',
          { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
          { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
          false,
          ['verify'],
        );
        nextCache.set(jwk.kid, keyObj);
      } catch {
        // Ignore malformed individual key entries.
      }
    }
    keyCache = nextCache;
    lastFetchMs = now();
  }

  async function getKey(kid) {
    if (keyCache.has(kid)) return keyCache.get(kid);
    if (lastFetchMs > 0 && now() - lastFetchMs < jwksRefreshCooldownMs) {
      return null;
    }
    await refreshJwks();
    return keyCache.get(kid) || null;
  }

  async function verifyJwt(token, { requireEmail = true } = {}) {
    if (typeof token !== 'string' || !token) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;

    const [headerB64, payloadB64, sigB64] = parts;
    const header = parseJsonSegment(headerB64);
    const payload = parseJsonSegment(payloadB64);
    const sigBytes = base64UrlToBytes(sigB64);

    if (!header || !payload || !sigBytes) return null;
    // Strict RS256 check: rejects alg:none, HS256, ES256, etc.
    if (header.alg !== 'RS256') return null;
    if (typeof header.kid !== 'string' || !header.kid) return null;

    let publicKey = null;
    try {
      publicKey = await getKey(header.kid);
    } catch {
      return null;
    }
    if (!publicKey) return null;

    const signingInput = textEncoder.encode(`${headerB64}.${payloadB64}`);
    let sigValid = false;
    try {
      sigValid = await globalThis.crypto.subtle.verify(
        'RSASSA-PKCS1-v1_5',
        publicKey,
        sigBytes,
        signingInput,
      );
    } catch {
      return null;
    }
    if (!sigValid) return null;

    const tokenIss = typeof payload.iss === 'string' ? payload.iss.replace(/\/+$/, '') : '';
    if (tokenIss !== config.issuer) return null;

    const aud = payload.aud;
    const audOk = Array.isArray(aud) ? aud.includes(config.aud) : aud === config.aud;
    if (!audOk) return null;

    const nowSec = Math.floor(now() / 1000);
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return null;
    if (nowSec >= payload.exp + clockSkewSec) return null;
    if (payload.nbf != null) {
      if (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf)) return null;
      if (nowSec + clockSkewSec < payload.nbf) return null;
    }

    if (requireEmail) {
      // Interactive routes: email MUST come strictly from verified User JWT.
      const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
      if (!email || !email.includes('@')) return null;
      return {
        email,
        sub: typeof payload.sub === 'string' ? payload.sub : null,
        mode: 'cf_access',
      };
    }

    // Edge gate for /api/agent/*: accepts User JWT (email) OR Service Token JWT (common_name).
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    const commonName = typeof payload.common_name === 'string' ? payload.common_name.trim() : '';
    if (email && email.includes('@')) {
      return { ok: true, email, sub: typeof payload.sub === 'string' ? payload.sub : null, mode: 'cf_access' };
    }
    if (commonName) {
      return { ok: true, commonName, sub: typeof payload.sub === 'string' ? payload.sub : null, mode: 'cf_service_token' };
    }
    return null;
  }

  return {
    mode: 'cf_access',
    issuer: config.issuer,
    aud: config.aud,
    jwksUrl: config.jwksUrl,
    getLastFetchMs: () => lastFetchMs,
    verifyJwt,
    async verifyRequest(req) {
      // NEVER trust raw Cf-Access-Authenticated-User-Email header.
      return verifyJwt(getHeader(req, 'cf-access-jwt-assertion'), { requireEmail: true });
    },
    async verifyEdgeJwt(req) {
      return verifyJwt(getHeader(req, 'cf-access-jwt-assertion'), { requireEmail: false });
    },
  };
}
