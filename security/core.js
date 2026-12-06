// Sessions, cookies, rate limits, audit log, and request guards.
import { randomBytes, createHash, randomUUID } from "crypto";
import { getAll, insert, update, replaceAll, getById } from "../src/lib/storage.js";

export const IS_PROD = process.env.NODE_ENV === "production";
// Secure cookies whenever we're in production (Railway serves HTTPS), or when
// explicitly asked. Local dev over http:// can't set Secure cookies.
export const COOKIE_SECURE = IS_PROD || process.env.COOKIE_SECURE === "true";
const PREFIX = COOKIE_SECURE ? "__Host-" : "";
export const SESSION_COOKIE = `${PREFIX}wc_session`;
export const DEVICE_COOKIE = `${PREFIX}wc_device`;

const HOUR = 3600 * 1000, DAY = 24 * HOUR;
export const SESSION_TTL = { short: 12 * HOUR, persistent: 30 * DAY };
export const SESSION_IDLE = { short: 4 * HOUR, persistent: 14 * DAY };
const TOUCH_EVERY = 10 * 60 * 1000;

export const sha256 = (s) => createHash("sha256").update(String(s)).digest("hex");
export const newToken = (bytes = 32) => randomBytes(bytes).toString("base64url");
const nowIso = () => new Date().toISOString();

// ─── Cookies ────────────────────────────────────────────────────────────────
export function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (!(k in out)) {
      try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
    }
  }
  return out;
}

function cookieString(name, value, { maxAgeMs, httpOnly = true } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, "Path=/", "SameSite=Lax"];
  if (httpOnly) parts.push("HttpOnly");
  if (COOKIE_SECURE) parts.push("Secure");
  if (maxAgeMs != null) parts.push(`Max-Age=${Math.floor(maxAgeMs / 1000)}`);
  return parts.join("; ");
}
function appendCookie(res, str) {
  const prev = res.getHeader("Set-Cookie");
  res.setHeader("Set-Cookie", prev ? [].concat(prev, str) : [str]);
}
export function setCookie(res, name, value, opts) { appendCookie(res, cookieString(name, value, opts)); }
export function clearCookie(res, name) { appendCookie(res, cookieString(name, "", { maxAgeMs: 0 })); }

// A random per-browser id (HttpOnly) that verification codes and remembered
// devices are bound to.
export function ensureDeviceId(req, res) {
  const existing = parseCookies(req)[DEVICE_COOKIE];
  if (existing && /^[A-Za-z0-9_-]{20,64}$/.test(existing)) return existing;
  const id = newToken(24);
  setCookie(res, DEVICE_COOKIE, id, { maxAgeMs: 400 * DAY });
  return id;
}
export const deviceIdOf = (req) => {
  const v = parseCookies(req)[DEVICE_COOKIE];
  return v && /^[A-Za-z0-9_-]{20,64}$/.test(v) ? v : null;
};

export function clientIp(req) { return req.ip || req.socket?.remoteAddress || ""; }
export function shortUA(req) { return String(req.headers["user-agent"] || "").slice(0, 200); }

// ─── Sessions (server-side, stored hashed) ──────────────────────────────────
export function createSession(req, res, user, { persistent = false } = {}) {
  const token = newToken(32);
  const ttl = persistent ? SESSION_TTL.persistent : SESSION_TTL.short;
  const rec = insert("sessions", {
    id: randomUUID(),
    tokenHash: sha256(token),
    userId: user.id,
    persistent: !!persistent,
    createdAt: nowIso(),
    lastSeenAt: nowIso(),
    expiresAt: new Date(Date.now() + ttl).toISOString(),
    ip: clientIp(req),
    userAgent: shortUA(req),
    revokedAt: null,
  });
  setCookie(res, SESSION_COOKIE, token, persistent ? { maxAgeMs: ttl } : {});
  pruneSessions();
  return rec;
}

function sessionAlive(s, now = Date.now()) {
  if (!s || s.revokedAt) return false;
  if (Date.parse(s.expiresAt) <= now) return false;
  const idle = s.persistent ? SESSION_IDLE.persistent : SESSION_IDLE.short;
  if (Date.parse(s.lastSeenAt) + idle <= now) return false;
  return true;
}

export function sessionFromRequest(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token || token.length > 100) return null;
  const h = sha256(token);
  const s = getAll("sessions").find(x => x.tokenHash === h);
  if (!sessionAlive(s)) return null;
  const user = getById("users", s.userId);
  if (!user) return null;
  if (Date.now() - Date.parse(s.lastSeenAt) > TOUCH_EVERY) update("sessions", s.id, { lastSeenAt: nowIso() });
  return { session: s, user };
}

export function revokeSession(id) {
  update("sessions", id, { revokedAt: nowIso() });
}
export function revokeUserSessions(userId, { exceptId = null } = {}) {
  const all = getAll("sessions");
  let n = 0;
  for (const s of all) {
    if (s.userId === userId && !s.revokedAt && s.id !== exceptId) { s.revokedAt = nowIso(); n++; }
  }
  if (n) replaceAll("sessions", all);
  return n;
}
export function listUserSessions(userId) {
  return getAll("sessions").filter(s => s.userId === userId && sessionAlive(s));
}
function pruneSessions() {
  const all = getAll("sessions");
  const cutoff = Date.now() - 7 * DAY;
  const kept = all.filter(s => Date.parse(s.expiresAt) > cutoff && !(s.revokedAt && Date.parse(s.revokedAt) < cutoff));
  if (kept.length !== all.length) replaceAll("sessions", kept);
}

// ─── Rate limits (in memory; reset on restart) ──────────────────────────────
const buckets = new Map();
export function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.resetAt <= now) { b = { count: 0, resetAt: now + windowMs }; buckets.set(key, b); }
  b.count++;
  if (buckets.size > 20000) for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
  return b.count <= limit;
}
// Peek without counting (used to count only failures against a limit).
export function rateExceeded(key, limit) {
  const b = buckets.get(key);
  return !!b && b.resetAt > Date.now() && b.count >= limit;
}
export function resetRateLimits() { buckets.clear(); }

// ─── Audit log ──────────────────────────────────────────────────────────────
const AUDIT_MAX = 5000;
export function audit(req, action, { actor = req?.user, targetType = null, targetId = null, details = null, outcome = "ok" } = {}) {
  try {
    insert("auditLog", {
      id: randomUUID(),
      at: nowIso(),
      action,
      outcome,
      actorId: actor?.id || null,
      actorName: actor ? [actor.firstName, actor.lastName].filter(Boolean).join(" ") || actor.email : null,
      targetType, targetId,
      details,
      ip: req ? clientIp(req) : null,
    });
    const all = getAll("auditLog");
    if (all.length > AUDIT_MAX + 500) replaceAll("auditLog", all.slice(-AUDIT_MAX));
  } catch (err) {
    console.error("[AUDIT] write failed:", err.message);
  }
}

// ─── Request guards ─────────────────────────────────────────────────────────
export function securityHeaders(req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Content-Security-Policy", [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; "));
  if (COOKIE_SECURE) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  if (req.path.startsWith("/api/")) res.setHeader("Cache-Control", "no-store");
  next();
}

// CSRF: every state-changing API call must carry a custom header, which a
// cross-site form or image can't send (and cross-site fetch can't either
// without a CORS grant we don't give). Origin, when present, must match.
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
export function csrfGuard(exemptPaths) {
  return (req, res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    if (!req.path.startsWith("/api/")) return next();
    if (exemptPaths.some(rx => rx.test(req.path))) return next();
    if (req.get("x-requested-with") !== "XMLHttpRequest") {
      return res.status(403).json({ error: "Request blocked (missing CSRF header). Please reload the page." });
    }
    const origin = req.get("origin");
    if (origin) {
      let host;
      try { host = new URL(origin).host; } catch { host = null; }
      const allowed = new Set([req.get("host"), ...(process.env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean).map(o => { try { return new URL(o).host; } catch { return o; } })]);
      if (!host || !allowed.has(host)) return res.status(403).json({ error: "Request blocked (cross-site)." });
    }
    next();
  };
}

export function loadSession(req, res, next) {
  const found = sessionFromRequest(req);
  if (found) { req.user = found.user; req.session = found.session; }
  next();
}
