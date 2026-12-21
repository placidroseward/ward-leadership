// Planner and speaker suggestion tests. Made-up people and an in-memory sheet.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createHash } from "crypto";
import * as P from "../src/lib/sacramentProgram.js";
import * as K from "../src/lib/speakerSuggestions.js";
import { fakeSheet } from "./fakeSheet.js";

const row = (sundayKey, o = {}) => ({ sundayKey, ...o });

test("week types follow the sheet's own wording", () => {
  const type = (o, p) => P.weekType(o, p);
  assert.equal(type({ Topic: "Fast Sunday?" }), "fast");
  assert.equal(type({ Topic: "Ward Conference", Speaker1: "N/A", Speaker2: "Bishop Cole" }), "regular", "N/A first speaker is not a Fast Sunday");
  assert.equal(type({ Topic: "Primary Program", Speaker1: "N/A" }), "regular");
  assert.equal(type({ Topic: "", Speaker1: "N/A" }), "fast");
  assert.equal(type({ Topic: "General Conference & Easter" }), "general");
  assert.equal(type({ Topic: "High Council- Marriage" }), "highCouncil");
  assert.equal(type({ Topic: "Christmas" }, true), "special");
  assert.deepEqual(P.typeChanges({ Topic: "Temples", Speaker2: "Ann" }, "fast"), [{ col: "Topic", value: "Fast Sunday" }, { col: "Speaker2", value: "" }]);
  assert.deepEqual(P.typeChanges({ Topic: "Temples" }, "highCouncil"), [{ col: "Topic", value: "High Council - Temples" }]);
  assert.deepEqual(P.typeChanges({ Topic: "High Council - Temples" }, "regular"), [{ col: "Topic", value: "Temples" }]);
});

test("open speaker slots", () => {
  assert.deepEqual(P.openSlots({ Speaker1: "N/A", Speaker2: "Ann - Hope", "Speaker 3": "TBD" }), [3]);
  assert.deepEqual(P.openSlots({ Topic: "High Council" }), [1], "the High Council brings the adults");
  assert.deepEqual(P.openSlots({ Topic: "Fast Sunday" }), []);
  assert.deepEqual(P.openSlots({}, true), []);
  assert.deepEqual(P.splitSpeaker(P.joinSpeaker("", "Hope")), { name: "", topic: "Hope" });
  assert.deepEqual(P.splitSpeaker(P.joinSpeaker("Mary Smith-Jones", "Hope")), { name: "Mary Smith-Jones", topic: "Hope" });
});

test("rotation: fills blanks month by month, keeps names already there", () => {
  const rows = [row("2027-01-03", { C: "Bishop Cole" }), row("2027-02-07", { C: "Brother Reyes" }), row("2027-02-14", { C: "Bishop Cole" }), row("2027-02-21", { C: "Brother Reyes" }), row("2027-02-28"),
    row("2027-03-07"), row("2027-04-04"), row("2027-05-02")];
  assert.equal(P.monthDefault(rows.slice(1, 5), "C"), "Brother Reyes");
  assert.deepEqual(P.rotationChanges(rows, "C", ["Bishop Cole", "Brother Reyes", "Brother Shaw"], "2027-01-01").map(c => [c.sundayKey, c.value]),
    [["2027-02-28", "Brother Reyes"], ["2027-03-07", "Brother Shaw"], ["2027-04-04", "Bishop Cole"], ["2027-05-02", "Brother Reyes"]]);
  assert.ok(P.samePerson("Nathan Cole", "Bishop Cole"));
});

// ─── Suggestions ──────────────────────────────────────────────────────────────
const M = (id, gender, birthDate, spoke, o = {}) => ({
  id, gender, birthDate, firstName: id, lastName: o.last || id, fullName: `${id} ${o.last || id}`, displayName: `${o.last || id}, ${id}`,
  activity: "active", speakingHistory: spoke ? [{ date: spoke }] : [], prayerHistory: [], ...o,
});
const open = () => ({ 1: { raw: "", open: true }, 2: { raw: "", open: true }, 3: { raw: "", open: true } });
const run = (members, o = {}) => K.suggestSpeakers({ members, sunday: "2027-01-24", today: "2026-12-21", slots: open(), ...o });
const ids = (l) => l.map(p => p.id);

test("youth: 12th birthday that year or older, under 18 on the day", () => {
  const g = (b, s = "2027-01-24") => K.speakerGroup({ birthDate: b }, s);
  assert.equal(g("2015-12-31"), "youth");
  assert.equal(g("2016-01-01"), "child");
  assert.equal(g("2009-01-25"), "youth");
  assert.equal(g("2009-01-24"), "adult");
});

test("only active, eligible people are suggested, longest wait first", () => {
  const people = [
    M("Old", "M", "1970-01-01", "2024-01-07"), M("Recent", "M", "1970-01-01", "2026-11-01"), M("Never", "M", "1970-01-01"),
    M("Gone", "M", "1970-01-01", null, { activity: "inactive" }), M("Unsure", "M", "1970-01-01", null, { activity: null }),
    M("Bish", "M", "1970-01-01"), M("Stake", "M", "1970-01-01", null, { stakeCalling: true }), M("Wont", "F", "1970-01-01", null, { unableSpeak: true }),
    M("Booked", "F", "1970-01-01", "2027-03-14"), M("Teen", "F", "2012-05-01"),
  ];
  const r = run(people, { bishopricIds: new Set(["Bish"]) });
  assert.deepEqual(ids(r.adults), ["Never", "Old", "Recent"]);
  assert.deepEqual(ids(r.youth), ["Teen"]);
  assert.deepEqual(ids(r.unknown.adults), ["Unsure"]);
  assert.equal(r.counts["Bishopric"], 1);
  assert.equal(r.counts["Stake Presidency or High Council"], 1);
  assert.equal(r.counts["Already scheduled to speak"], 1);
  assert.deepEqual(ids(run(people, { highCouncil: true }).youth), ["Teen"]);
  assert.equal(run(people, { highCouncil: true }).pairs.length, 0);
});

test("couples get a slight edge, not a jump to the front", () => {
  const a = M("Al", "M", "1980-01-01", "2024-01-07", { last: "Lark" });
  const other = M("Zed", "M", "1980-01-01", "2024-03-01");
  const near = run([a, other, M("Bea", "F", "1981-01-01", "2024-05-05", { last: "Lark" })]).pairs[0];
  assert.deepEqual([ids(near.people), near.reason], [["Al", "Bea"], "Likely husband and wife"]);
  const far = run([a, other, M("Bea", "F", "1981-01-01", "2026-06-07", { last: "Lark" })]).pairs[0];
  assert.deepEqual(ids(far.people), ["Al", "Zed"]);
});

test("Mother's Day: men; Father's Day: women; youth either way", () => {
  const people = [M("Man", "M", "1970-01-01"), M("Woman", "F", "1970-01-01"), M("Boy", "M", "2012-01-01"), M("Girl", "F", "2012-01-01")];
  assert.equal(K.parentsDay("2027-05-09"), "mothers"); assert.equal(K.parentsDay("2027-06-20"), "fathers"); assert.equal(K.parentsDay("2027-05-16"), null);
  const mom = run(people, { sunday: "2027-05-09" }), dad = run(people, { sunday: "2027-06-20" });
  assert.deepEqual(ids(mom.adults), ["Man"]); assert.deepEqual(ids(dad.adults), ["Woman"]);
  assert.equal(mom.youth.length, 2); assert.equal(dad.youth.length, 2);
});

// ─── API ──────────────────────────────────────────────────────────────────────
const dir = mkdtempSync(join(tmpdir(), "wc-plan-"));
const PW = "correct horse 1";
const HEAD = ["", ...P.PLAN_FIELDS.map(f => f.col === "Closing Hymn" ? "Closing Hymn " : f.col)];
const line = (date, o) => HEAD.map((h, i) => (i ? o[h.trim()] || "" : date));
let server, base, sheet;
before(async () => {
  sheet = fakeSheet({
    "2027 Sacrament Meeting": [HEAD, line("10-Jan", { Conducting: "Bishop Cole", Speaker1: "Tia Moss - Faith" }), line("17-Jan", { Topic: "High Council" })],
    "2025 Sacrament Meeting": [HEAD, line("5-Jan", { Speaker2: "Ann Lark- Hope" })],
    "Sacrament Speakers": [["Name", "Status", "2025"], ["Lark, Ann", "Active"], ["Reed, Sol", "Inactive"]],
  });
  Object.assign(process.env, { DB_FILE: join(dir, "db.json"), NODE_ENV: "test", ARGON2_MEMORY_KIB: "1024", GOOGLE_SERVICE_ACCOUNT_KEY: "{}" });
  const passwordHash = createHash("sha256").update(PW + "wc-salt-2026").digest("hex");
  const person = (id, firstName, lastName, birthDate, gender) => ({ id, firstName, lastName, givenNames: firstName, fullName: `${firstName} ${lastName}`, displayName: `${lastName}, ${firstName}`, birthDate, gender, middleNames: [], nicknames: [], inDirectory: true });
  writeFileSync(process.env.DB_FILE, JSON.stringify({
    users: [
      { id: "u-es", firstName: "Alex", lastName: "Example", email: "es@example.test", calling: "Executive Secretary", orgKey: "exec_secretary", role: "admin", passwordHash },
      { id: "u-b", firstName: "Nate", lastName: "Cole", email: "b@example.test", calling: "Bishop", orgKey: "bishopric", role: "user" },
      { id: "u-1", firstName: "Dan", lastName: "Reyes", email: "c@example.test", calling: "First Counselor", orgKey: "bishopric", role: "user" },
      { id: "u-ax", firstName: "Ty", lastName: "Mock", email: "ax@example.test", orgKey: "asst_exec_secretary", role: "user", passwordHash },
    ],
    prayerMembers: [person("ann", "Ann", "Lark", "1980-01-01", "F"), person("sol", "Sol", "Reed", "1980-01-01", "M"), person("tia", "Tia", "Moss", "2012-01-01", "F"), person("nate", "Nate", "Cole", "1975-01-01", "M")],
  }));
  const S = await import("../src/lib/prayerSheet.js");
  S.setSheetsClient(sheet);
  const { app } = await import("../server.js");
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server?.close(); rmSync(dir, { recursive: true, force: true }); setTimeout(() => process.exit(), 50).unref(); });
async function login(email) {
  const headers = { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" };
  const res = await fetch(`${base}/api/auth/login`, { method: "POST", headers, body: JSON.stringify({ email, password: PW }) });
  const Cookie = res.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
  return async (method, path, body) => { const r = await fetch(base + path, { method, headers: { ...headers, Cookie }, body: body && JSON.stringify(body) }); return { status: r.status, data: await r.json() }; };
}

test("API: planner saves to the sheet and never overwrites a newer entry", async () => {
  const es = await login("es@example.test");
  const s = await es("GET", "/api/sacrament/schedule");
  assert.equal(s.data.canWrite, true);
  assert.deepEqual(s.data.people.map(p => [p.title, p.fullName]), [["Bishop Cole", "Nate Cole"], ["Brother Reyes", "Dan Reyes"]]);
  const c = (o) => ({ sundayKey: "2027-01-10", col: "Speaker2", value: "Ann Lark - Hope", was: "", ...o });
  const out = await es("PUT", "/api/sacrament/schedule", { changes: [c(), c({ col: "Closing Hymn", value: "=1+1" }), c({ col: "Conducting", value: "Brother Reyes", was: "Someone Else" }), c({ sundayKey: "2027-12-26" })] });
  assert.equal(out.data.saved.length, 2);
  assert.deepEqual(out.data.conflicts.map(x => x.current ?? "missing"), ["Bishop Cole", "missing"]);
  const g = sheet.grids["2027 Sacrament Meeting"];
  assert.equal(g[1][HEAD.indexOf("Speaker2")], "Ann Lark - Hope");
  assert.equal(g[1][HEAD.indexOf("Conducting")], "Bishop Cole");
  assert.equal((await es("PUT", "/api/sacrament/schedule", { changes: [c({ col: "Custom Program" })] })).status, 400);
  assert.equal((await (await login("ax@example.test"))("PUT", "/api/sacrament/schedule", { changes: [c()] })).status, 403);
});

test("API: speaking history, activity and suggestions", async () => {
  const es = await login("es@example.test");
  await es("POST", "/api/prayer-list/sync", {});
  const by = Object.fromEntries((await es("GET", "/api/prayer-list")).data.members.map(m => [m.id, m]));
  assert.equal(by.ann.lastSpoke, "2025-01-05");
  assert.ok(by.ann.daysSinceSpoke > 700);
  assert.deepEqual([by.ann.activity.value, by.sol.activity.value, by.nate.activity.value], ["active", "inactive", null]);
  let r = (await es("GET", "/api/prayer-list/speaker-suggestions?sunday=2027-01-17")).data;
  assert.equal(r.type, "highCouncil");
  assert.deepEqual([r.slots[1].open, r.pairs.length], [true, 0]);
  await es("PATCH", "/api/prayer-list/members/sol", { activity: "active" });
  await es("POST", "/api/prayer-list/members/sol/decline", { sunday: "2027-01-10", kind: "speak" });
  r = (await es("GET", "/api/prayer-list/speaker-suggestions?sunday=2027-01-10")).data;
  assert.deepEqual([r.slots[1].raw, r.slots[2].open, r.slots[3].open], ["Tia Moss - Faith", false, true]);
  assert.deepEqual(r.declined.map(d => d.id), ["sol"]);
  assert.equal(r.counts["Bishopric"], 1);
  assert.equal((await es("GET", "/api/prayer-list/suggestions?sunday=2027-01-10")).data.declined.length, 0, "a speaking decline doesn't affect prayers");
});
