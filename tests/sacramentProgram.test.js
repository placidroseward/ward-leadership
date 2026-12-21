// Sacrament Program tests. Made-up people and a throwaway database only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "fs";
import { createServer } from "http";
import { tmpdir } from "os";
import { join } from "path";
import { createHash } from "crypto";
import * as P from "../src/lib/sacramentProgram.js";

const HEAD = ",Conducting,Presiding,Getting Speaker,Topic,Organ,Conducting Music,Prelude,Opening Hymn,Opening Prayer,Sacrament Hymn,Speaker1,Speaker2,Special #/Rest Hymn,Speaker 3,Speaker 4,Closing Hymn ,Benediction";
const CSV = [HEAD,
  '13-Dec,Bishop Sample,,,Hope,Org Person,Music Person,,2. Test Hymn,Ann Example,170. Test Hymn,Mary Smith-Jones- Faith,"Bob Demo - ""Be, not afraid""",N/A,Cal Test,,3. Test Hymn,Dee Example',
  "20-Dec,Bishop Sample,,,Christmas,Org Person,Music Person,,201. Test Hymn,Ann Example,170. Test Hymn,Bob Demo,,,,,202. Test Hymn,Dee Example"].join("\n");

const item = (type, name = "", detail = "") => ({ id: name || type, type, name, detail });
const six = [item("speaker", "A One"), item("music", "Ward choir", "Song"), item("speaker", "B Two"), item("speaker", "C Three"), item("hymn", "204. Silent Night"),
  item("speaker", "D Four"), item("testimony", "E Five"), item("speaker", "F Six"), item("speaker", "G Seven", "Hope"), item("other")];

test("names: a hyphenated surname isn't split into a topic", () => {
  assert.deepEqual(P.parseNameTopic("Mary Smith-Jones"), { name: "Mary Smith-Jones", topic: null });
  assert.deepEqual(P.parseNameTopic("Mary Smith-Jones - Hope"), { name: "Mary Smith-Jones", topic: "Hope" });
  assert.deepEqual(P.parseNameTopic("Al Lark- Christ's mission"), { name: "Al Lark", topic: "Christ's mission" });
  assert.deepEqual(P.parseNameTopic("Al Lark: Hope"), { name: "Al Lark", topic: "Hope" });
  assert.equal(P.parseNameTopic("N/A"), null);
});

test("dates: 2026 and 2027 sheets each get the right year", () => {
  assert.equal(P.inferSundayYear(["4-Jan", "11-Jan"], 2027), 2026);
  assert.equal(P.inferSundayYear(["3-Jan", "10-Jan"], 2026), 2027);
  assert.equal(P.rowsFromGrid([["", "Opening Prayer"], ["3-Jan", "Ann"]], 2027)[0].sundayKey, "2027-01-03");
});

test("custom program: any number of items, in order, on the printout", () => {
  const [row] = P.rowsFromGrid(P.parseCSVGrid(CSV), 2026).slice(1);
  const program = P.normalizeProgram({ title: "Christmas <Devotional>", items: six, overrides: { closingHymn: "209. Hark" }, hidden: ["sacrament", "bogus"] });
  const html = P.buildPrintHTML(row, {}, program, "11:00");
  const at = ["A One", "Ward choir", "B Two", "C Three", "204. Silent Night", "D Four", "E Five", "F Six", "G Seven"].map(n => html.indexOf(n));
  assert.ok(at.every((v, i) => v > 0 && (i === 0 || v > at[i - 1])), "all present, in order");
  assert.match(html, /Sixth Speaker/);
  assert.match(html, /209\. Hark/);
  assert.match(html, /11:00 AM/);
  assert.match(html, /Christmas &lt;Devotional&gt;/);
  assert.ok(!html.includes("Sacrament Hymn") && !html.includes(">Other<"), "hidden section and blank item left out");
  assert.deepEqual(program.hidden, ["sacrament"]);
});

test("regular program: the sheet's order, with GroupMe conducting changes", () => {
  const [row] = P.rowsFromGrid(P.parseCSVGrid(CSV), 2026);
  const r = P.resolveProgram(row, { conducting: "Brother Counselor" }, null);
  assert.equal(r.conducting, "Brother Counselor");
  assert.deepEqual(r.items.map(i => [i.label, i.name, i.detail]), [["First Speaker", "Mary Smith-Jones", "Faith"], ["Second Speaker", "Bob Demo", '"Be, not afraid"'], ["Third Speaker", "Cal Test", ""]]);
  assert.equal(P.resolveProgram(row, {}, null).conducting, "Bishop Sample");
});

test("paste: lines become typed items", () => {
  assert.deepEqual(P.parsePastedProgram("1. Speaker: Ann Lee - Hope\n\nWard choir: O Holy Night\nHymn: 204. Silent Night\nTestimony: Bob Demo\nMusical number: Violin solo - Carol\nCal Smith-Jones - Joy").map(i => [i.type, i.name, i.detail]), [
    ["speaker", "Ann Lee", "Hope"], ["music", "Ward choir", "O Holy Night"], ["hymn", "204. Silent Night", ""],
    ["testimony", "Bob Demo", ""], ["music", "Violin solo", "Carol"], ["speaker", "Cal Smith-Jones", "Joy"]]);
});

test("sheet copy goes in the Custom Program column, or a new one on the far right", () => {
  const grid = [["", "Opening Prayer", "Benediction"], ["13-Dec"], ["20-Dec", "Ann", "Bob", "a stray note"]];
  assert.deepEqual(P.customCellPosition(grid, 2026, "2026-12-20"), { headerRow: 0, row: 2, col: 4, needsHeader: true });
  grid[0][4] = "Custom Program";
  assert.deepEqual(P.customCellPosition(grid, 2026, "2026-12-20"), { headerRow: 0, row: 2, col: 4, needsHeader: false });
  assert.equal(P.customCellPosition(grid, 2026, "2026-12-27"), null);
  assert.deepEqual(P.programSpeakers(P.normalizeProgram({ items: six })).map(s => s.slot), [1, 2, 3, 4, 5, 6]);
});

// ─── API ──────────────────────────────────────────────────────────────────────
const dir = mkdtempSync(join(tmpdir(), "wc-prog-"));
const DB = join(dir, "db.json");
const PW = "correct horse 1";
let server, sheet, base;
before(async () => {
  sheet = createServer((req, res) => res.end(CSV));
  await new Promise(r => sheet.listen(0, "127.0.0.1", r));
  Object.assign(process.env, { DB_FILE: DB, NODE_ENV: "test", ARGON2_MEMORY_KIB: "1024", SACRAMENT_SHEET_CSV_URL: `http://127.0.0.1:${sheet.address().port}/x.csv` });
  delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
  const passwordHash = createHash("sha256").update(PW + "wc-salt-2026").digest("hex");
  writeFileSync(DB, JSON.stringify({ users: [
    { id: "u-es", firstName: "Alex", lastName: "Example", email: "es@example.test", calling: "Executive Secretary", orgKey: "exec_secretary", role: "admin", passwordHash },
    { id: "u-rs", firstName: "Jo", lastName: "Fake", email: "rs@example.test", calling: "Relief Society President", orgKey: "relief_society", role: "user", passwordHash },
    { id: "u-ax", firstName: "Ty", lastName: "Mock", email: "ax@example.test", calling: "Assistant Executive Secretary", orgKey: "asst_exec_secretary", role: "user", passwordHash },
  ] }));
  const { app } = await import("../server.js");
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server?.close(); sheet?.close(); rmSync(dir, { recursive: true, force: true }); });

async function login(email) {
  const headers = { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" };
  const res = await fetch(`${base}/api/auth/login`, { method: "POST", headers, body: JSON.stringify({ email, password: PW }) });
  assert.equal(res.status, 200, email);
  const Cookie = res.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
  return async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { ...headers, Cookie }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
}

test("API: save, conflict, reset, and who may do it", async () => {
  const es = await login("es@example.test");
  const url = "/api/sacrament/programs/2026-12-20";
  const sched = await es("GET", "/api/sacrament/schedule");
  assert.deepEqual(sched.data.rows.map(r => r.sundayKey), ["2026-12-13", "2026-12-20"]);
  assert.equal(sched.data.meetingTimes["2026"], "09:00");

  assert.equal((await es("GET", url)).data, null);
  const first = await es("PUT", url, { title: "Christmas", items: six, rev: 0 });
  assert.equal(first.data.rev, 1);
  assert.equal(first.data.items.length, 10);
  const stale = await es("PUT", url, { title: "Old copy", items: [], rev: 0 });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.current.title, "Christmas");
  assert.equal((await es("PUT", "/api/sacrament/programs/nope", { items: [] })).status, 400);

  assert.equal((await (await login("rs@example.test"))("GET", url)).status, 403);
  const ax = await login("ax@example.test");
  assert.equal((await ax("GET", url)).status, 200);
  assert.equal((await ax("PUT", url, { items: [], rev: 1 })).status, 403);

  assert.equal((await es("DELETE", url)).status, 200);
  assert.equal((await es("GET", url)).data, null);
});

test("API: saving announcements keeps a GroupMe conducting change", async () => {
  const es = await login("es@example.test");
  const url = "/api/sacrament/edits/2026-12-20";
  await es("PUT", url, { conducting: "Brother Counselor" });
  await es("PUT", url, { announcements: ["Hello"] });
  assert.equal((await es("GET", url)).data.conducting, "Brother Counselor");
  await es("PUT", url, { conducting: "" });
  assert.equal((await es("GET", url)).data.conducting, "");
  assert.ok(JSON.parse(readFileSync(DB, "utf8")).sacramentEdits.length === 1);
});
