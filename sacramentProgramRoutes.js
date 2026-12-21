// ─── Sacrament Program API (Bishopric → Sacrament Program) ────────────────────
// The schedule is read from the "YYYY Sacrament Meeting" tabs in the Google
// Sheet. Custom programs are saved here, one per Sunday, and a plain-text copy
// goes in the "Custom Program" column of that Sunday's row.
// Access: /api/sacrament is Bishopric-only (security/gates.js).
import { randomUUID } from "crypto";
import { getAll, insert, update, remove } from "./src/lib/storage.js";
import { todayISO } from "./src/lib/prayerList.js";
import * as S from "./src/lib/prayerSheet.js";
import * as P from "./src/lib/sacramentProgram.js";
import { positionOf } from "./security/permissions.js";
import { sheetChanged } from "./prayerRoutes.js";

const COLLECTION = "sacramentPrograms";
const SUNDAY_KEY = /^\d{4}-\d{2}-\d{2}$/;
const findProgram = (key) => getAll(COLLECTION).find(p => p.sundayKey === key);

// The published copy of the sheet, used only when the app can't sign in to it.
const SHEET_CSV_URL = process.env.SACRAMENT_SHEET_CSV_URL ||
  "https://docs.google.com/spreadsheets/d/e/2PACX-1vQdl23Rb1bXooszhKH3On8dHLgfG4Oqpz5V0my6ip4NupYOZr_SuEo8kGXBY-waCDPhMiZE__jw-ZfU/pub?gid=201628214&single=true&output=csv";

async function readPublishedSheet(today) {
  const url = SHEET_CSV_URL + (SHEET_CSV_URL.includes("?") ? "&" : "?") + "cachebust=" + Date.now();
  const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`Spreadsheet returned ${r.status}`);
  const grid = P.parseCSVGrid(await r.text());
  return P.rowsFromGrid(grid, P.inferSundayYear(grid.map(x => x[0]), +today.slice(0, 4)));
}

async function readSchedule() {
  const today = todayISO();
  if (S.sheetsConfigured()) {
    try {
      const rows = await S.readMeetingSchedule(today);
      if (rows.length) return rows;
    } catch (err) {
      console.error("[SACRAMENT] Sheet read failed, using the published copy:", err.message);
    }
  }
  return readPublishedSheet(today);
}

// Copy to the sheet a few seconds after the last change to that Sunday.
const timers = new Map();
function scheduleSheetCopy(sundayKey) {
  if (!S.sheetsConfigured()) return;
  clearTimeout(timers.get(sundayKey));
  timers.set(sundayKey, setTimeout(async () => {
    timers.delete(sundayKey);
    const program = findProgram(sundayKey);
    let sheetError = null;
    try { await S.writeCustomProgram(sundayKey, program ? P.programToText(program) : ""); }
    catch (err) { sheetError = err.message; console.error("[SACRAMENT] Sheet copy failed:", err.message); }
    const now = findProgram(sundayKey);
    if (now) update(COLLECTION, now.id, { sheetError });
  }, 5000));
}

// Conducting and Getting Speakers choices, from the callings in the user list.
function bishopricPeople() {
  const users = getAll("users");
  const find = (pos) => users.find(u => u.lastName && positionOf(u) === pos);
  return [["bishop", find("bishop")], ["first", find("first_counselor")], ["second", find("second_counselor")]]
    .filter(([, u]) => u)
    .map(([role, u]) => ({ role, title: `${role === "bishop" ? "Bishop" : "Brother"} ${u.lastName.trim()}`, fullName: `${u.firstName || ""} ${u.lastName}`.trim() }));
}

export function registerSacramentProgramRoutes(app, { meetingTimeFor }) {
  app.get("/api/sacrament/schedule", async (req, res) => {
    try {
      const rows = await readSchedule();
      const meetingTimes = {};
      for (const y of new Set(rows.map(r => r.sundayKey.slice(0, 4)))) meetingTimes[y] = meetingTimeFor(new Date(+y, 0, 1));
      res.json({ rows, meetingTimes, people: bishopricPeople(), canWrite: S.sheetsConfigured() });
    } catch (err) {
      console.error("[SACRAMENT] Sheet fetch failed:", err.message);
      res.status(502).json({ error: "Could not reach the spreadsheet" });
    }
  });

  // Planner edits, written straight to the sheet.
  app.put("/api/sacrament/schedule", async (req, res) => {
    const list = Array.isArray(req.body?.changes) ? req.body.changes : [];
    const changes = list.map(c => ({ sundayKey: String(c?.sundayKey || ""), col: String(c?.col || ""), value: String(c?.value ?? "").replace(/\s+/g, " ").trim().slice(0, 500), was: String(c?.was ?? "").trim() }));
    if (!changes.length || changes.length > 500 || changes.some(c => !SUNDAY_KEY.test(c.sundayKey) || !P.PLAN_COLS.has(c.col))) return res.status(400).json({ error: "Invalid changes" });
    if (!S.sheetsConfigured()) return res.status(400).json({ error: "Google Sheets isn't set up, so the planner can't save." });
    try {
      const out = await S.writeScheduleCells(changes);
      if (out.saved.length) sheetChanged();
      res.json(out);
    } catch (err) {
      console.error("[PLANNER]", err.message);
      res.status(502).json({ error: err.message });
    }
  });

  // Newest first, for "copy a past program" and the markers in the date list.
  app.get("/api/sacrament/programs", (req, res) => {
    res.json(getAll(COLLECTION)
      .map(({ sundayKey, title, items }) => ({ sundayKey, title, items }))
      .sort((a, b) => b.sundayKey.localeCompare(a.sundayKey)));
  });

  app.get("/api/sacrament/programs/:sundayKey", (req, res) => {
    res.json(findProgram(req.params.sundayKey) || null);
  });

  // `rev` is the version the editor started from. If someone else has saved
  // since, refuse rather than silently overwrite their work.
  app.put("/api/sacrament/programs/:sundayKey", (req, res) => {
    const { sundayKey } = req.params;
    if (!SUNDAY_KEY.test(sundayKey) || !Array.isArray(req.body?.items)) return res.status(400).json({ error: "Invalid program" });
    const existing = findProgram(sundayKey);
    if ((existing?.rev || 0) !== (req.body.rev || 0)) {
      return res.status(409).json({ error: "Someone else changed this program", current: existing || null });
    }
    const fields = {
      ...P.normalizeProgram(req.body),
      rev: (existing?.rev || 0) + 1,
      updatedAt: new Date().toISOString(),
      updatedBy: `${req.user.firstName || ""} ${req.user.lastName || ""}`.trim(),
    };
    const saved = existing ? update(COLLECTION, existing.id, fields) : insert(COLLECTION, { id: randomUUID(), sundayKey, ...fields });
    scheduleSheetCopy(sundayKey);
    sheetChanged();
    res.json(saved);
  });

  // Back to whatever the spreadsheet says.
  app.delete("/api/sacrament/programs/:sundayKey", (req, res) => {
    const existing = findProgram(req.params.sundayKey);
    if (existing) { remove(COLLECTION, existing.id); scheduleSheetCopy(existing.sundayKey); sheetChanged(); }
    res.json({ ok: true });
  });
}
