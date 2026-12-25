const crypto = require('node:crypto');

// Cookie name kept for compatibility with already-issued sessions; the signed
// payload carries `kind` ('demo' persona selector vs 'password' real login)
// and a server-side session id (`jti`) so sessions can be revoked on logout.
const COOKIE_NAME = 'lablink_demo';
const SESSION_TTL_SECONDS = 8 * 60 * 60;
const configuredSecret = process.env.LABLINK_SESSION_SECRET;
if (configuredSecret && Buffer.byteLength(configuredSecret) < 32) throw new Error('LABLINK_SESSION_SECRET must contain at least 32 bytes.');
const sessionSecret = configuredSecret || crypto.randomBytes(32).toString('base64url');
const windows = new Map();
const MAX_RATE_LIMIT_BUCKETS = 10_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_CLEANUP_INTERVAL_MS = 10_000;
let nextRateLimitCleanup = 0;

function signature(value) {
  return crypto.createHmac('sha256', sessionSecret).update(value).digest();
}

function issueSession(userId, { secure = false, kind = 'password', jti = null } = {}) {
  const payload = { userId, kind, expiresAt: Date.now() + SESSION_TTL_SECONDS * 1000 };
  if (jti) payload.jti = jti;
  const value = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const token = `${value}.${signature(value).toString('base64url')}`;
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}${secure ? '; Secure' : ''}`;
}

function issueDemoSession(userId, secure = false, jti = null) {
  // Back-compatible shape when no server session id is supplied (unit tests):
  // payload then contains only userId/expiresAt and is NOT accepted by the API,
  // which requires a revocable server-side session row.
  if (!jti) {
    const value = Buffer.from(JSON.stringify({ userId, expiresAt: Date.now() + SESSION_TTL_SECONDS * 1000 })).toString('base64url');
    const token = `${value}.${signature(value).toString('base64url')}`;
    return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}${secure ? '; Secure' : ''}`;
  }
  return issueSession(userId, { secure, kind: 'demo', jti });
}

function clearDemoSession(secure = false) {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
}

function readDemoSession(req) {
  const cookieHeader = req.headers.cookie || '';
  const token = cookieHeader.split(';').map(value => value.trim()).find(value => value.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1);
  if (!token || token.length > 2048) return null;
  const separator = token.lastIndexOf('.');
  if (separator < 1) return null;
  const encoded = token.slice(0, separator);
  let provided;
  try { provided = Buffer.from(token.slice(separator + 1), 'base64url'); } catch { return null; }
  const expected = signature(encoded);
  if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!Number.isSafeInteger(payload.userId) || payload.userId <= 0 || !Number.isSafeInteger(payload.expiresAt) || payload.expiresAt <= Date.now()) return null;
    if (payload.kind !== undefined && !['demo', 'password'].includes(payload.kind)) return null;
    if (payload.jti !== undefined && (typeof payload.jti !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(payload.jti))) return null;
    const result = { userId: payload.userId };
    if (payload.kind) result.kind = payload.kind;
    if (payload.jti) result.jti = payload.jti;
    return result;
  } catch {
    return null;
  }
}

// --- Password hashing (scrypt, per-password salt, encoded parameters) ---
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(String(password), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}
function verifyPassword(password, stored) {
  try {
    if (typeof stored !== 'string') return false;
    const [scheme, n, r, p, saltB64, hashB64] = stored.split('$');
    if (scheme !== 'scrypt') return false;
    const N = Number(n), rr = Number(r), pp = Number(p);
    if (!Number.isInteger(N) || N < 1024 || N > 262144 || (N & (N - 1)) !== 0 || !(rr >= 1 && rr <= 32) || !(pp >= 1 && pp <= 16)) return false;
    const salt = Buffer.from(saltB64, 'base64url'), expected = Buffer.from(hashB64, 'base64url');
    if (salt.length < 8 || expected.length < 16 || expected.length > 128) return false;
    const derived = crypto.scryptSync(String(password), salt, expected.length, { N, r: rr, p: pp, maxmem: 256 * 1024 * 1024 });
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function clientKey(req) {
  if (process.env.K_SERVICE) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length < 512) return forwarded.split(',')[0].trim() || 'cloud-run-client';
  }
  return req.socket.remoteAddress || 'unknown-client';
}

function checkRequestLimit(req, pathname) {
  const now = Date.now();
  if (now >= nextRateLimitCleanup) {
    for (const [key, entry] of windows) {
      if (entry.resetAt <= now) windows.delete(key);
    }
    nextRateLimitCleanup = now + RATE_LIMIT_CLEANUP_INTERVAL_MS;
  }
  const expensive = /^\/api\/(assistant|planner\/analyze|analytics\/ai-insights)/.test(pathname);
  const authRoute = pathname.startsWith('/api/auth/');
  const limit = pathname === '/api/demo/session' ? 120 : authRoute ? 30 : expensive ? 12 : 180;
  const windowMs = RATE_LIMIT_WINDOW_MS;
  const key = `${clientKey(req)}:${expensive ? 'ai' : authRoute ? 'auth' : pathname === '/api/demo/session' ? 'session' : 'api'}`;
  let bucket = windows.get(key);
  if (!bucket && windows.size >= MAX_RATE_LIMIT_BUCKETS) return Math.ceil(windowMs / 1000);
  if (!bucket || bucket.resetAt <= now) bucket = { count: 0, resetAt: now + windowMs };
  bucket.count += 1;
  windows.set(key, bucket);
  return bucket.count <= limit ? null : Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
}

function isIdValue(value) {
  return (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) ||
    (typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value));
}

function assertQueryIdentity(url, principal) {
  const requestedUser = url.searchParams.get('userId');
  if (requestedUser !== null && (!isIdValue(requestedUser) || Number(requestedUser) !== principal.id)) {
    throw Object.assign(new Error('The signed-in profile does not match this request.'), { status: 403 });
  }
  const requestedRole = url.searchParams.get('role');
  if (requestedRole && requestedRole !== principal.role) {
    throw Object.assign(new Error('The requested role does not match the signed-in profile.'), { status: 403 });
  }
}

function assertBodyIdentity(req, body) {
  const principal = req.lablinkPrincipal;
  if (!principal) return body;
  for (const field of ['actorId', 'reviewerId', 'approverId', 'verifiedBy', 'clearedBy', 'reporterId', 'performedBy']) {
    if (body[field] !== undefined && body[field] !== null && (!isIdValue(body[field]) || Number(body[field]) !== principal.id)) {
      throw Object.assign(new Error('The acting profile does not match this request.'), { status: 403 });
    }
  }
  // Staff may scan/verify on behalf of a student; the route itself must still
  // enforce that the principal (not a body-supplied actor) holds a staff role.
  const mayActOnAnotherStudent = req.lablinkPath === '/api/equipment/scan' || req.lablinkPath === '/api/training/verify';
  if (body.userId !== undefined && body.userId !== null && (!isIdValue(body.userId) || Number(body.userId) !== principal.id) && !mayActOnAnotherStudent) {
    throw Object.assign(new Error('The signed-in profile does not match this request.'), { status: 403 });
  }
  return body;
}

function securityHeaders(res, secure = false) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

module.exports = {
  SESSION_TTL_SECONDS,
  MAX_RATE_LIMIT_BUCKETS,
  issueSession,
  issueDemoSession,
  clearDemoSession,
  clearSession: clearDemoSession,
  readDemoSession,
  readSession: readDemoSession,
  hashPassword,
  verifyPassword,
  checkRequestLimit,
  assertQueryIdentity,
  assertBodyIdentity,
  securityHeaders
};
