// ─── Prayer List API (Bishopric → Prayer List) ────────────────────────────────
// The app's database is the master copy of the prayer list. Prayers and
// speakers are read from the "YYYY Sacrament Meeting" tabs in the Google
// Sheet, and the list is written back to a tab in that sheet.
import express from "express";
import cron from "node-cron";
// Background jobs are skipped under automated tests.
const scheduleJob = (...a) => (process.env.NODE_ENV === "test" ? null : cron.schedule(...a));
import { randomUUID } from "crypto";
import { getAll, getById, insert, update, remove, replaceAll } from "./src/lib/storage.js";
import * as L from "./src/lib/prayerList.js";
import * as S from "./src/lib/prayerSheet.js";
import { programSpeakers, isSlotOpen, weekType } from "./src/lib/sacramentProgram.js";
import * as K from "./src/lib/speakerSuggestions.js";
import { canSeeBishopric } from "./security/permissions.js";

const MEMBERS = "prayerMembers";
const DECLINES = "prayerDeclines";
const STATE = "prayerState";          // single record, id "main"
const BISHOPRIC_TAB_ORGS = new Set(["bishopric", "exec_secretary", "ward_clerk"]);
const SYNC_MAX_AGE_MS = 10 * 60 * 1000;

// ─── State helpers ────────────────────────────────────────────────────────────
function getState() {
  const s = getAll(STATE).find(r => r.id === "main");
  if (s) return s;
  return insert(STATE, {
    id: "main",
    settings: { ...L.DEFAULT_SETTINGS },
    sheetTab: "Prayer List (App)",
    ownerUserId: null,
    lastDirectoryUploadAt: null, lastDirectoryUploadBy: null, lastDirectoryCount: null,
    lastSyncAt: null, lastSyncError: null, syncWarnings: [],
    lastWriteAt: null, lastWriteError: null,
    meetings: [], unmatched: [], ignoredNames: [],
  });
}
function setState(patch) { getState(); return update(STATE, "main", patch); }
const settingsOf = (st) => ({ ...L.DEFAULT_SETTINGS, ...(st.settings || {}) });

// The signed-in user comes from the server session (never a client header).
function userFrom(req) {
  return req.user || null;
}
function requireBishopricTab(req, res, next) {
  const u = userFrom(req);
  if (!canSeeBishopric(u)) {
    return res.status(403).json({ error: "Bishopric access required" });
  }
  req.user = u;
  next();
}

// Who gets the "upload a new directory" reminder: the chosen owner, else the
// Executive Secretary, else the first admin.
function ownerUserId(st = getState()) {
  const users = getAll("users");
  if (st.ownerUserId && users.some(u => u.id === st.ownerUserId)) return st.ownerUserId;
  return (users.find(u => u.orgKey === "exec_secretary") || users.find(u => u.role === "admin"))?.id || null;
}

// Prayer-list members who are in the Bishopric organization in the app.
function bishopricMemberIds(members) {
  const match = L.buildMatcher(members);
  const ids = new Set();
  for (const u of getAll("users")) {
    if (u.orgKey !== "bishopric") continue;
    const hit = match(`${u.firstName || ""} ${u.lastName || ""}`);
    if (hit.member) ids.add(hit.member.id);
  }
  return ids;
}

// Who can't be asked to speak because of a calling: the Bishopric (from the
// user list and the Member Callings report) and stake leaders (from the report;
// they can also be marked by hand on the list).
function callingIds(members) {
  const match = L.buildMatcher(members);
  const bishopricIds = bishopricMemberIds(members), stakeIds = new Set();
  for (const c of getAll("callingsWith")) {
    const stake = K.STAKE_CALLING.test(`${c.organization} ${c.calling}`);
    if (!stake && !K.BISHOPRIC_CALLING.test(String(c.calling || "").trim())) continue;
    const hit = match(c.fullName).member;
    if (hit) (stake ? stakeIds : bishopricIds).add(hit.id);
  }
  return { bishopricIds, stakeIds };
}

// Youth marked less active or inactive in Youth Interviews. (A record there says
// "active" until someone changes it, so "active" tells us nothing.)
function loadMembers() {
  const inactive = new Set(getAll("youthRecords").filter(r => r.status && r.status !== "active").map(r => r.id));
  return getAll(MEMBERS).map(m => (inactive.has(m.id) ? { ...m, youthStatus: "inactive" } : m));
}

function ctx(members, st = getState()) {
  return { today: L.todayISO(), settings: settingsOf(st), bishopricIds: bishopricMemberIds(members) };
}

// Member + computed columns for the table.
function present(members, st = getState()) {
  const c = ctx(members, st);
  const { stakeIds } = callingIds(members);
  const familyOf = L.buildFamilies(members);
  const familySize = {};
  for (const f of familyOf.values()) familySize[f] = (familySize[f] || 0) + 1;
  return members.map(m => {
    const s = L.memberStatus(m, c);
    const fam = familyOf.get(m.id);
    return {
      id: m.id, name: m.displayName, fullName: m.fullName, lastName: m.lastName,
      gender: m.gender, age: s.age, birthDate: m.birthDate,
      phone: m.phone, email: m.email,
      unable: !!m.unable, unableNote: m.unableNote || "",
      deferredUntil: m.deferredUntil && m.deferredUntil > c.today ? m.deferredUntil : null, deferNote: m.deferNote || "",
      lastPrayed: s.lastPrayed, lastRole: s.lastRole, daysSince: s.daysSince,
      scheduled: s.scheduled, timesPrayed: s.timesPrayed,
      ...K.speakingSummary(m, c.today), activity: K.activityOf(m, c.today), unableSpeak: !!m.unableSpeak,
      stakeCalling: !!m.stakeCalling || stakeIds.has(m.id), stakeFromReport: stakeIds.has(m.id),
      talks: (m.speakingHistory || []).map(h => h.date).sort().reverse().slice(0, 10),
      doNotSelect: s.exclusions, inDirectory: m.inDirectory !== false,
      annotations: m.annotations || [], aliases: m.aliases || [],
      familyLabel: m.familyLabel || "", familyId: fam, familySize: familySize[fam],
      history: (m.prayerHistory || []).slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 10),
      addedAt: m.addedAt,
    };
  });
}

// ─── Sync with the sheet ──────────────────────────────────────────────────────
let syncing = null;
export function syncFromSheet() {
  if (syncing && !outOfDate) return syncing;
  outOfDate = false;
  const before = syncing;
  const run = (async () => {
    await before;
    try {
      const { rows, warnings } = await S.readMeetings();
      const statuses = await S.readSpeakerStatuses().catch(err => { warnings.push(`Speaker tabs: ${err.message}`); return null; });
      const st = getState();
      const members = getAll(MEMBERS);
      const match = L.buildMatcher(members);
      const ignored = new Set(st.ignoredNames || []);
      const history = new Map();
      const unmatched = new Map();
      const talks = new Map();

      const resolve = (name, date, role) => {
        if (!name) return null;
        const key = L.normalizeName(name);
        if (ignored.has(key)) return null;
        const hit = match(name);
        if (hit.member) return hit.member.id;
        const u = unmatched.get(key) || { name, key, dates: [], roles: new Set(), candidates: (hit.candidates || []).map(c => c.id) };
        u.dates.push(date); u.roles.add(role);
        unmatched.set(key, u);
        return null;
      };

      // A custom program replaces the sheet's speaker columns for its Sunday.
      const customSpeakers = new Map(getAll("sacramentPrograms").map(p => [p.sundayKey,
        programSpeakers(p).map(sp => ({ ...sp, name: L.cleanSheetPersonName(sp.raw, { isSpeaker: true }) }))]));

      const meetings = rows.map(r => {
        const out = { ...r };
        for (const role of ["opening", "closing"]) {
          const name = L.cleanSheetPersonName(r[role]);
          const id = resolve(name, r.date, role);
          out[`${role}Id`] = id;
          if (id) {
            if (!history.has(id)) history.set(id, []);
            history.get(id).push({ date: r.date, role, tab: r.tab });
          }
        }
        out.speakers = (customSpeakers.get(r.date) || r.speakers).map(s => {
          // "Tyler Petersen-Humility": if the whole thing doesn't match, try
          // the part before a hyphen (a topic typed without spaces).
          let hit = s.name ? match(s.name) : null;
          if (s.name && !hit.member && /[-–—]/.test(s.name)) hit = match(s.name.split(/[-–—]/)[0]);
          const id = hit?.member?.id || null;
          if (id) {
            if (!talks.has(id)) talks.set(id, new Map());
            talks.get(id).set(r.date, { date: r.date, slot: s.slot });
          } else if (/\s/.test(s.name || "") && !(s.slot > 1 && /high council/i.test(r.topic))) {
            resolve(s.name, r.date, "speaker");   // listed under names I couldn't match
          }
          return { ...s, memberId: id };
        });
        return out;
      });

      // Active/Inactive from the speaker tabs. The adult tab wins for someone on both.
      const sheetStatus = new Map();
      for (const x of (statuses || []).slice().sort((a, b) => a.youth - b.youth)) {
        const value = K.readStatus(x.status);
        const id = value && match(L.parseChurchName(x.name).fullName).member?.id;
        if (id && !sheetStatus.has(id)) sheetStatus.set(id, value);
      }
      replaceAll(MEMBERS, members.map(m => ({
        ...m, prayerHistory: history.get(m.id) || [], speakingHistory: [...(talks.get(m.id)?.values() || [])],
        sheetStatus: statuses ? sheetStatus.get(m.id) || null : m.sheetStatus || null,
      })));
      setState({
        meetings,
        unmatched: [...unmatched.values()]
          .map(u => ({ ...u, roles: [...u.roles], lastDate: u.dates.sort().slice(-1)[0] }))
          .sort((a, b) => b.lastDate.localeCompare(a.lastDate)),
        lastSyncAt: new Date().toISOString(), lastSyncError: null, syncWarnings: warnings,
      });
      scheduleWriteBack();
      return { ok: true };
    } catch (err) {
      console.error("[PRAYER SYNC]", err.message);
      setState({ lastSyncError: err.message, lastSyncAt: new Date().toISOString() });
      return { ok: false, error: err.message };
    } finally {
      if (syncing === run) syncing = null;
    }
  })();
  syncing = run;
  return run;
}

// The planner or a custom program just changed what the sheet or the speakers
// say: re-read soon, and before the next suggestions.
let resync = null, outOfDate = false;
export function sheetChanged() {
  if (!S.sheetsConfigured()) return;
  outOfDate = true;
  clearTimeout(resync);
  resync = setTimeout(() => { syncFromSheet().catch(() => {}); }, 4000);
}

async function syncIfStale() {
  if (!S.sheetsConfigured()) return;
  const st = getState();
  if (outOfDate || !st.lastSyncAt || Date.now() - Date.parse(st.lastSyncAt) > SYNC_MAX_AGE_MS) await syncFromSheet();
}

// Write the list back to the sheet a few seconds after the last change.
let writeTimer = null;
export function scheduleWriteBack(delay = 4000) {
  if (!S.sheetsConfigured()) return;
  clearTimeout(writeTimer);
  writeTimer = setTimeout(writeBackNow, delay);
}
async function writeBackNow() {
  const st = getState();
  const members = loadMembers();
  if (!members.length) return;
  const rows = present(members, st)
    .sort((a, b) => (a.inDirectory === b.inDirectory ? 0 : a.inDirectory ? -1 : 1) || a.name.localeCompare(b.name))
    .map(r => ({ ...r, doNotSelect: r.doNotSelect.join(", ") }));
  try {
    await S.writePrayerListTab(st.sheetTab || "Prayer List (App)", rows);
    setState({ lastWriteAt: new Date().toISOString(), lastWriteError: null });
  } catch (err) {
    console.error("[PRAYER WRITE]", err.message);
    setState({ lastWriteError: err.message });
  }
}

// ─── Directory merge ──────────────────────────────────────────────────────────
function newMemberFrom(rec, { fromDirectory }) {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    displayName: rec.displayName, lastName: rec.lastName, givenNames: rec.givenNames,
    firstName: rec.firstName, middleNames: rec.middleNames || [], fullName: rec.fullName,
    nicknames: rec.nicknames || [], annotations: rec.annotations || [],
    gender: rec.gender || "", birthDate: rec.birthDate || null, directoryAge: rec.directoryAge ?? null,
    phone: rec.phone || "", email: rec.email || "",
    identity: L.directoryIdentity(rec),
    inDirectory: true, lastSeenInDirectory: now,
    unable: false, unableNote: "", familyLabel: "", aliases: [], prayerHistory: [],
    addedAt: now, addedFromDirectory: fromDirectory,
  };
}

// Find the existing member a directory record refers to.
function findExisting(rec, members, byIdentity) {
  const hit = byIdentity.get(L.directoryIdentity(rec));
  if (hit) return hit;
  // Same birthday + first name + last name (handles a middle name being
  // added/removed in the church records).
  return members.find(m => m.birthDate && m.birthDate === rec.birthDate
    && L.normalizeName(m.firstName) === L.normalizeName(rec.firstName)
    && L.normalizeName(m.lastName) === L.normalizeName(rec.lastName)) || null;
}

function diffDirectory(records) {
  const members = getAll(MEMBERS);
  const byIdentity = new Map(members.map(m => [m.identity || L.directoryIdentity(m), m]));
  const matchedIds = new Set();
  const added = [], kept = [];
  for (const rec of records) {
    const ex = findExisting(rec, members, byIdentity);
    if (ex) { matchedIds.add(ex.id); kept.push({ rec, existing: ex }); } else added.push(rec);
  }
  const missing = members.filter(m => m.inDirectory !== false && !matchedIds.has(m.id));
  const returning = kept.filter(k => k.existing.inDirectory === false);
  return { members, added, kept, missing, returning };
}

// ─── Routes ───────────────────────────────────────────────────────────────────
export function registerPrayerRoutes(app) {
  const r = express.Router();
  r.use(requireBishopricTab);

  r.get("/", async (req, res) => {
    syncIfStale().catch(() => {});   // don't make the page wait on Google
    res.json(listPayload(req.user));
  });

  r.post("/sync", async (req, res) => {
    if (!S.sheetsConfigured()) return res.status(400).json({ error: "Google Sheets isn't set up (GOOGLE_SERVICE_ACCOUNT_KEY is missing)." });
    const out = await syncFromSheet();
    if (!out.ok) return res.status(502).json({ error: out.error });
    res.json(listPayload(req.user));
  });

  r.get("/suggestions", async (req, res) => {
    await syncIfStale().catch(() => {});
    const today = L.todayISO();
    const sunday = /^\d{4}-\d{2}-\d{2}$/.test(req.query.sunday || "") ? req.query.sunday : L.nextSunday(today);
    const st = getState();
    const members = getAll(MEMBERS);
    const meeting = (st.meetings || []).find(m => m.date === sunday) || null;
    const declines = new Set(getAll(DECLINES).filter(d => d.sunday === sunday && d.kind !== "speak").map(d => d.memberId));
    const out = L.suggestPrayers({
      members, meeting, sunday, today,
      settings: settingsOf(st), bishopricIds: bishopricMemberIds(members), declines,
    });
    out.meetingFound = !!meeting;
    out.meetingTab = meeting?.tab || null;
    out.declined = [...declines].map(id => { const m = getById(MEMBERS, id); return m ? { id, name: m.displayName } : null; }).filter(Boolean);
    res.json(out);
  });

  r.get("/speaker-suggestions", async (req, res) => {
    const sunday = String(req.query.sunday || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(sunday)) return res.status(400).json({ error: "sunday must be YYYY-MM-DD" });
    await syncIfStale().catch(() => {});
    const members = loadMembers();
    const meeting = (getState().meetings || []).find(m => m.date === sunday) || null;
    const custom = getAll("sacramentPrograms").some(p => p.sundayKey === sunday);
    const slots = {};
    for (const n of [1, 2, 3]) {
      const sp = custom ? null : meeting?.speakers.find(x => x.slot === n);
      slots[n] = { raw: sp?.raw || "", open: isSlotOpen(sp?.raw), memberId: sp?.memberId || null };
    }
    const type = weekType({ Topic: meeting?.topic || "" }, custom);
    const declined = getAll(DECLINES).filter(d => d.sunday === sunday && d.kind === "speak").map(d => d.memberId);
    const out = K.suggestSpeakers({
      members, sunday, today: L.todayISO(), slots, highCouncil: type === "highCouncil",
      prayingIds: new Set([meeting?.openingId, meeting?.closingId].filter(Boolean)),
      declines: new Set(declined), ...callingIds(members),
    });
    res.json({ ...out, type, meetingFound: !!meeting, declined: declined.map(id => members.find(m => m.id === id)).filter(Boolean).map(m => ({ id: m.id, name: m.displayName })) });
  });

  // Upload the church "Member List" PDF → preview of what will change.
  r.post("/directory/preview", express.raw({ type: ["application/pdf", "application/octet-stream"], limit: "20mb" }), async (req, res) => {
    try {
      if (!req.body?.length) return res.status(400).json({ error: "No PDF received" });
      const parsed = await L.parseDirectoryPdf(req.body);
      const { added, kept, missing, returning } = diffDirectory(parsed.records);
      res.json({
        unitName: parsed.unitName, reportDate: parsed.reportDate, expectedCount: parsed.expectedCount,
        warnings: parsed.warnings,
        records: parsed.records,
        summary: { total: parsed.records.length, added: added.length, unchanged: kept.length, missing: missing.length, returning: returning.length },
        added: added.map(a => ({ name: a.displayName, age: L.ageOn(a.birthDate, L.todayISO()) ?? a.directoryAge, annotations: a.annotations })),
        missing: missing.map(m => ({ id: m.id, name: m.displayName })),
        returning: returning.map(k => ({ id: k.existing.id, name: k.existing.displayName })),
        annotated: parsed.records.filter(p => p.annotations?.length).map(p => ({ name: p.displayName, raw: p.raw, annotations: p.annotations })),
      });
    } catch (err) {
      console.error("[PRAYER PDF]", err);
      res.status(400).json({ error: `Couldn't read that PDF: ${err.message}` });
    }
  });

  // Save a previewed directory. Existing members keep everything prayer-related
  // (history, Unable, family, aliases); only their contact details refresh.
  r.post("/directory/commit", (req, res) => {
    const { records, refreshContacts = true, reportDate } = req.body || {};
    if (!Array.isArray(records) || !records.length) return res.status(400).json({ error: "No records" });
    const clean = records.map(x => ({ ...L.parseChurchName(x.raw || x.displayName), ...pick(x, ["gender", "birthDate", "directoryAge", "phone", "email"]) }));
    const { members, added, kept, missing } = diffDirectory(clean);
    const firstLoad = members.length === 0;
    const now = new Date().toISOString();
    const byId = new Map(members.map(m => [m.id, m]));

    for (const { rec, existing } of kept) {
      const m = byId.get(existing.id);
      Object.assign(m, { inDirectory: true, lastSeenInDirectory: now, annotations: rec.annotations, identity: L.directoryIdentity(rec) });
      if (refreshContacts) {
        Object.assign(m, {
          displayName: rec.displayName, lastName: rec.lastName, givenNames: rec.givenNames, firstName: rec.firstName,
          middleNames: rec.middleNames, fullName: rec.fullName, nicknames: rec.nicknames,
          gender: rec.gender || m.gender, birthDate: rec.birthDate || m.birthDate, directoryAge: rec.directoryAge ?? m.directoryAge,
          phone: rec.phone, email: rec.email,
        });
      }
    }
    for (const m of missing) Object.assign(byId.get(m.id), { inDirectory: false });
    const created = added.map(rec => newMemberFrom(rec, { fromDirectory: !firstLoad }));
    replaceAll(MEMBERS, [...byId.values(), ...created]);
    setState({
      lastDirectoryUploadAt: now, lastDirectoryUploadBy: req.user.id,
      lastDirectoryCount: clean.length, lastDirectoryReportDate: reportDate || null,
    });
    // Re-match prayer history now that names may have changed.
    if (S.sheetsConfigured()) syncFromSheet().catch(() => {});
    res.json({ added: created.length, updated: kept.length, markedNotInDirectory: missing.length });
  });

  // One-time: bring over the Unable marks from the old hand-kept tab.
  r.post("/import-legacy", async (req, res) => {
    try {
      const rows = await S.readLegacyPrayerList(req.body?.tab || "Prayer List");
      const members = getAll(MEMBERS);
      const byIdentity = new Map(members.map(m => [m.identity || L.directoryIdentity(m), m]));
      let flagged = 0, notFound = [];
      for (const row of rows) {
        if (!row.unable) continue;
        const rec = L.parseChurchName(row.name);
        const m = byIdentity.get(L.directoryIdentity(rec)) || findExisting(rec, members, byIdentity);
        if (m) { if (!m.unable) { m.unable = true; m.unableNote = m.unableNote || "Imported from Prayer List tab"; flagged++; } }
        else notFound.push(row.name);
      }
      replaceAll(MEMBERS, members);
      scheduleWriteBack();
      res.json({ flagged, notFound, rowsRead: rows.length });
    } catch (err) { res.status(502).json({ error: err.message }); }
  });

  r.patch("/members/:id", (req, res) => {
    const m = getById(MEMBERS, req.params.id);
    if (!m) return res.status(404).json({ error: "Not found" });
    const patch = {};
    if ("unable" in req.body) { patch.unable = !!req.body.unable; patch.unableAt = new Date().toISOString(); patch.unableBy = req.user.id; }
    if ("unableNote" in req.body) patch.unableNote = String(req.body.unableNote || "").slice(0, 300);
    if ("deferredUntil" in req.body) {
      const d = req.body.deferredUntil;
      if (d !== null && !/^\d{4}-\d{2}-\d{2}$/.test(String(d))) return res.status(400).json({ error: "deferredUntil must be YYYY-MM-DD or null" });
      patch.deferredUntil = d || null;
      patch.deferredAt = d ? new Date().toISOString() : null;
      patch.deferredBy = d ? req.user.id : null;
      if (!d) patch.deferNote = "";
    }
    if ("deferNote" in req.body) patch.deferNote = String(req.body.deferNote || "").slice(0, 200);
    if ("activity" in req.body) {
      if (![null, "active", "inactive"].includes(req.body.activity)) return res.status(400).json({ error: "activity must be active, inactive or null" });
      patch.activity = req.body.activity;
    }
    if ("unableSpeak" in req.body) patch.unableSpeak = !!req.body.unableSpeak;
    if ("stakeCalling" in req.body) patch.stakeCalling = !!req.body.stakeCalling;
    if ("familyLabel" in req.body) patch.familyLabel = String(req.body.familyLabel || "").trim().slice(0, 60);
    if ("aliases" in req.body && Array.isArray(req.body.aliases)) patch.aliases = req.body.aliases.map(String).map(s => s.trim()).filter(Boolean).slice(0, 10);
    update(MEMBERS, m.id, patch);
    if ("aliases" in patch && S.sheetsConfigured()) syncFromSheet().catch(() => {});
    else scheduleWriteBack();
    res.json({ ok: true });
  });

  r.post("/members/:id/decline", (req, res) => {
    const { sunday } = req.body || {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(sunday || "")) return res.status(400).json({ error: "sunday required" });
    const kind = req.body.kind === "speak" ? "speak" : "pray";
    if (!getAll(DECLINES).some(d => d.memberId === req.params.id && d.sunday === sunday && (d.kind || "pray") === kind)) {
      insert(DECLINES, { id: randomUUID(), memberId: req.params.id, sunday, kind, by: req.user.id, at: new Date().toISOString() });
    }
    // Keep only recent declines.
    const cutoff = L.addDays(L.todayISO(), -60);
    getAll(DECLINES).filter(d => d.sunday < cutoff).forEach(d => remove(DECLINES, d.id));
    res.json({ ok: true });
  });

  r.delete("/members/:id/decline", (req, res) => {
    const { sunday } = req.query;
    const kind = req.query.kind === "speak" ? "speak" : "pray";
    getAll(DECLINES).filter(d => d.memberId === req.params.id && d.sunday === sunday && (d.kind || "pray") === kind).forEach(d => remove(DECLINES, d.id));
    res.json({ ok: true });
  });

  // They said yes: put their name in that Sunday's prayer cell in the sheet.
  // Send memberId for someone on the list, or name for anyone else (a
  // visitor, a child under the minimum age). An empty name clears the cell.
  r.post("/accept", async (req, res) => {
    const { sunday, slot, memberId, force } = req.body || {};
    if (!["opening", "closing"].includes(slot)) return res.status(400).json({ error: "slot must be opening or closing" });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(sunday || "")) return res.status(400).json({ error: "sunday must be YYYY-MM-DD" });
    const typed = typeof req.body?.name === "string" ? req.body.name.replace(/\s+/g, " ").trim().slice(0, 120) : null;
    let m = null;
    if (!memberId && typed === null) return res.status(400).json({ error: "memberId or name required" });
    if (memberId) {
      m = getById(MEMBERS, memberId);
      if (!m) return res.status(404).json({ error: "Member not found" });
    }
    const writeName = m ? m.fullName : typed;
    if (!S.sheetsConfigured()) return res.status(400).json({ error: "Google Sheets isn't set up, so add the name to the sheet yourself." });
    let meeting = (getState().meetings || []).find(x => x.date === sunday);
    if (!meeting) { await syncFromSheet(); meeting = (getState().meetings || []).find(x => x.date === sunday); }
    if (!meeting) return res.status(404).json({ error: `There's no row for ${L.formatDisplayDate(sunday)} in the Sacrament Meeting tab yet.` });
    const cell = slot === "opening" ? meeting.openingCell : meeting.closingCell;
    const current = slot === "opening" ? meeting.opening : meeting.closing;
    if (!cell) return res.status(400).json({ error: "Couldn't find that prayer column in the sheet." });
    if (current && !force && current !== writeName) return res.status(409).json({ error: `${slot === "opening" ? "Opening Prayer" : "Benediction"} already says "${current}".`, current });
    try {
      await S.writePrayerCell(cell, writeName);
      // A typed name that isn't anyone on the list (a visitor) shouldn't show
      // up later under "names I couldn't match".
      if (!m && writeName && !L.buildMatcher(getAll(MEMBERS))(writeName).member) {
        const st = getState();
        setState({ ignoredNames: [...new Set([...(st.ignoredNames || []), L.normalizeName(writeName)])] });
      }
      await syncFromSheet();
      res.json({ ok: true, wrote: writeName, cell });
    } catch (err) { res.status(502).json({ error: err.message }); }
  });

  // Teach the app that a name typed in the sheet is a given member.
  r.post("/unmatched/link", async (req, res) => {
    const { name, memberId } = req.body || {};
    const m = getById(MEMBERS, memberId);
    if (!m || !name) return res.status(400).json({ error: "name and memberId required" });
    update(MEMBERS, m.id, { aliases: [...new Set([...(m.aliases || []), name])] });
    const out = await syncFromSheet();
    res.json(out.ok ? listPayload(req.user) : { error: out.error });
  });

  r.post("/unmatched/ignore", (req, res) => {
    const { name } = req.body || {};
    if (!name) return res.status(400).json({ error: "name required" });
    const st = getState();
    const key = L.normalizeName(name);
    setState({
      ignoredNames: [...new Set([...(st.ignoredNames || []), key])],
      unmatched: (st.unmatched || []).filter(u => u.key !== key),
    });
    res.json({ ok: true });
  });

  r.put("/settings", (req, res) => {
    const st = getState();
    const isOwnerOrAdmin = req.user.role === "admin" || req.user.id === ownerUserId(st);
    if (!isOwnerOrAdmin) return res.status(403).json({ error: "Only the prayer-list owner or an admin can change settings" });
    const b = req.body || {};
    const settings = { ...settingsOf(st) };
    if (Number.isFinite(+b.minAge)) settings.minAge = Math.max(8, Math.min(30, +b.minAge));
    if (Number.isFinite(+b.adultAge)) settings.adultAge = Math.max(12, Math.min(30, +b.adultAge));
    if ("kidsClosingOnly" in b) settings.kidsClosingOnly = !!b.kidsClosingOnly;
    if (Number.isFinite(+b.reminderDays)) settings.reminderDays = Math.max(1, Math.min(90, +b.reminderDays));
    const patch = { settings };
    if (typeof b.sheetTab === "string" && b.sheetTab.trim()) patch.sheetTab = b.sheetTab.trim().slice(0, 80);
    if ("ownerUserId" in b && getAll("users").some(u => u.id === b.ownerUserId)) patch.ownerUserId = b.ownerUserId;
    setState(patch);
    scheduleWriteBack(500);
    res.json(listPayload(req.user));
  });

  app.use("/api/prayer-list", r);

  // Reminder check is open to any logged-in user but only says "show" to the owner.
  app.get("/api/prayer-reminder", (req, res) => {
    const u = userFrom(req);
    if (!u) return res.json({ show: false });
    const st = getState();
    const days = settingsOf(st).reminderDays;
    const last = st.lastDirectoryUploadAt;
    const daysSince = last ? Math.floor((Date.now() - Date.parse(last)) / 86400000) : null;
    const due = daysSince === null || daysSince >= days;
    res.json({ show: u.id === ownerUserId(st) && due, daysSince, lastUploadAt: last, everyDays: days });
  });

  // Hourly sync so "Last Prayed" stays current without opening the page.
  scheduleJob("7 * * * *", () => { if (S.sheetsConfigured()) syncFromSheet().catch(() => {}); }, { timezone: "America/Denver" });
}

function pick(o, keys) { const out = {}; for (const k of keys) if (k in o) out[k] = o[k]; return out; }

function listPayload(user) {
  const st = getState();
  const members = loadMembers();
  const owner = ownerUserId(st);
  const recentCutoff = L.addDays(L.todayISO(), -400);
  return {
    members: present(members, st),
    settings: settingsOf(st),
    sheet: {
      configured: S.sheetsConfigured(), serviceAccountEmail: S.serviceAccountEmail(), url: S.SHEET_URL,
      tab: st.sheetTab, lastSyncAt: st.lastSyncAt, lastSyncError: st.lastSyncError, warnings: st.syncWarnings || [],
      lastWriteAt: st.lastWriteAt, lastWriteError: st.lastWriteError,
    },
    directory: {
      lastUploadAt: st.lastDirectoryUploadAt, lastCount: st.lastDirectoryCount, reportDate: st.lastDirectoryReportDate || null,
    },
    unmatched: (st.unmatched || []).filter(u => u.lastDate >= recentCutoff).slice(0, 60),
    unmatchedOlder: (st.unmatched || []).filter(u => u.lastDate < recentCutoff).length,
    ownerUserId: owner,
    isOwner: user?.id === owner,
    canEditSettings: user?.role === "admin" || user?.id === owner,
    users: getAll("users").filter(u => u.role === "admin" || BISHOPRIC_TAB_ORGS.has(u.orgKey))
      .map(u => ({ id: u.id, name: [u.firstName, u.lastName].filter(Boolean).join(" ") || u.email })),
  };
}
