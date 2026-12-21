// ─── Member Callings API (Bishopric → Member Callings) ────────────────────────
// Two lists, each loaded from a church report PDF:
//   • Members with Callings: calling, sustained date, Set Apart tick
//   • Members without Callings: Open to Being Called, Preferred Callings
// Set Apart can also be ticked automatically from the Bishopric GroupMe
// (see handleSetApartMessage, called from the GroupMe webhook in server.js).
import express from "express";
import { randomUUID } from "crypto";
import { getAll, getById, insert, update, replaceAll } from "./src/lib/storage.js";
import * as C from "./src/lib/callings.js";
import { todayISO } from "./src/lib/prayerList.js";
import { parseSetApartMessage } from "./src/lib/claude.js";
import { canSeeBishopric } from "./security/permissions.js";

const WITH = "callingsWith";
const WITHOUT = "callingsWithout";
const LOG = "callingsLog";
const STATE = "callingsState";   // single record, id "main"
const BISHOPRIC_TAB_ORGS = new Set(["bishopric", "exec_secretary", "ward_clerk"]);

function getState() {
  return getAll(STATE).find(r => r.id === "main") || insert(STATE, { id: "main", with: {}, without: {} });
}
function setState(patch) { getState(); return update(STATE, "main", patch); }

// The signed-in user comes from the server session (never a client header).
function userFrom(req) {
  return req.user || null;
}
// Reads for anyone with Bishopric access; changes are limited by security/gates.js.
const canSee = (u) => canSeeBishopric(u);
function requireBishopricTab(req, res, next) {
  const u = userFrom(req);
  if (!canSee(u)) return res.status(403).json({ error: "Bishopric access required" });
  req.user = u;
  next();
}
const userName = (u) => [u?.firstName, u?.lastName].filter(Boolean).join(" ") || u?.email || "Someone";

export function overdueCount(today = todayISO()) {
  return getAll(WITH).filter(c => C.isOverdue(c, today)).length;
}

function snapshot() {
  const today = todayISO();
  const st = getState();
  const lookup = C.contactLookup(getAll("prayerMembers"));
  const fill = (r) => {
    if (r.phone && r.email) return r;
    const d = lookup(r);
    return d ? { ...r, phone: r.phone || d.phone || "", email: r.email || d.email || "" } : r;
  };
  const withList = getAll(WITH).map(c => C.presentWith(fill(c), today));
  return {
    today,
    graceDays: C.SET_APART_GRACE_DAYS,
    with: withList,
    without: getAll(WITHOUT).map(m => C.presentWithout(fill(m), today)),
    meta: { with: st.with || {}, without: st.without || {} },
    overdueCount: withList.filter(c => c.overdue).length,
    log: getAll(LOG).slice(-15).reverse(),
  };
}

export function registerCallingsRoutes(app) {
  const r = express.Router();

  // Red-dot count for the nav. Anyone without Bishopric access just gets 0.
  r.get("/alerts", (req, res) => {
    res.json({ overdue: canSee(userFrom(req)) ? overdueCount() : 0 });
  });

  r.use(requireBishopricTab);

  r.get("/", (req, res) => res.json(snapshot()));

  // Read a report PDF and show what would change, without saving.
  r.post("/:kind/preview", express.raw({ type: ["application/pdf", "application/octet-stream"], limit: "20mb" }), async (req, res) => {
    const kind = req.params.kind;
    if (kind !== "with" && kind !== "without") return res.status(404).json({ error: "Unknown list" });
    try {
      if (!req.body?.length) return res.status(400).json({ error: "No PDF received" });
      const parsed = await C.parseCallingsPdf(req.body, kind);
      const opts = { newId: () => "preview", now: new Date().toISOString() };
      const merged = kind === "with"
        ? C.mergeWithCallings(getAll(WITH), parsed.records, opts)
        : C.mergeWithoutCallings(getAll(WITHOUT), parsed.records, opts);
      res.json({
        kind, unitName: parsed.unitName, reportDate: parsed.reportDate, title: parsed.title,
        expectedCount: parsed.expectedCount, warnings: parsed.warnings,
        records: parsed.records,
        summary: merged.summary,
        sample: parsed.records.slice(0, 8).map(p => kind === "with"
          ? { name: p.displayName, calling: p.calling, organization: p.organization, sustained: p.sustained, setApart: p.setApart }
          : { name: p.displayName, age: p.directoryAge, phone: p.phone }),
      });
    } catch (err) {
      console.error("[CALLINGS PDF]", err);
      res.status(400).json({ error: `Couldn't read that PDF: ${err.message}` });
    }
  });

  r.post("/:kind/commit", (req, res) => {
    const kind = req.params.kind;
    if (kind !== "with" && kind !== "without") return res.status(404).json({ error: "Unknown list" });
    const { records, reportDate } = req.body || {};
    if (!Array.isArray(records) || !records.length) return res.status(400).json({ error: "No records" });
    const now = new Date().toISOString();
    const opts = { newId: () => randomUUID(), now };
    const merged = kind === "with"
      ? C.mergeWithCallings(getAll(WITH), records, opts)
      : C.mergeWithoutCallings(getAll(WITHOUT), records, opts);
    replaceAll(kind === "with" ? WITH : WITHOUT, merged.list);
    const st = getState();
    setState({ [kind]: { ...(st[kind] || {}), lastUploadAt: now, lastUploadBy: userName(req.user), reportDate: reportDate || null, count: merged.list.length } });
    res.json({ ...snapshot(), committed: merged.summary });
  });

  // Tick / untick Set Apart.
  r.put("/with/:id", (req, res) => {
    const c = getById(WITH, req.params.id);
    if (!c) return res.status(404).json({ error: "Not found" });
    const setApart = !!req.body?.setApart;
    update(WITH, c.id, {
      setApart,
      setApartAt: setApart ? new Date().toISOString() : null,
      setApartBy: setApart ? userName(req.user) : null,
      setApartSource: setApart ? "manual" : null,
    });
    res.json(snapshot());
  });

  // Open to Being Called / Preferred Callings.
  r.put("/without/:id", (req, res) => {
    const m = getById(WITHOUT, req.params.id);
    if (!m) return res.status(404).json({ error: "Not found" });
    const patch = {};
    if ("openToCall" in (req.body || {})) patch.openToCall = !!req.body.openToCall;
    if ("preferredCallings" in (req.body || {})) {
      patch.preferredCallings = String(req.body.preferredCallings || "")
        .split(",").map(s => s.trim()).filter(Boolean).join(", ");
    }
    update(WITHOUT, m.id, { ...patch, updatedAt: new Date().toISOString(), updatedBy: userName(req.user) });
    res.json(snapshot());
  });

  app.use("/api/member-callings", r);
}

// ─── GroupMe: "X was set apart" ───────────────────────────────────────────────
// Called for every Bishopric GroupMe message. Returns null when the message
// isn't a set-apart report (so normal agenda routing carries on), or
// { reply } once it has been handled.
export async function handleSetApartMessage({ text, fromName }) {
  if (!C.mentionsSetApart(text)) return null;
  const callings = getAll(WITH);
  if (!callings.length) return null;

  let completed, people = [];
  try {
    const ai = await parseSetApartMessage({ body: text, fromName, candidates: callings.filter(c => !c.setApart) });
    completed = ai.completed;
    people = ai.people;
  } catch (err) {
    console.error("[CALLINGS GROUPME] AI parse failed, using simple rules:", err.message);
    completed = C.looksLikeCompletedSetApart(text);
  }
  if (!completed) return null;

  const { matched, unmatched, ambiguous } = C.matchSetApartNames({ text, names: people, callings });
  const now = new Date().toISOString();
  for (const c of matched) {
    if (!c.setApart) update(WITH, c.id, { setApart: true, setApartAt: now, setApartBy: fromName, setApartSource: "groupme" });
  }
  const done = matched.map(c => `${c.firstName} ${c.lastName}${c.calling ? ` (${c.calling})` : ""}`);
  insert(LOG, {
    id: randomUUID(), at: now, fromName, text,
    matched: done,
    unmatched: [...unmatched, ...ambiguous.map(a => a.name)],
  });

  // Nothing matched and nobody named: let the message route as usual.
  if (!matched.length && !unmatched.length && !ambiguous.length) return null;

  const lines = [];
  if (done.length) lines.push(`✅ Marked as set apart: ${done.join(", ")}`);
  for (const a of ambiguous) {
    const opts = [...new Set(a.candidates.map(c => `${c.firstName} ${c.lastName}`))].slice(0, 4).join(", ");
    lines.push(`❓ More than one "${a.name}" in Member Callings (${opts}). Please tick the right one in the app.`);
  }
  if (unmatched.length) lines.push(`⚠️ Couldn't find ${unmatched.join(", ")} in Member Callings. Tick them in the app.`);
  const left = overdueCount();
  if (done.length && left) lines.push(`${left} still waiting more than ${C.SET_APART_GRACE_DAYS} days to be set apart.`);
  return { reply: lines.join("\n") };
}
