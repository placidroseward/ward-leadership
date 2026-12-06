// Security tests: run with `npm test`. Uses a throwaway database file and
// made-up people — never real ward data.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createHash } from "crypto";

const dir = mkdtempSync(join(tmpdir(), "wc-test-"));
const DB = join(dir, "db.json");
process.env.DB_FILE = DB;
process.env.NODE_ENV = "test";
process.env.ARGON2_MEMORY_KIB = "1024";
delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
delete process.env.GOOGLE_CALENDAR_ID;
delete process.env.ONENOTE_WEBHOOK_SECRET;
// Pasted with quotes and a trailing newline, as can happen in Railway.
process.env.WC_ONENOTE_WEBHOOK_SECRET = ' "wc-test-secret-0123456789"\n';

const legacy = (pw) => createHash("sha256").update(pw + "wc-salt-2026").digest("hex");
const PW = "correct horse 1";
const people = [
  { id: "u-es", firstName: "Alex", lastName: "Example", email: "es@example.test", calling: "Executive Secretary", orgKey: "exec_secretary", role: "admin", gender: "brother" },
  { id: "u-bishop", firstName: "Sam", lastName: "Sample", email: "bishop@example.test", calling: "Bishop", orgKey: "bishopric", role: "admin", canApproveVerification: true, gender: "brother" },
  { id: "u-c1", firstName: "Chris", lastName: "Test", email: "c1@example.test", calling: "First Counselor", orgKey: "bishopric", role: "user" },
  { id: "u-c2", firstName: "Pat", lastName: "Demo", email: "c2@example.test", calling: "Second Counselor", orgKey: "bishopric", role: "user" },
  { id: "u-clerk", firstName: "Lee", lastName: "Mock", email: "clerk@example.test", calling: "Ward Clerk", orgKey: "ward_clerk", role: "user" },
  { id: "u-rs", firstName: "Jo", lastName: "Fake", email: "rs@example.test", calling: "Relief Society President", orgKey: "relief_society", role: "user", gender: "sister" },
  { id: "u-member", firstName: "Kim", lastName: "Placeholder", email: "member@example.test", calling: "Primary Teacher", orgKey: "", role: "user" },
  { id: "u-new", firstName: "Nia", lastName: "Newcomer", email: "new@example.test", calling: "Sunday School President", orgKey: "sunday_school", role: "user" },
];

let server, base, mails = [];
before(async () => {
  writeFileSync(DB, JSON.stringify({
    users: people.map(p => ({ ...p, passwordHash: p.id === "u-new" ? null : legacy(PW) })),
  }));
  const { app } = await import("../server.js");
  const { setMailTransport } = await import("../security/mailer.js");
  setMailTransport(async (m) => { mails.push(m); return true; });
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(async () => { (await import("../security/core.js")).resetRateLimits(); });
after(() => { server?.close(); rmSync(dir, { recursive: true, force: true }); });

const db = () => JSON.parse(readFileSync(DB, "utf8"));
const patchDb = (fn) => { const d = db(); fn(d); writeFileSync(DB, JSON.stringify(d)); };

// A tiny browser: keeps cookies, sends the CSRF header unless told not to.
function client() {
  const jar = {};
  const c = async (method, path, body, { csrf = true, headers = {} } = {}) => {
    const h = { ...headers };
    if (body !== undefined) h["Content-Type"] = "application/json";
    if (csrf) h["X-Requested-With"] = "XMLHttpRequest";
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) h.Cookie = cookie;
    const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const sc of res.headers.getSetCookie()) {
      const [kv] = sc.split(";");
      const i = kv.indexOf("=");
      const k = kv.slice(0, i), v = kv.slice(i + 1);
      if (/Max-Age=0/.test(sc)) delete jar[k]; else jar[k] = v;
    }
    let data = null;
    try { data = await res.json(); } catch {}
    return { status: res.status, data, headers: res.headers };
  };
  c.jar = jar;
  return c;
}
async function login(email, password = PW, extra = {}) {
  const c = client();
  await c("GET", "/api/auth/options");
  const r = await c("POST", "/api/auth/login", { email, password, ...extra });
  assert.equal(r.status, 200, `login ${email}: ${JSON.stringify(r.data)}`);
  return c;
}

test("unauthenticated requests are refused", async () => {
  const c = client();
  for (const p of ["/api/users", "/api/goals", "/api/prayer-list", "/api/member-callings", "/api/calendar/events", "/api/bishopric/notes", "/api/config/x", "/api/week", "/api/admin/audit"]) {
    const r = await c("GET", p);
    assert.equal(r.status, 401, p);
  }
});

test("security headers are set", async () => {
  const r = await client()("GET", "/api/auth/options");
  assert.equal(r.headers.get("x-frame-options"), "DENY");
  assert.match(r.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
});

test("legacy SHA-256 password works once, then is upgraded to Argon2id", async () => {
  assert.match(db().users.find(u => u.id === "u-c2").passwordHash, /^[a-f0-9]{64}$/);
  await login("c2@example.test");
  const upgraded = db().users.find(u => u.id === "u-c2");
  assert.match(upgraded.argon2Hash, /^\$argon2id\$/);
  assert.equal(upgraded.passwordHash, null, "old hash removed after upgrade");
  await login("c2@example.test"); // still works with the new hash
  const bad = await client()("POST", "/api/auth/login", { email: "c2@example.test", password: "nope-nope" });
  assert.equal(bad.status, 401);
  const unknown = await client()("POST", "/api/auth/login", { email: "ghost@example.test", password: "nope-nope" });
  assert.equal(unknown.status, 401);
  assert.equal(bad.data.error, unknown.data.error, "same generic error for unknown email");
  // Password hashes never leave the server.
  const me = await (await login("c2@example.test"))("GET", "/api/auth/me");
  assert.equal(me.data.user.passwordHash, undefined);
  assert.equal(me.data.user.argon2Hash, undefined);
});

test("session cookie is HttpOnly and SameSite", async () => {
  const c = client();
  const res = await fetch(base + "/api/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
    body: JSON.stringify({ email: "clerk@example.test", password: PW }),
  });
  const sc = res.headers.getSetCookie().find(s => s.startsWith("wc_session="));
  assert.ok(sc, "session cookie set");
  assert.match(sc, /HttpOnly/);
  assert.match(sc, /SameSite=Lax/);
  void c;
});

test("state-changing requests without the CSRF header are blocked", async () => {
  const c = await login("es@example.test");
  const r = await c("POST", "/api/goals", { title: "x" }, { csrf: false });
  assert.equal(r.status, 403);
  const r2 = await c("POST", "/api/goals", { title: "x" }, { headers: { Origin: "https://evil.example" } });
  assert.equal(r2.status, 403);
});

test("tampered user id header is ignored", async () => {
  const c = await login("clerk@example.test");
  const r = await c("GET", "/api/users", undefined, { headers: { "x-user-id": "u-es" } });
  assert.equal(r.status, 403);
});

test("role checks per area", async () => {
  const rs = await login("rs@example.test");
  assert.equal((await rs("GET", "/api/prayer-list")).status, 403);
  assert.equal((await rs("GET", "/api/member-callings")).status, 403);
  assert.equal((await rs("GET", "/api/bishopric/notes")).status, 403);
  assert.equal((await rs("GET", "/api/goals")).status, 200);
  const member = await login("member@example.test");
  assert.equal((await member("GET", "/api/goals")).status, 403);
  assert.equal((await member("GET", "/api/pulse")).status, 403);
  assert.equal((await member("GET", "/api/users")).status, 403);
  assert.equal((await member("GET", "/api/admin/audit")).status, 403);
  const clerk = await login("clerk@example.test");
  assert.equal((await clerk("GET", "/api/bishopric/notes")).status, 200);
  assert.equal((await clerk("PUT", "/api/config/sacramentMeetingSchedule", { value: "x" })).status, 403);
  assert.equal((await clerk("PUT", "/api/config/bishopric_onenote_url", { value: "https://example.test" })).status, 200);
  assert.equal((await rs("PUT", "/api/config/bishopric_onenote_url", { value: "https://evil.example" })).status, 403);
});

test("users can only edit themselves, and can't raise their own role", async () => {
  const rs = await login("rs@example.test");
  const self = await rs("PUT", "/api/users/u-rs", { firstName: "Joanna", role: "admin", orgKey: "bishopric", canApproveVerification: true });
  assert.equal(self.status, 200);
  const u = db().users.find(x => x.id === "u-rs");
  assert.equal(u.firstName, "Joanna");
  assert.equal(u.role, "user");
  assert.equal(u.orgKey, "relief_society");
  assert.notEqual(u.canApproveVerification, true);
  assert.equal((await rs("PUT", "/api/users/u-clerk", { firstName: "Hacked" })).status, 403);
  assert.equal((await rs("PUT", "/api/users/u-clerk/password", { current: PW, next: "something long" })).status, 403);
  assert.equal((await rs("POST", "/api/users/u-clerk/reset-password")).status, 403);
  assert.equal((await rs("DELETE", "/api/users/u-clerk")).status, 403);
});

test("calendar visibility follows the calling matrix on the server", async () => {
  const keys = async (email) => (await (await login(email))("GET", "/api/calendar/list")).data.map(c => c.key).sort();
  assert.deepEqual(await keys("bishop@example.test"), ["bishop_appointments", "counselor", "ward"]);
  assert.deepEqual(await keys("es@example.test"), ["bishop_appointments", "counselor", "ward"]);
  assert.deepEqual(await keys("c1@example.test"), ["counselor", "ward"]);
  assert.deepEqual(await keys("c2@example.test"), ["counselor", "ward"]);
  assert.deepEqual(await keys("clerk@example.test"), ["ward"]);

  const bishop = await login("bishop@example.test");
  const appt = await bishop("POST", "/api/calendar/events", { calendarKey: "bishop_appointments", title: "Appointment", start: "2026-12-20T10:00" });
  assert.equal(appt.status, 200);
  const clerk = await login("clerk@example.test");
  const seen = (await clerk("GET", "/api/calendar/events")).data;
  assert.ok(!seen.some(e => e.id === appt.data.id), "clerk can't read bishop appointments");
  assert.equal((await clerk("GET", "/api/calendar/events?calendars=bishop_appointments")).data.length, 0);
  assert.equal((await clerk("POST", "/api/calendar/events", { calendarKey: "counselor", title: "x", start: "2026-12-20T10:00" })).status, 403);
  assert.equal((await clerk("DELETE", `/api/calendar/events/${appt.data.id}?calendar=bishop_appointments`)).status, 403);
  // Pretending the event is on the ward calendar doesn't help.
  assert.equal((await clerk("DELETE", `/api/calendar/events/${appt.data.id}?calendar=ward`)).status, 404);
  const c1 = await login("c1@example.test");
  assert.ok(!(await c1("GET", "/api/calendar/events")).data.some(e => e.id === appt.data.id));
});

test("titles are generated from calling and gender", async () => {
  const me = async (email) => (await (await login(email))("GET", "/api/auth/me")).data.user.title;
  assert.equal(await me("bishop@example.test"), "Bishop Sample");
  assert.equal(await me("es@example.test"), "Brother Example");
  assert.equal(await me("rs@example.test"), "President Fake");
});

test("logout and admin reset revoke sessions", async () => {
  const c = await login("c1@example.test");
  assert.equal((await c("GET", "/api/auth/me")).status, 200);
  const stolen = { ...c.jar };
  await c("POST", "/api/auth/logout");
  const replay = client();
  Object.assign(replay.jar, stolen);
  assert.equal((await replay("GET", "/api/auth/me")).status, 401);

  const victim = await login("c1@example.test");
  const es = await login("es@example.test");
  assert.equal((await es("POST", "/api/users/u-c1/reset-password")).status, 200);
  assert.equal((await victim("GET", "/api/auth/me")).status, 401);
  assert.equal((await client()("POST", "/api/auth/login", { email: "c1@example.test", password: PW })).status, 401);
});

test("changing password signs out other sessions", async () => {
  const a = await login("clerk@example.test");
  const b = await login("clerk@example.test");
  const r = await a("PUT", "/api/users/u-clerk/password", { current: PW, next: "a brand new secret" });
  assert.equal(r.status, 200);
  assert.equal((await b("GET", "/api/auth/me")).status, 401);
  assert.equal((await a("GET", "/api/auth/me")).status, 200);
  await login("clerk@example.test", "a brand new secret");
});

test("repeated failures lock the account temporarily", async () => {
  const c = client();
  for (let i = 0; i < 5; i++) {
    const r = await c("POST", "/api/auth/login", { email: "member@example.test", password: "wrong-" + i });
    assert.equal(r.status, 401);
  }
  const locked = await c("POST", "/api/auth/login", { email: "member@example.test", password: PW });
  assert.equal(locked.status, 429);
  patchDb(d => { const u = d.users.find(x => x.id === "u-member"); u.lockedUntil = null; u.failedLogins = 0; });
});

test("login is rate limited per email", async () => {
  const c = client();
  let last;
  for (let i = 0; i < 11; i++) last = await c("POST", "/api/auth/login", { email: "nobody-rl@example.test", password: "x" + i });
  assert.equal(last.status, 429);
});

test("first-time setup with an emailed code", async () => {
  const c = client();
  await c("GET", "/api/auth/options");
  const start = await c("POST", "/api/auth/recovery/start", { email: "new@example.test" });
  assert.equal(start.status, 200);
  const unknown = await client()("POST", "/api/auth/recovery/start", { email: "ghost2@example.test" });
  assert.deepEqual(Object.keys(unknown.data).sort(), Object.keys(start.data).sort(), "same response shape for unknown email");
  const mail = mails.find(m => m.to === "new@example.test");
  assert.ok(mail && /^\d{6}$/.test(mail.code));
  assert.ok(!/Newcomer|Sunday/.test(mail.body), "email holds no member details");
  const weak = await c("POST", "/api/auth/verify", { verificationId: start.data.verificationId, code: mail.code, newPassword: "short" });
  assert.equal(weak.status, 400);
  const ok = await c("POST", "/api/auth/verify", { verificationId: start.data.verificationId, code: mail.code, newPassword: "newcomer password" });
  assert.equal(ok.status, 200);
  const replay = await c("POST", "/api/auth/verify", { verificationId: start.data.verificationId, code: mail.code, newPassword: "another password" });
  assert.equal(replay.status, 400);
  await login("new@example.test", "newcomer password");
});

test("Executive Secretary approval: scoped, one-time, expiring, audited, not self-approvable", async () => {
  // Target resets their password; email is "down" so they need an approval.
  patchDb(d => { const u = d.users.find(x => x.id === "u-c1"); u.passwordHash = null; u.argon2Hash = null; });
  const target = client();
  await target("GET", "/api/auth/options");
  const start = await target("POST", "/api/auth/recovery/start", { email: "c1@example.test" });
  const vid = start.data.verificationId;

  const es = await login("es@example.test");
  const list = await es("GET", "/api/verification/requests");
  assert.equal(list.status, 200);
  assert.ok(list.data.pending.some(p => p.id === vid));

  // Non-approvers can't see or approve.
  const clerk = await login("clerk@example.test", "a brand new secret");
  assert.equal((await clerk("GET", "/api/verification/requests")).status, 403);
  assert.equal((await clerk("POST", `/api/verification/requests/${vid}/approve`, { reason: "phone call", identityConfirmed: true })).status, 403);

  // Must confirm identity and give a reason.
  assert.equal((await es("POST", `/api/verification/requests/${vid}/approve`, { reason: "ok" , identityConfirmed: true })).status, 400);
  assert.equal((await es("POST", `/api/verification/requests/${vid}/approve`, { reason: "Called them" })).status, 400);

  const ap = await es("POST", `/api/verification/requests/${vid}/approve`, { reason: "Called them on their known number", identityConfirmed: true, identityMethod: "phone" });
  assert.equal(ap.status, 200);
  assert.match(ap.data.code, /^[A-Z2-9]{8}$/);

  // The code only works from the device that asked, for that account.
  const otherDevice = client();
  await otherDevice("GET", "/api/auth/options");
  assert.equal((await otherDevice("POST", "/api/auth/verify", { verificationId: vid, code: ap.data.code, newPassword: "attacker password" })).status, 400);

  const done = await target("POST", "/api/auth/verify", { verificationId: vid, code: ap.data.code, newPassword: "counselor password" });
  assert.equal(done.status, 200);
  assert.equal(done.data.user.id, "u-c1");
  // One-time.
  assert.equal((await target("POST", "/api/auth/verify", { verificationId: vid, code: ap.data.code, newPassword: "again password" })).status, 400);

  const log = db().auditLog;
  const entry = log.find(e => e.action === "verification_approved" && e.targetId === "u-c1");
  assert.ok(entry && entry.actorId === "u-es" && entry.details.reason && entry.at);
  assert.ok(log.some(e => e.action === "password_set_via_recovery" && e.details.via === "approval"));
});

test("approval codes expire and can be revoked", async () => {
  const target = client();
  await target("GET", "/api/auth/options");
  const vid = (await target("POST", "/api/auth/recovery/start", { email: "c2@example.test" })).data.verificationId;
  const es = await login("es@example.test");
  const ap = await es("POST", `/api/verification/requests/${vid}/approve`, { reason: "Met in person at church", identityConfirmed: true });
  patchDb(d => { d.verificationApprovals.find(a => a.id === ap.data.approvalId).expiresAt = new Date(Date.now() - 1000).toISOString(); });
  assert.equal((await target("POST", "/api/auth/verify", { verificationId: vid, code: ap.data.code, newPassword: "expired attempt" })).status, 400);

  const ap2 = await es("POST", `/api/verification/requests/${vid}/approve`, { reason: "Met in person at church", identityConfirmed: true });
  assert.equal((await es("POST", `/api/verification/approvals/${ap2.data.approvalId}/revoke`)).status, 200);
  assert.equal((await target("POST", "/api/auth/verify", { verificationId: vid, code: ap2.data.code, newPassword: "revoked attempt" })).status, 400);
});

test("an approver can't approve their own verification", async () => {
  const self = client();
  await self("GET", "/api/auth/options");
  const vid = (await self("POST", "/api/auth/recovery/start", { email: "es@example.test" })).data.verificationId;
  const es = await login("es@example.test");
  const r = await es("POST", `/api/verification/requests/${vid}/approve`, { reason: "It's me, honestly", identityConfirmed: true });
  assert.equal(r.status, 403);
  assert.ok(db().auditLog.some(e => e.action === "verification_self_approval_blocked"));
  // A different approver can.
  const bishop = await login("bishop@example.test");
  assert.equal((await bishop("POST", `/api/verification/requests/${vid}/approve`, { reason: "Called the ES directly", identityConfirmed: true })).status, 200);
});

test("new-device verification (when turned on) needs a code after the password", async () => {
  process.env.REQUIRE_NEW_DEVICE_VERIFICATION = "true";
  try {
    const c = client();
    await c("GET", "/api/auth/options");
    const noPw = await c("POST", "/api/auth/login", { email: "rs@example.test", password: "wrong pass" });
    assert.equal(noPw.status, 401, "no code is sent without the right password");
    const r = await c("POST", "/api/auth/login", { email: "rs@example.test", password: PW });
    assert.equal(r.data.status, "verify");
    assert.equal((await c("GET", "/api/auth/me")).status, 401, "no session yet");
    const mail = mails.filter(m => m.to === "rs@example.test").pop();
    const ok = await c("POST", "/api/auth/verify", { verificationId: r.data.verificationId, code: mail.code, rememberDevice: true });
    assert.equal(ok.status, 200);
    // Remembered: next login on this device goes straight in.
    const again = await c("POST", "/api/auth/login", { email: "rs@example.test", password: PW });
    assert.equal(again.data.status, "ok");
    // Forget the device: verification is needed again.
    const devices = (await c("GET", "/api/auth/devices")).data;
    assert.equal(devices.length, 1);
    await c("DELETE", `/api/auth/devices/${devices[0].id}`);
    const third = await c("POST", "/api/auth/login", { email: "rs@example.test", password: PW });
    assert.equal(third.data.status, "verify");
  } finally {
    delete process.env.REQUIRE_NEW_DEVICE_VERIFICATION;
  }
});

test("existing features still answer for the right people", async () => {
  const es = await login("es@example.test");
  for (const p of ["/api/goals", "/api/pulse", "/api/agendas", "/api/mission-plan", "/api/bishopric/agendas", "/api/prayer-list", "/api/member-callings", "/api/users", "/api/orgs", "/api/week", "/api/admin/security-status"]) {
    const r = await es("GET", p);
    assert.equal(r.status, 200, `${p}: ${JSON.stringify(r.data)?.slice(0, 200)}`);
  }
  const g = await es("POST", "/api/goals", { title: "Test goal", orgs: [] });
  assert.equal(g.status, 200);
  assert.ok(db().auditLog.some(e => e.action === "change" && e.details.path === "/api/goals"));
  assert.ok(db().auditLog.some(e => e.action === "sensitive_read" && e.details.path === "/api/prayer-list"));
});

test("OneNote webhook is off without a configured secret", async () => {
  const r = await client()("POST", "/api/bishopric/onenote/webhook", { webhookSecret: "placid-rose-onenote-2026", title: "x" }, { csrf: false });
  assert.equal(r.status, 401);
});

test("Ward Council webhook accepts the secret even if Railway kept quotes", async () => {
  const c = client();
  const ok = await c("POST", "/api/wardcouncil/onenote/webhook", { webhookSecret: "wc-test-secret-0123456789", title: "Agenda", content: "<p>Hi</p>" }, { csrf: false });
  assert.equal(ok.status, 200);
  const bad = await c("POST", "/api/wardcouncil/onenote/webhook", { webhookSecret: "nope", title: "x" }, { csrf: false });
  assert.equal(bad.status, 401);
  assert.match(bad.data.reason, /4 characters but the server expects 25/);
  assert.ok(!JSON.stringify(bad.data).includes("wc-test-secret"));
  const missing = await c("POST", "/api/wardcouncil/onenote/webhook", { secret: "x", title: "x" }, { csrf: false });
  assert.match(missing.data.reason, /no "webhookSecret" field/);
  const res = await fetch(base + "/api/wardcouncil/onenote/webhook", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "webhookSecret=x" });
  assert.equal(res.status, 401);
  assert.match((await res.json()).reason, /No JSON body/);
  const log = db().wardCouncilWebhookLog;
  assert.ok(log.length >= 4);
  assert.ok(!JSON.stringify(log).includes("wc-test-secret"));
});
