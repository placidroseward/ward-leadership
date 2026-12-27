// Youth Interviews: rules + the full invite → respond → confirm loop.
// Throwaway database and made-up people — never real ward data.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createHash } from "crypto";
import * as Y from "../src/lib/youthInterviews.js";

// ─── Rules ────────────────────────────────────────────────────────────────────
test("youth runs from January of the year they turn 12 through age 18", () => {
  const t = "2027-01-05";
  assert.equal(Y.youthInfo({ birthDate: "2015-12-31" }, t).isYouth, true, "turns 12 in Dec 2027, still 11");
  assert.equal(Y.youthInfo({ birthDate: "2016-01-01" }, t).isYouth, false, "turns 12 in 2028");
  assert.equal(Y.youthInfo({ birthDate: "2008-06-01" }, t).isYouth, true, "18");
  assert.equal(Y.youthInfo({ birthDate: "2007-06-01" }, t).isYouth, false, "19");
});

test("classes follow the year someone turns 12 / 14 / 16", () => {
  const lvl = (b, t = "2026-03-01") => Y.youthInfo({ birthDate: b }, t).level;
  assert.equal(lvl("2014-11-01"), 0);  // turns 12 this year
  assert.equal(lvl("2012-12-01"), 1);  // turns 14 this year → Teacher / Messengers of Hope
  assert.equal(lvl("2013-01-01"), 0);  // turns 13
  assert.equal(lvl("2010-12-01"), 2);  // turns 16 → Priest / Builders of Faith
  assert.equal(Y.advancement({ gender: "F", level: 1, baptized: true }).label, "Messengers of Hope");
  const due = Y.advancement({ gender: "M", level: 1, baptized: true, recordedOffice: "deacon" });
  assert.equal(due.label, "Deacon"); assert.equal(due.due, "Teacher");
  assert.equal(Y.advancement({ gender: "M", level: 2, baptized: false, recordedOffice: "" }).due, null, "unbaptized: no ordination due");
});

test("gender and class filters follow the Class Advancement column", () => {
  const row = (gender, level, recordedOffice, baptized = true) => ({ gender, advancement: Y.advancement({ gender, level, baptized, recordedOffice }) });
  const behind = row("M", 1, "deacon"), teacher = row("M", 1, "teacher"), unrecorded = row("M", 1, ""), unbaptized = row("M", 1, "", false), messenger = row("F", 1);
  const all = [behind, teacher, unrecorded, unbaptized, messenger];
  const pick = (f) => all.filter(r => Y.matchesGroup(r, f));
  assert.deepEqual(pick({}), all);
  assert.deepEqual(pick({ gender: "F" }), [messenger]);
  assert.deepEqual(pick({ classKey: "deacon" }), [behind], "holds Deacon, even though old enough for Teacher");
  assert.deepEqual(pick({ classKey: "teacher" }), [teacher, unrecorded, unbaptized]);
  assert.deepEqual(pick({ gender: "F", classKey: "messengers" }), [messenger]);
  assert.deepEqual(pick({ gender: "M", classKey: "messengers" }), []);
});

test("annual and semi-annual alternate every 6 months, from the scheduled date", () => {
  const n = Y.nextInterview({ lastAnnual: "2026-06-07" }, [], "2026-09-01");
  assert.deepEqual([n.type, n.due], ["semi", "2026-12-07"]);
  const sched = Y.nextInterview({ lastAnnual: "2026-06-07" }, [{ type: "semi", status: "confirmed", start: "2026-12-06T18:15:00.000Z" }], "2026-09-01");
  assert.equal(sched.scheduled.type, "semi");
  assert.deepEqual(sched.after, { type: "annual", due: "2027-06-06" });
  assert.equal(Y.nextInterview({}, [], "2026-09-01").type, "annual", "never interviewed → annual now");
});

test("the bishop takes semi-annuals for less active, inactive or unbaptized youth", () => {
  const users = [{ id: "b", position: "bishop" }, { id: "c1", position: "first_counselor" }, { id: "c2", position: "second_counselor" }];
  assert.equal(Y.pickInterviewer({ type: "annual", rec: { status: "active", baptized: true }, users }).user.id, "b");
  assert.equal(Y.pickInterviewer({ type: "semi", rec: { status: "inactive", baptized: true }, users }).user.id, "b");
  assert.equal(Y.pickInterviewer({ type: "semi", rec: { status: "less_active", baptized: true }, users }).user.id, "b");
  assert.equal(Y.pickInterviewer({ type: "semi", rec: { status: "active", baptized: false }, users }).user.id, "b");
  const semi = Y.pickInterviewer({ type: "semi", rec: { status: "active", baptized: true }, users, settings: { counselorByClass: { teacher: "c2" } }, classKey: "teacher" });
  assert.equal(semi.user.id, "c2");
  assert.equal(Y.pickInterviewer({ type: "semi", rec: { status: "active", baptized: true }, users, settings: {}, classKey: "deacon" }).choices.length, 2);
});

test("Denver wall-clock times survive daylight saving changes", () => {
  assert.equal(new Date(Y.zonedToUtcMs("2026-01-04", "11:00")).toISOString(), "2026-01-04T18:00:00.000Z");
  assert.equal(new Date(Y.zonedToUtcMs("2026-07-05", "11:00")).toISOString(), "2026-07-05T17:00:00.000Z");
  assert.equal(new Date(Y.zonedToUtcMs("2026-03-08", "18:00")).toISOString(), "2026-03-09T00:00:00.000Z");
});

test("slots sit next to existing appointments inside office hours", () => {
  const z = (d, t) => Y.zonedToUtcMs(d, t);
  const ev = (d, a, b, title = "Appt") => ({ title, startMs: z(d, a), endMs: z(d, b) });
  const events = [ev("2027-01-03", "09:00", "11:00", "Church"), ev("2027-01-03", "12:00", "12:15"), ev("2027-01-03", "12:15", "12:30")];
  const slots = Y.findSlots({ role: "counselor", events, fromISO: "2027-01-03", days: 1, nowMs: 0 });
  assert.deepEqual(slots.map(s => Y.zonedParts(s.startMs).hhmm), ["11:45", "12:30"], "right before / after the other appointments, not after church");
  assert.equal(slots[0].gapMinutes, 0);
  // No appointments → first slot after church ends.
  const empty = Y.findSlots({ role: "counselor", events: [ev("2027-01-10", "09:00", "11:00", "Church")], fromISO: "2027-01-10", days: 1, nowMs: 0 });
  assert.equal(Y.zonedParts(empty[0].startMs).hhmm, "11:00");
  // Bishop also has Tuesday evenings; counselors don't. Ends by 3:30 on Sunday.
  const tue = Y.findSlots({ role: "bishop", events: [], fromISO: "2027-01-05", days: 1, nowMs: 0 });
  assert.equal(Y.zonedParts(tue[0].startMs).hhmm, "18:00");
  assert.equal(Y.findSlots({ role: "counselor", events: [], fromISO: "2027-01-05", days: 1, nowMs: 0 }).length, 0);
  const late = Y.findSlots({ role: "counselor", events: [ev("2027-01-03", "11:00", "15:15")], fromISO: "2027-01-03", days: 1, nowMs: 0, perDay: 9 });
  assert.deepEqual(late.map(s => Y.zonedParts(s.startMs).hhmm), ["15:15"], "last slot ends at 3:30");
  // Stake conference (all-day) blocks the Sunday.
  const conf = Y.findSlots({ role: "counselor", events: [{ title: "Stake Conference", allDay: true, startDate: "2027-01-03", endDate: "2027-01-04" }], fromISO: "2027-01-03", days: 1, nowMs: 0 });
  assert.equal(conf.length, 0);
});

test("a counselor isn't blocked by the other counselor's youth interviews", () => {
  const evs = [{ title: "x", interviewerUserId: "c2", startMs: 1, endMs: 2 }, { title: "Bishopric", startMs: 3, endMs: 4 }];
  assert.equal(Y.busyFor(evs, "c1").length, 1);
  assert.equal(Y.busyFor(evs, "c2").length, 2);
});

test("calendar invites are valid iCalendar", () => {
  const ics = Y.buildIcs({ uid: "u1@x", startMs: Date.UTC(2027, 0, 3, 18, 15), endMs: Date.UTC(2027, 0, 3, 18, 30), summary: "Annual youth interview – Sam, with Bishop A; B", location: "Office", organizer: { email: "w@example.test" }, attendee: { name: "Kid", email: "k@example.test" } });
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /DTSTART:20270103T181500Z/);
  assert.match(ics, /SUMMARY:Annual youth interview – Sam\\, with Bishop A\\; B/);
  assert.ok(ics.split("\r\n").every(l => Buffer.byteLength(l) <= 75));
});

test("spreadsheet cells: dates, month-only recommends, highlight colours", () => {
  assert.equal(Y.cellToISO("2 Feb 2011"), "2011-02-02");
  assert.equal(Y.cellToISO(new Date(Date.UTC(2025, 4, 25))), "2025-05-25");
  assert.equal(Y.cellToMonthEnd("Apr 2026"), "2026-04-30");
  assert.equal(Y.cellToMonthEnd("Jun 2025 / 8-10"), "2025-06-30");
  assert.equal(Y.fillMeaning("FFFFFF00"), "inactive");
  assert.equal(Y.fillMeaning("FFDAEEF3"), "male");
  assert.equal(Y.fillMeaning("FFFFC6C6"), "female");
  assert.equal(Y.recommendStatus({ has: true, expires: "2026-04-30" }, "2026-05-01").status, "expired");
});

// ─── The full loop through the API ────────────────────────────────────────────
const dir = mkdtempSync(join(tmpdir(), "wc-youth-"));
const DB = join(dir, "db.json");
process.env.DB_FILE = DB;
process.env.NODE_ENV = "test";
process.env.ARGON2_MEMORY_KIB = "1024";
delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
delete process.env.GOOGLE_CALENDAR_ID;
process.env.GMAIL_ADDRESS = "ward@example.test";

const legacy = (pw) => createHash("sha256").update(pw + "wc-salt-2026").digest("hex");
const PW = "correct horse 1";
const year = new Date().getFullYear();
const users = [
  { id: "u-es", firstName: "Alex", lastName: "Example", email: "es@example.test", calling: "Executive Secretary", orgKey: "exec_secretary", role: "admin", gender: "brother" },
  { id: "u-bishop", firstName: "Sam", lastName: "Sample", email: "bishop@example.test", calling: "Bishop", orgKey: "bishopric", role: "admin", gender: "brother" },
  { id: "u-c1", firstName: "Chris", lastName: "Test", email: "c1@example.test", calling: "First Counselor", orgKey: "bishopric", role: "user", gender: "brother" },
  { id: "u-c2", firstName: "Pat", lastName: "Demo", email: "c2@example.test", calling: "Second Counselor", orgKey: "bishopric", role: "user", gender: "brother" },
  { id: "u-aes", firstName: "Lee", lastName: "Mock", email: "aes@example.test", calling: "Assistant Executive Secretary", orgKey: "asst_exec_secretary", role: "user", gender: "brother" },
  { id: "u-rs", firstName: "Jo", lastName: "Fake", email: "rs@example.test", calling: "Relief Society President", orgKey: "relief_society", role: "user" },
];
const member = (id, last, first, gender, birthDate, extra = {}) => ({
  id, displayName: `${last}, ${first}`, lastName: last, givenNames: first, firstName: first, middleNames: [], fullName: `${first} ${last}`,
  nicknames: [], annotations: [], gender, birthDate, phone: "", email: "", identity: `${last.toLowerCase()}|${first.toLowerCase()}`, inDirectory: true, ...extra,
});
const members = [
  member("m-kid", "Rivera", "Milo", "M", `${year - 14}-03-15`, { phone: "801-555-0101" }),
  member("m-dad", "Rivera", "Dan", "M", `${year - 44}-01-01`, { phone: "801-555-0102", email: "dan@example.test" }),
  member("m-mom", "Rivera", "Lena", "F", `${year - 42}-01-01`, { phone: "801-555-0103" }),
  member("m-yw", "Okafor", "Ada", "F", `${year - 16}-08-01`, { annotations: ["Not Baptized"] }),
  member("m-adult", "Stone", "Ray", "M", `${year - 30}-05-05`),
];

let server, base, mails = [];
before(async () => {
  writeFileSync(DB, JSON.stringify({ users: users.map(p => ({ ...p, passwordHash: legacy(PW) })), prayerMembers: members }));
  const { app } = await import("../server.js");
  (await import("../src/lib/outboundMail.js")).setOutboundTransport(async (m) => { mails.push(m); return { ok: true }; });
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server?.close(); rmSync(dir, { recursive: true, force: true }); });
const db = () => JSON.parse(readFileSync(DB, "utf8"));

function client() {
  const jar = {};
  return async (method, path, body, { csrf = true, form = false } = {}) => {
    const h = {};
    if (body !== undefined) h["Content-Type"] = form ? "application/x-www-form-urlencoded" : "application/json";
    if (csrf) h["X-Requested-With"] = "XMLHttpRequest";
    const cookie = Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) h.Cookie = cookie;
    const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : form ? new URLSearchParams(body).toString() : JSON.stringify(body) });
    for (const sc of res.headers.getSetCookie()) { const [kv] = sc.split(";"); const i = kv.indexOf("="); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await res.text();
    let data = null; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data };
  };
}
async function login(email) {
  const c = client();
  await c("GET", "/api/auth/options");
  const r = await c("POST", "/api/auth/login", { email, password: PW });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return c;
}

test("only the bishopric can open Youth Interviews", async () => {
  assert.equal((await client()("GET", "/api/youth-interviews")).status, 401);
  assert.equal((await (await login("rs@example.test"))("GET", "/api/youth-interviews")).status, 403);
});

test("youth list: directory youth only, parents guessed, unbaptized flagged", async () => {
  const es = await login("es@example.test");
  const r = await es("GET", "/api/youth-interviews");
  assert.equal(r.status, 200);
  const names = r.data.youth.map(y => y.name);
  assert.deepEqual(names, ["Okafor, Ada", "Rivera, Milo"]);
  const milo = r.data.youth.find(y => y.id === "m-kid");
  assert.equal(milo.dad.name, "Dan Rivera"); assert.equal(milo.mom.name, "Lena Rivera"); assert.equal(milo.dad.guessed, true);
  assert.equal(milo.next.type, "annual");
  const ada = r.data.youth.find(y => y.id === "m-yw");
  assert.equal(ada.statusLabel, "active-unbaptized"); assert.equal(ada.bishopOnly, true);
});

test("suggest → propose → family accepts → invites go out → next one suggested 6 months later", async () => {
  const es = await login("es@example.test");
  // Put Milo's last annual 6 months ago so a semi-annual is due now.
  const sixAgo = new Date(Date.now() - 183 * 86400000).toISOString().slice(0, 10);
  assert.equal((await es("PATCH", "/api/youth-interviews/youth/m-kid", { lastAnnual: sixAgo, recordedOffice: "deacon" })).status, 200);
  const sug = await es("POST", "/api/youth-interviews/youth/m-kid/suggest", {});
  assert.equal(sug.status, 200, JSON.stringify(sug.data));
  assert.equal(sug.data.type, "semi");
  assert.equal(sug.data.options.length, 2, "either counselor");
  const opt = sug.data.options[0];
  assert.ok(opt.slots.length, "found a slot");
  assert.equal(new Date(opt.slots[0].start).getUTCDay(), 0, "counselors meet on Sundays");

  const p = await es("POST", "/api/youth-interviews/youth/m-kid/propose", { type: "semi", interviewerId: opt.interviewer.id, start: opt.slots[0].start });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  const appt = p.data.appointment;
  assert.equal(appt.status, "proposed");
  assert.equal(appt.recipients.youth.token, undefined, "tokens never go to the browser");
  // Hold on the counselor calendar, tagged for that counselor.
  const hold = db().calendarEvents.find(e => e.youthApptId === appt.id);
  assert.equal(hold.calendarKey, "counselor"); assert.match(hold.title, /^Tentative: Semi-annual youth interview – Milo Rivera/);
  // Dad has email → emailed now. Everyone with a phone gets a ready-to-send text.
  assert.ok(mails.some(m => m.to === "dan@example.test" && /Youth interview for Milo/.test(m.subject)));
  assert.deepEqual(appt.outbox.map(t => t.key).sort(), ["dad", "mom", "youth"]);
  assert.match(appt.outbox.find(t => t.key === "youth").body, /\/i\/[\w-]{20,}/);
  // A second proposal while one is open is refused.
  assert.equal((await es("POST", "/api/youth-interviews/youth/m-kid/propose", { type: "annual", interviewerId: "u-bishop", start: opt.slots[1]?.start || opt.slots[0].start })).status, 409);

  // Mom opens her link, fixes her email, then accepts.
  const token = db().youthAppointments[0].recipients.mom.token;
  const anon = client();
  const pg = await anon("GET", `/i/${token}`);
  assert.equal(pg.status, 200); assert.match(pg.data, /would like to meet with Milo/); assert.doesNotMatch(pg.data, /Rivera/, "no surname or other data on the public page");
  const upd = await anon("POST", `/i/${token}`, { action: "contact", email: "lena@example.test" }, { csrf: false, form: true });
  assert.match(upd.data, /your info is updated/);
  mails = [];
  const acc = await anon("POST", `/i/${token}`, { action: "accept" }, { csrf: false, form: true });
  assert.match(acc.data, /confirmed/);
  const a2 = db().youthAppointments[0];
  assert.equal(a2.status, "confirmed");
  assert.ok(!db().calendarEvents.find(e => e.youthApptId === a2.id).title.startsWith("Tentative"));
  const to = mails.map(m => m.to).sort();
  assert.deepEqual(to, ["c1@example.test", "dan@example.test", "lena@example.test"].filter(x => to.includes(x)).sort());
  assert.ok(to.includes(opt.interviewer.id === "u-c1" ? "c1@example.test" : "c2@example.test"), "interviewer invited");
  assert.ok(to.includes("lena@example.test"), "updated email is used");
  assert.ok(mails.every(m => /BEGIN:VCALENDAR/.test(m.ics)), "every confirmation carries an invite");

  // The secretary's report shows the family's update until it's entered in church records.
  const list = await es("GET", "/api/youth-interviews");
  const milo = list.data.youth.find(y => y.id === "m-kid");
  assert.deepEqual(milo.updatedFields, ["momEmail"]);
  assert.equal(milo.mom.email, "lena@example.test");
  assert.equal(milo.semi.scheduled.status, "confirmed");
  assert.ok(milo.annual.due > milo.semi.scheduled.start.slice(0, 10), "annual suggested ~6 months after the semi");
  const uid = milo.updates[0].id;
  await es("POST", `/api/youth-interviews/youth/m-kid/updates/${uid}/entered`, {});
  assert.deepEqual((await es("GET", "/api/youth-interviews")).data.youth.find(y => y.id === "m-kid").updatedFields, []);

  // After the time passes the nightly sweep marks it held.
  const { sweep } = await import("../youthInterviewRoutes.js");
  await sweep(Date.parse(a2.end) + 60000);
  assert.equal(db().youthAppointments[0].status, "completed");
});

test("declining releases the hold; the public page can't be used across appointments", async () => {
  const es = await login("es@example.test");
  const sug = await es("POST", "/api/youth-interviews/youth/m-yw/suggest", {});
  assert.equal(sug.status, 200, JSON.stringify(sug.data));
  assert.equal(sug.data.options[0].interviewer.id, "u-bishop", "unbaptized → bishop");
  const p = await es("POST", "/api/youth-interviews/youth/m-yw/propose", { type: sug.data.type, interviewerId: "u-bishop", start: sug.data.options[0].slots[0].start });
  assert.equal(p.status, 200, JSON.stringify(p.data));
  assert.equal(db().calendarEvents.find(e => e.youthApptId === p.data.appointment.id).calendarKey, "bishop_appointments");
  const token = db().youthAppointments.find(a => a.id === p.data.appointment.id).recipients.youth.token;
  const r = await client()("POST", `/i/${token}`, { action: "decline", note: "Out of town" }, { csrf: false, form: true });
  assert.match(r.data, /Thanks for letting us know/);
  assert.equal(db().youthAppointments.find(a => a.id === p.data.appointment.id).status, "declined");
  assert.equal(db().calendarEvents.find(e => e.youthApptId === p.data.appointment.id), undefined);
  assert.equal((await client()("GET", "/i/not-a-real-token-at-all-xx")).status, 404);
});

// ─── Assistant Executive Secretary ───────────────────────────────────────────
test("assistant executive secretary: runs Youth Interviews, views the rest read-only", async () => {
  const a = await login("aes@example.test");
  const me = (await a("GET", "/api/auth/me")).data.user;
  assert.equal(me.position, "assistant_executive_secretary");
  assert.equal(me.title, "Brother Mock");
  assert.deepEqual(
    { b: me.permissions.bishopric, edit: me.permissions.bishopricEdit, nb: me.permissions.bishopricNotebook, yi: me.permissions.youthInterviews, users: me.permissions.viewUsers, wc: me.permissions.wardCouncil, admin: me.permissions.admin },
    { b: true, edit: false, nb: false, yi: true, users: true, wc: false, admin: false });
  assert.deepEqual(me.permissions.calendars.sort(), ["bishop_appointments", "counselor", "ward"]);

  // Youth Interviews: full use.
  assert.equal((await a("GET", "/api/youth-interviews")).status, 200);
  assert.equal((await a("PATCH", "/api/youth-interviews/youth/m-kid", { notes: "from the assistant" })).status, 200);
  const sug = await a("POST", "/api/youth-interviews/youth/m-kid/suggest", {});
  assert.equal(sug.status, 200, JSON.stringify(sug.data));
  // The directory upload the Youth Interviews tab offers is allowed (400 = no file, not 403).
  assert.equal((await a("POST", "/api/prayer-list/directory/preview", {})).status, 400);

  // Other Bishopric pages: read yes, change no.
  assert.equal((await a("GET", "/api/prayer-list")).status, 200);
  assert.equal((await a("GET", "/api/sacrament/edits/2027-01-03")).status, 200);
  const w = await a("PUT", "/api/sacrament/edits/2027-01-03", { openingPrayer: "x" });
  assert.equal(w.status, 403); assert.match(w.data.error, /view this page but not change it/);
  assert.equal((await a("POST", "/api/prayer-list/sync", {})).status, 403);
  // No Bishopric Notebook, no Ward Council.
  assert.equal((await a("GET", "/api/config/bishopric_onenote_url")).status, 403);
  assert.equal((await a("GET", "/api/goals")).status, 403);

  // Users: list yes, change no.
  assert.equal((await a("GET", "/api/users")).status, 200);
  assert.equal((await a("POST", "/api/users", { firstName: "N", email: "n@example.test" })).status, 403);
  assert.equal((await a("PUT", "/api/users/u-rs", { calling: "x" })).status, 403);

  // Full Bishopric still has the notebook; everyone else still can't list users.
  assert.equal((await (await login("es@example.test"))("GET", "/api/config/bishopric_onenote_url")).status, 200);
  assert.equal((await (await login("rs@example.test"))("GET", "/api/users")).status, 403);
});

// ─── Bishopric agenda assignments ────────────────────────────────────────────
test("bishopric agenda: leaves out the assistant, and admins can switch anyone on or off", async () => {
  const es = await login("es@example.test");
  const names = async () => (await es("GET", "/api/bishopric/prayer-pool")).data.map(m => m.id).sort();
  assert.deepEqual(await names(), ["u-bishop", "u-c1", "u-c2", "u-es"]);
  const listed = (await es("GET", "/api/users")).data.find(u => u.id === "u-aes");
  assert.equal(listed.inBishopricAgenda, false);

  assert.equal((await es("PUT", "/api/users/u-aes", { bishopricAgenda: true })).status, 200);
  assert.equal((await es("PUT", "/api/users/u-c2", { bishopricAgenda: false })).status, 200);
  assert.deepEqual(await names(), ["u-aes", "u-bishop", "u-c1", "u-es"]);

  // Only an admin can change it, even on your own profile.
  const c1 = await login("c1@example.test");
  await c1("PUT", "/api/users/u-c1", { bishopricAgenda: false });
  assert.ok((await names()).includes("u-c1"));
});
