// Authentication, verification (email code or audited Executive Secretary
// approval), session/device management, and the admin audit views.
import { randomUUID, randomInt } from "crypto";
import { getAll, getById, insert, update } from "../src/lib/storage.js";
import { verifyPassword, validateNewPassword, isLegacyHash, storedHash, passwordFields } from "./passwords.js";
import {
  createSession, revokeSession, revokeUserSessions, listUserSessions, clearCookie, SESSION_COOKIE,
  ensureDeviceId, deviceIdOf, rateLimit, rateExceeded, audit, sha256, clientIp, shortUA,
} from "./core.js";
import { publicUser, canApproveVerification, isAdmin } from "./permissions.js";
import { sendCodeEmail, emailConfigured } from "./mailer.js";

const MIN = 60 * 1000;
const VERIFICATION_TTL = 30 * MIN;
const EMAIL_CODE_TTL = 15 * MIN;
const APPROVAL_TTL = 30 * MIN;
const MAX_CODE_ATTEMPTS = 5;
const LOCK_AFTER = 5;
const LOCK_BASE = 15 * MIN;
const LOCK_MAX = 24 * 60 * MIN;

export const deviceVerificationRequired = () => process.env.REQUIRE_NEW_DEVICE_VERIFICATION === "true";

const GENERIC_LOGIN_ERROR = "Email or password is incorrect.";
const TOO_MANY = "Too many attempts. Please wait a few minutes and try again.";
const BAD_CODE = "That code is incorrect or has expired.";

const norm = (e) => String(e || "").trim().toLowerCase();
const findUserByEmail = (email) => {
  const e = norm(email);
  if (!e || e.length > 254) return null;
  return getAll("users").find(u => norm(u.email) === e) || null;
};
const nameOf = (u) => [u?.firstName, u?.lastName].filter(Boolean).join(" ") || u?.email || "";
const nowIso = () => new Date().toISOString();

const sixDigits = () => String(randomInt(0, 1_000_000)).padStart(6, "0");
const APPROVAL_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const approvalCode = () => Array.from({ length: 8 }, () => APPROVAL_ALPHABET[randomInt(0, APPROVAL_ALPHABET.length)]).join("");
const normCode = (c) => String(c || "").toUpperCase().replace(/[\s-]/g, "").slice(0, 20);

function isLocked(u) { return u.lockedUntil && Date.parse(u.lockedUntil) > Date.now(); }
function recordFailure(u) {
  const fails = (u.failedLogins || 0) + 1;
  const patch = { failedLogins: fails };
  if (fails >= LOCK_AFTER) {
    const mult = 2 ** Math.floor((fails - LOCK_AFTER) / LOCK_AFTER);
    patch.lockedUntil = new Date(Date.now() + Math.min(LOCK_BASE * mult, LOCK_MAX)).toISOString();
  }
  update("users", u.id, patch);
  return patch;
}

function trustedDevice(userId, deviceId) {
  if (!deviceId) return null;
  const h = sha256(deviceId);
  return getAll("trustedDevices").find(d => d.userId === userId && d.deviceIdHash === h && !d.revokedAt) || null;
}
function trustDevice(req, userId, deviceId) {
  const existing = trustedDevice(userId, deviceId);
  if (existing) return existing;
  return insert("trustedDevices", {
    id: randomUUID(), userId, deviceIdHash: sha256(deviceId),
    label: shortUA(req), createdAt: nowIso(), lastUsedAt: nowIso(), revokedAt: null,
  });
}

async function startVerification(req, user, deviceId, purpose, { persistent = false } = {}) {
  const code = sixDigits();
  const v = insert("verifications", {
    id: randomUUID(), userId: user.id, purpose,
    deviceIdHash: sha256(deviceId),
    emailCodeHash: sha256(code),
    emailExpiresAt: new Date(Date.now() + EMAIL_CODE_TTL).toISOString(),
    expiresAt: new Date(Date.now() + VERIFICATION_TTL).toISOString(),
    attempts: 0, status: "pending", persistent: !!persistent,
    createdAt: nowIso(), ip: clientIp(req), userAgent: shortUA(req), emailSent: false,
  });
  let emailSent = false;
  try {
    emailSent = !!(await sendCodeEmail(user.email, code, purpose));
  } catch (err) {
    console.error("[AUTH] verification email failed:", err.message);
  }
  if (emailSent) update("verifications", v.id, { emailSent: true });
  audit(req, "verification_started", { actor: null, targetType: "user", targetId: user.id, details: { purpose, emailSent } });
  return { id: v.id, emailSent };
}

export function registerAuthRoutes(app) {
  // Who am I? (Also hands out the device cookie.)
  app.get("/api/auth/me", (req, res) => {
    ensureDeviceId(req, res);
    if (!req.user) return res.status(401).json({ error: "Not signed in" });
    res.json({ user: publicUser(req.user), session: { persistent: !!req.session?.persistent, expiresAt: req.session?.expiresAt } });
  });

  app.get("/api/auth/options", (req, res) => {
    ensureDeviceId(req, res);
    res.json({ emailCodes: emailConfigured(), deviceVerification: deviceVerificationRequired() });
  });

  app.post("/api/auth/login", async (req, res) => {
    const deviceId = ensureDeviceId(req, res);
    const { email, password, remember } = req.body || {};
    const ip = clientIp(req);
    // Failed attempts per network address (a whole ward may share church
    // wi-fi, so only failures count) and all attempts per email.
    if (rateExceeded(`login-fail-ip:${ip}`, 50) || !rateLimit(`login-email:${norm(email)}`, 10, 15 * MIN)) {
      audit(req, "login_rate_limited", { actor: null, details: { email: norm(email).slice(0, 100) }, outcome: "blocked" });
      return res.status(429).json({ error: TOO_MANY });
    }
    const user = findUserByEmail(email);
    if (user && isLocked(user)) {
      await verifyPassword(null, String(password || ""));
      audit(req, "login_locked", { actor: null, targetType: "user", targetId: user.id, outcome: "blocked" });
      return res.status(429).json({ error: TOO_MANY });
    }
    const { ok, needsRehash } = await verifyPassword(storedHash(user), typeof password === "string" ? password : "");
    if (!user || !ok) {
      rateLimit(`login-fail-ip:${ip}`, 50, 15 * MIN);
      if (user) recordFailure(user);
      audit(req, "login_failed", { actor: null, targetType: user ? "user" : null, targetId: user?.id || null, outcome: "denied" });
      return res.status(401).json({ error: GENERIC_LOGIN_ERROR });
    }
    let patch = { failedLogins: 0, lockedUntil: null, lastLoginAt: nowIso() };
    if (needsRehash) {
      patch = { ...patch, ...(await passwordFields(password)) };
      audit(req, "password_hash_upgraded", { actor: user, targetType: "user", targetId: user.id, details: { from: isLegacyHash(storedHash(user)) ? "sha256-legacy" : "argon2id-old-params" } });
    }
    update("users", user.id, patch);

    if (deviceVerificationRequired() && !trustedDevice(user.id, deviceId)) {
      const v = await startVerification(req, user, deviceId, "device", { persistent: !!remember });
      return res.json({ status: "verify", verificationId: v.id, emailSent: v.emailSent, purpose: "device" });
    }
    const td = trustedDevice(user.id, deviceId);
    if (td) update("trustedDevices", td.id, { lastUsedAt: nowIso() });
    createSession(req, res, user, { persistent: !!remember });
    audit(req, "login", { actor: user, targetType: "user", targetId: user.id });
    res.json({ status: "ok", user: publicUser(getById("users", user.id)) });
  });

  // First-time password setup and "forgot password" both start here. The
  // response is the same whether or not the email has an account.
  app.post("/api/auth/recovery/start", async (req, res) => {
    const deviceId = ensureDeviceId(req, res);
    const { email } = req.body || {};
    const ip = clientIp(req);
    if (!rateLimit(`recovery-ip:${ip}`, 10, 60 * MIN) || !rateLimit(`recovery-email:${norm(email)}`, 3, 60 * MIN)) {
      return res.status(429).json({ error: TOO_MANY });
    }
    const user = findUserByEmail(email);
    let id = randomUUID();
    if (user) id = (await startVerification(req, user, deviceId, "recovery")).id;
    else audit(req, "verification_started_unknown_email", { actor: null, outcome: "ignored" });
    res.json({
      status: "verify", verificationId: id, purpose: "recovery",
      emailCodes: emailConfigured(),
    });
  });

  // Complete a verification with an emailed code or an Executive Secretary
  // approval code. Recovery also sets the new password.
  app.post("/api/auth/verify", async (req, res) => {
    const deviceId = deviceIdOf(req);
    const { verificationId, code, newPassword, remember, rememberDevice } = req.body || {};
    if (!rateLimit(`verify-ip:${clientIp(req)}`, 30, 15 * MIN)) return res.status(429).json({ error: TOO_MANY });
    const v = typeof verificationId === "string" ? getById("verifications", verificationId) : null;
    const fail = (reason) => {
      audit(req, "verification_failed", { actor: null, targetType: "user", targetId: v?.userId || null, details: { reason }, outcome: "denied" });
      return res.status(400).json({ error: BAD_CODE });
    };
    if (!v || v.status !== "pending") return fail("not_pending");
    if (Date.parse(v.expiresAt) <= Date.now()) { update("verifications", v.id, { status: "expired" }); return fail("expired"); }
    if (!deviceId || sha256(deviceId) !== v.deviceIdHash) return fail("wrong_device");
    if (v.attempts >= MAX_CODE_ATTEMPTS) { update("verifications", v.id, { status: "locked" }); return fail("too_many_attempts"); }

    const user = getById("users", v.userId);
    if (!user) return fail("no_user");

    if (v.purpose === "recovery") {
      const problem = validateNewPassword(newPassword, { email: user.email });
      if (problem) return res.status(400).json({ error: problem });
    }

    const c = normCode(code);
    let via = null, approval = null;
    if (/^\d{6}$/.test(c) && sha256(c) === v.emailCodeHash && Date.parse(v.emailExpiresAt) > Date.now()) via = "email";
    if (!via && c.length === 8) {
      const h = sha256(c);
      approval = getAll("verificationApprovals").find(a =>
        a.verificationId === v.id && a.codeHash === h && !a.usedAt && !a.revokedAt &&
        Date.parse(a.expiresAt) > Date.now() && a.userId === v.userId && a.deviceIdHash === v.deviceIdHash);
      if (approval) via = "approval";
    }
    if (!via) {
      update("verifications", v.id, { attempts: (v.attempts || 0) + 1 });
      return fail("bad_code");
    }
    // One-time: mark used before anything else.
    update("verifications", v.id, { status: "completed", completedAt: nowIso(), completedVia: via, attempts: (v.attempts || 0) + 1 });
    if (approval) update("verificationApprovals", approval.id, { usedAt: nowIso() });

    if (v.purpose === "recovery") {
      update("users", user.id, {
        ...(await passwordFields(newPassword)),
        failedLogins: 0, lockedUntil: null,
      });
      const n = revokeUserSessions(user.id);
      audit(req, "password_set_via_recovery", { actor: user, targetType: "user", targetId: user.id, details: { via, approvalId: approval?.id || null, sessionsRevoked: n } });
    }
    if (rememberDevice || v.purpose === "device") {
      if (rememberDevice) {
        const td = trustDevice(req, user.id, deviceId);
        audit(req, "device_remembered", { actor: user, targetType: "trustedDevice", targetId: td.id });
      }
    }
    createSession(req, res, user, { persistent: !!(remember ?? v.persistent) });
    audit(req, "login", { actor: user, targetType: "user", targetId: user.id, details: { via: `verification:${via}`, purpose: v.purpose } });
    res.json({ status: "ok", user: publicUser(getById("users", user.id)) });
  });

  app.post("/api/auth/logout", (req, res) => {
    if (req.session) {
      revokeSession(req.session.id);
      audit(req, "logout", { targetType: "session", targetId: req.session.id });
    }
    clearCookie(res, SESSION_COOKIE);
    res.json({ ok: true });
  });

  // ─── My sessions & remembered devices ─────────────────────────────────────
  const needUser = (req, res, next) => req.user ? next() : res.status(401).json({ error: "Not signed in" });

  app.get("/api/auth/sessions", needUser, (req, res) => {
    res.json(listUserSessions(req.user.id).map(s => ({
      id: s.id, createdAt: s.createdAt, lastSeenAt: s.lastSeenAt, expiresAt: s.expiresAt,
      userAgent: s.userAgent, persistent: s.persistent, current: s.id === req.session.id,
    })));
  });
  app.delete("/api/auth/sessions/:id", needUser, (req, res) => {
    const s = getById("sessions", req.params.id);
    if (!s || s.userId !== req.user.id) return res.status(404).json({ error: "Not found" });
    revokeSession(s.id);
    audit(req, "session_revoked", { targetType: "session", targetId: s.id });
    res.json({ ok: true });
  });
  app.post("/api/auth/sessions/revoke-others", needUser, (req, res) => {
    const n = revokeUserSessions(req.user.id, { exceptId: req.session.id });
    audit(req, "sessions_revoked_others", { targetType: "user", targetId: req.user.id, details: { count: n } });
    res.json({ ok: true, revoked: n });
  });
  app.get("/api/auth/devices", needUser, (req, res) => {
    const cur = deviceIdOf(req);
    const curHash = cur ? sha256(cur) : null;
    res.json(getAll("trustedDevices").filter(d => d.userId === req.user.id && !d.revokedAt).map(d => ({
      id: d.id, label: d.label, createdAt: d.createdAt, lastUsedAt: d.lastUsedAt, current: d.deviceIdHash === curHash,
    })));
  });
  app.delete("/api/auth/devices/:id", needUser, (req, res) => {
    const d = getById("trustedDevices", req.params.id);
    if (!d || (d.userId !== req.user.id && !isAdmin(req.user))) return res.status(404).json({ error: "Not found" });
    update("trustedDevices", d.id, { revokedAt: nowIso() });
    audit(req, "device_forgotten", { targetType: "trustedDevice", targetId: d.id });
    res.json({ ok: true });
  });

  // ─── Executive Secretary manual verification ──────────────────────────────
  const needApprover = (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: "Not signed in" });
    if (!canApproveVerification(req.user)) return res.status(403).json({ error: "Only an authorized approver can do this." });
    next();
  };

  app.get("/api/verification/requests", needApprover, (req, res) => {
    const now = Date.now();
    const users = getAll("users");
    const approvals = getAll("verificationApprovals");
    const pending = getAll("verifications")
      .filter(v => v.status === "pending" && Date.parse(v.expiresAt) > now)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(v => {
        const u = users.find(x => x.id === v.userId);
        const active = approvals.find(a => a.verificationId === v.id && !a.usedAt && !a.revokedAt && Date.parse(a.expiresAt) > now);
        return {
          id: v.id, purpose: v.purpose, createdAt: v.createdAt, expiresAt: v.expiresAt,
          userId: v.userId, userName: nameOf(u), userEmail: u?.email || "", calling: u?.calling || "",
          device: v.userAgent, emailSent: !!v.emailSent, self: v.userId === req.user.id,
          activeApproval: active ? { id: active.id, expiresAt: active.expiresAt, approverName: nameOf(users.find(x => x.id === active.approverId)) } : null,
        };
      });
    const recent = approvals.slice(-25).reverse().map(a => ({
      id: a.id, userName: nameOf(users.find(x => x.id === a.userId)), approverName: nameOf(users.find(x => x.id === a.approverId)),
      reason: a.reason, identityMethod: a.identityMethod, createdAt: a.createdAt, expiresAt: a.expiresAt,
      usedAt: a.usedAt, revokedAt: a.revokedAt,
    }));
    audit(req, "verification_requests_viewed", { targetType: "verifications", details: { pending: pending.length } });
    res.json({ pending, recent });
  });

  app.post("/api/verification/requests/:id/approve", needApprover, (req, res) => {
    const { reason, identityConfirmed, identityMethod } = req.body || {};
    const v = getById("verifications", req.params.id);
    if (!v || v.status !== "pending" || Date.parse(v.expiresAt) <= Date.now()) {
      return res.status(404).json({ error: "That request has expired or was already completed. Ask them to start again." });
    }
    if (v.userId === req.user.id) {
      audit(req, "verification_self_approval_blocked", { targetType: "verification", targetId: v.id, outcome: "denied" });
      return res.status(403).json({ error: "You can't approve your own verification. Another approver must do it." });
    }
    if (identityConfirmed !== true) return res.status(400).json({ error: "Confirm that you verified their identity outside the app (in person or by phone)." });
    const r = String(reason || "").trim();
    if (r.length < 5 || r.length > 500) return res.status(400).json({ error: "Please give a short reason (5–500 characters)." });
    if (!rateLimit(`approve:${req.user.id}`, 20, 60 * MIN)) return res.status(429).json({ error: TOO_MANY });
    // Only one live approval per request.
    for (const a of getAll("verificationApprovals")) {
      if (a.verificationId === v.id && !a.usedAt && !a.revokedAt) update("verificationApprovals", a.id, { revokedAt: nowIso(), revokedBy: req.user.id });
    }
    const code = approvalCode();
    const expiresAt = new Date(Math.min(Date.now() + APPROVAL_TTL, Date.parse(v.expiresAt) + APPROVAL_TTL)).toISOString();
    if (Date.parse(v.expiresAt) < Date.parse(expiresAt)) update("verifications", v.id, { expiresAt });
    const a = insert("verificationApprovals", {
      id: randomUUID(), verificationId: v.id, userId: v.userId, deviceIdHash: v.deviceIdHash,
      approverId: req.user.id, reason: r, identityMethod: String(identityMethod || "").slice(0, 100),
      codeHash: sha256(code), createdAt: nowIso(), expiresAt, usedAt: null, revokedAt: null,
    });
    audit(req, "verification_approved", { targetType: "user", targetId: v.userId, details: { approvalId: a.id, verificationId: v.id, purpose: v.purpose, reason: r, identityMethod: a.identityMethod } });
    res.json({ approvalId: a.id, code, expiresAt });
  });

  app.post("/api/verification/approvals/:id/revoke", needApprover, (req, res) => {
    const a = getById("verificationApprovals", req.params.id);
    if (!a) return res.status(404).json({ error: "Not found" });
    if (a.usedAt || a.revokedAt) return res.status(400).json({ error: "Already used or revoked." });
    update("verificationApprovals", a.id, { revokedAt: nowIso(), revokedBy: req.user.id });
    audit(req, "verification_approval_revoked", { targetType: "user", targetId: a.userId, details: { approvalId: a.id } });
    res.json({ ok: true });
  });

  // ─── Admin: audit log & security status ───────────────────────────────────
  app.get("/api/admin/audit", (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 1000);
    const rows = getAll("auditLog").slice(-limit).reverse();
    res.json(rows);
  });
  app.get("/api/admin/security-status", (req, res) => {
    const users = getAll("users");
    res.json({
      users: users.length,
      legacyPasswordHashes: users.filter(u => isLegacyHash(storedHash(u))).length,
      argon2idPasswordHashes: users.filter(u => String(storedHash(u) || "").startsWith("$argon2id$")).length,
      noPasswordYet: users.filter(u => !storedHash(u)).length,
      emailCodes: emailConfigured(),
      deviceVerification: deviceVerificationRequired(),
      approvers: users.filter(canApproveVerification).map(nameOf),
    });
  });
}
