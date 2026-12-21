// ─── Youth Interviews API (Bishopric → Youth Interviews) ─────────────────────
// Youth come from the weekly directory upload (the same member list the
// Prayer List uses). This adds what the directory doesn't have — activity,
// baptism, office, temple recommend, parents, interview history — and runs
// the scheduling loop:
//   suggest a slot → hold it on the interviewer's calendar → invite the youth
//   and parents (email, plus ready-to-send texts from the secretary's phone)
//   → they accept / pick another time / decline through a link → confirmed
//   invites (.ics) go to the interviewer, youth and parents → the next
//   interview is suggested 6 months out.
import express from "express";
import cron from "node-cron";
import { randomUUID, randomBytes } from "crypto";
import { getAll, getById, insert, update, upsert } from "./src/lib/storage.js";
import * as L from "./src/lib/prayerList.js";
import * as Y from "./src/lib/youthInterviews.js";
import * as Cal from "./src/lib/calendarStore.js";
import { sendMail, mailConfigured, senderAddress } from "./src/lib/outboundMail.js";
import { positionOf, titleFor } from "./security/permissions.js";

const scheduleJob = (...a) => (process.env.NODE_ENV === "test" ? null : cron.schedule(...a));
const MEMBERS = "prayerMembers";
const RECORDS = "youthRecords";
const APPTS = "youthAppointments";
const STATE = "youthInterviewState";
const LIVE = new Set(["proposed", "confirmed", "needs_attention"]);
const CAL_FOR = { bishop: "bishop_appointments", counselor: "counselor" };
const PARENT_KEYS = ["dad", "mom"];
const DAY = 86400000;

// ─── Settings / people ───────────────────────────────────────────────────────
function getState() {
  return getById(STATE, "main") || insert(STATE, { id: "main", settings: {} });
}
function settings() {
  const s = getState().settings || {};
  return {
    ...Y.DEFAULT_SETTINGS, ...s,
    officeHours: { ...Y.DEFAULT_SETTINGS.officeHours, ...(s.officeHours || {}) },
    counselorByClass: { ...Y.DEFAULT_SETTINGS.counselorByClass, ...(s.counselorByClass || {}) },
  };
}
const fullName = (u) => [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || u.email || "";
function people() {
  return getAll("users").map(u => ({ id: u.id, email: u.email, name: fullName(u), title: titleFor(u), position: positionOf(u), orgKey: u.orgKey }));
}
const interviewers = () => people().filter(u => ["bishop", "first_counselor", "second_counselor", "counselor"].includes(u.position));
const roleOf = (u) => (u?.position === "bishop" ? "bishop" : "counselor");

// ─── Records ──────────────────────────────────────────────────────────────────
function blankRecord(id) {
  return {
    id, status: "active", baptized: null, recordedOffice: "", leftProgram: false,
    temple: { has: false, issued: null, expires: null },
    lastAnnual: null, lastSemi: null,
    youthPhone: null, youthEmail: null, dad: null, mom: null,
    notes: "", updates: [],
  };
}
const recordOf = (id) => ({ ...blankRecord(id), ...(getById(RECORDS, id) || {}) });
const saveRecord = (rec) => upsert(RECORDS, rec.id, rec);

function resolveParent(override, guess, byId) {
  if (override?.none) return { memberId: null, name: "", phone: "", email: "", guessed: false, none: true };
  const base = override?.memberId ? byId.get(override.memberId) : (override ? null : guess);
  return {
    memberId: base?.id || null,
    name: override?.name ?? (base ? [base.firstName, base.lastName].filter(Boolean).join(" ") : ""),
    firstName: (override?.name ?? base?.firstName ?? "").split(" ")[0],
    phone: override?.phone ?? base?.phone ?? "",
    email: override?.email ?? base?.email ?? "",
    guessed: !override && !!guess,
    none: false,
  };
}

function buildRows({ includeLeft = true } = {}) {
  const today = L.todayISO();
  const members = getAll(MEMBERS);
  const byId = new Map(members.map(m => [m.id, m]));
  const recs = new Map(getAll(RECORDS).map(r => [r.id, r]));
  const appts = getAll(APPTS);
  const familyOf = L.buildFamilies(members);
  const rows = [];
  for (const m of members) {
    const info = Y.youthInfo(m, today);
    if (!info.isYouth) continue;
    if (m.inDirectory === false && !recs.has(m.id)) continue;
    const rec = recordOf(m.id);
    if (!includeLeft && rec.leftProgram) continue;
    const baptized = rec.baptized ?? !(m.annotations || []).includes("Not Baptized");
    const full = { ...rec, baptized };
    const guess = Y.guessParents(m, members, familyOf, today);
    const dad = resolveParent(rec.dad, guess.dad, byId);
    const mom = resolveParent(rec.mom, guess.mom, byId);
    const mine = appts.filter(a => a.memberId === m.id);
    const next = Y.nextInterview(full, mine, today);
    const adv = Y.advancement({ gender: m.gender, level: info.level, baptized, recordedOffice: rec.recordedOffice });
    const temple = Y.recommendStatus(rec.temple, today);
    const col = (type) => {
      const done = [rec[type === "annual" ? "lastAnnual" : "lastSemi"], ...mine.filter(a => a.type === type && a.status === "completed").map(a => a.start.slice(0, 10))]
        .filter(Boolean).sort().slice(-1)[0] || null;
      const sched = mine.filter(a => a.type === type && LIVE.has(a.status)).sort((a, b) => a.start.localeCompare(b.start))[0] || null;
      let due = null;
      if (!sched) {
        if (next.type === type && !next.scheduled) due = next.due;
        else if (next.after?.type === type) due = next.after.due;
      }
      return {
        last: done,
        scheduled: sched && { id: sched.id, start: sched.start, status: sched.status, interviewer: sched.interviewerName },
        due, overdue: !!due && due < today,
      };
    };
    const pending = (rec.updates || []).filter(u => !u.entered);
    rows.push({
      id: m.id, name: m.displayName, firstName: (m.nicknames?.[0]) || m.firstName, lastName: m.lastName, fullName: m.fullName,
      age: info.age, turning: info.turning, gender: m.gender, birthDate: m.birthDate,
      status: rec.status, baptized, statusLabel: Y.statusLabel(rec.status, baptized),
      bishopOnly: Y.needsBishop(full),
      annual: col("annual"), semi: col("semi"),
      next: { type: next.type, due: next.due, scheduled: !!next.scheduled, never: !!next.never, overdue: !next.scheduled && next.due < today },
      temple: { ...rec.temple, ...temple },
      classKey: adv.classKey, advancement: adv, recordedOffice: rec.recordedOffice,
      youthPhone: rec.youthPhone ?? m.phone ?? "", youthEmail: rec.youthEmail ?? m.email ?? "",
      dad, mom,
      updatedFields: pending.map(u => u.field),
      updates: rec.updates || [],
      notes: rec.notes || "", leftProgram: !!rec.leftProgram, inDirectory: m.inDirectory !== false,
      directory: { phone: m.phone || "", email: m.email || "" },
    });
  }
  rows.sort((a, b) => a.name.localeCompare(b.name));
  return rows;
}
const rowFor = (id) => buildRows().find(r => r.id === id) || null;

// ─── Calendar availability ────────────────────────────────────────────────────
async function eventsFor(calendarKey, fromMs, toMs) {
  const [own, ward] = await Promise.all([
    Cal.listEvents(calendarKey, fromMs, toMs),
    calendarKey === "ward" ? [] : Cal.listEvents("ward", fromMs, toMs).catch(() => []),
  ]);
  // The ward calendar only matters for knowing when church ends.
  return [...own, ...ward.filter(e => /\b(church|sacrament meeting)\b/i.test(e.title || ""))];
}

async function slotsFor({ user, role, fromISO, days, exclude = null }) {
  const s = settings();
  const key = CAL_FOR[role];
  const fromMs = Date.parse(fromISO + "T00:00:00Z") - DAY;
  const events = Y.busyFor(await eventsFor(key, fromMs, fromMs + (days + 2) * DAY), user.id)
    .filter(e => !exclude || e.youthApptId !== exclude);
  return Y.findSlots({ role, events, fromISO, days, settings: s, nowMs: Date.now() + s.minNoticeDays * DAY, limit: 8 });
}

async function suggest(row, { type, interviewerId } = {}) {
  const s = settings();
  const t = type || row.next.type;
  const all = interviewers();
  const pick = Y.pickInterviewer({ type: t, rec: { status: row.status, baptized: row.baptized }, classKey: row.classKey, users: all, settings: s });
  let cands = interviewerId ? all.filter(u => u.id === interviewerId) : (pick.user ? [pick.user] : pick.choices);
  if (!cands.length) {
    return { error: pick.role === "bishop"
      ? "No bishop is set up in the app. In Users, give the bishop the calling \"Bishop\"."
      : "No counselors are set up in the app. In Users, give them the calling \"First Counselor\" / \"Second Counselor\"." };
  }
  const today = L.todayISO();
  const dueISO = (t === row.next.type ? row.next.due : (row[t]?.due || today));
  const earliest = L.addDays(today, s.minNoticeDays);
  const fromISO = [earliest, L.addDays(dueISO, -14)].sort().slice(-1)[0];
  const days = s.searchWeeks * 7;
  const options = [];
  for (const u of cands) {
    const role = roleOf(u);
    if (!Cal.calendarAvailable(CAL_FOR[role])) { options.push({ interviewer: u, role, slots: [], error: "That calendar isn't connected." }); continue; }
    try { options.push({ interviewer: u, role, slots: await slotsFor({ user: u, role, fromISO, days }) }); }
    catch (err) { options.push({ interviewer: u, role, slots: [], error: `Couldn't read the calendar: ${err.message}` }); }
  }
  options.sort((a, b) => (a.slots[0]?.startMs ?? Infinity) - (b.slots[0]?.startMs ?? Infinity));
  return {
    type: t, due: dueISO, rule: pick.role === "bishop" ? (t === "annual" ? "Annual interviews are with the bishop." : "Less active, inactive or unbaptized youth meet with the bishop.") : "Semi-annual interviews are with a counselor.",
    options: options.map(o => ({ interviewer: { id: o.interviewer.id, name: o.interviewer.name, title: o.interviewer.title }, role: o.role, calendarKey: CAL_FOR[o.role], slots: o.slots, error: o.error })),
    choices: all.map(u => ({ id: u.id, title: u.title, position: u.position })),
  };
}

// ─── Appointments ─────────────────────────────────────────────────────────────
const newToken = () => randomBytes(24).toString("base64url");
function publicBase(req) {
  return (process.env.PUBLIC_APP_URL || `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "");
}
const typeName = (t) => (t === "annual" ? "Annual" : "Semi-annual");

function eventFor(appt, row, confirmed) {
  const parents = PARENT_KEYS.map(k => appt.recipients[k]).filter(p => p?.name).map(p => `${p.name}${p.phone ? ` ${p.phone}` : ""}`);
  return {
    title: `${confirmed ? "" : "Tentative: "}${typeName(appt.type)} youth interview – ${row.fullName}${appt.role === "counselor" ? ` (${appt.interviewerTitle})` : ""}`,
    startMs: Date.parse(appt.start), endMs: Date.parse(appt.end),
    location: settings().location,
    description: [
      `${typeName(appt.type)} youth interview with ${appt.interviewerTitle}.`,
      confirmed ? "Confirmed by the family." : "Waiting for the family to confirm.",
      parents.length ? `Parents: ${parents.join("; ")}` : null,
      "Scheduled from Placid Rose Leadership → Bishopric → Youth Interviews.",
    ].filter(Boolean).join("\n"),
    interviewerUserId: appt.interviewerUserId, youthApptId: appt.id,
  };
}

function recipientsFor(row, notify = {}) {
  const r = {
    youth: { name: row.fullName, firstName: row.firstName, phone: row.youthPhone, email: row.youthEmail, notify: notify.youth !== false },
  };
  for (const k of PARENT_KEYS) {
    const p = row[k];
    if (p && !p.none && (p.name || p.phone || p.email)) r[k] = { name: p.name, firstName: p.firstName, phone: p.phone, email: p.email, notify: notify[k] !== false };
  }
  for (const k of Object.keys(r)) r[k].token = newToken();
  return r;
}

function textFor(kind, key, appt, row) {
  const rc = appt.recipients[key];
  const ctx = {
    audience: key === "youth" ? "youth" : "parent", youthFirst: row.firstName, parentFirst: rc.firstName,
    interviewerTitle: appt.interviewerTitle, type: appt.type, whenLabel: Y.formatWhen(Date.parse(appt.start)),
    location: settings().location, link: `${appt.base}/i/${rc.token}`, senderTitle: appt.senderTitle,
  };
  if (kind === "invite") return Y.inviteText(ctx);
  if (kind === "confirm") return Y.confirmText(ctx);
  return Y.cancelText(ctx);
}

// Emails go out now; texts are queued for the secretary to send from their
// phone with one tap each.
async function notifyFamily(kind, appt, row) {
  const sent = [];
  const queue = [];
  for (const [key, rc] of Object.entries(appt.recipients)) {
    if (!rc.notify) continue;
    const text = textFor(kind, key, appt, row);
    let emailed = false;
    if (rc.email && Y.validEmail(rc.email)) {
      const subject = kind === "invite" ? `Youth interview for ${row.firstName}: ${Y.formatWhen(Date.parse(appt.start))}`
        : kind === "confirm" ? `Confirmed: ${row.firstName}'s youth interview ${Y.formatWhen(Date.parse(appt.start))}`
        : `Cancelled: ${row.firstName}'s youth interview`;
      const body = kind === "invite"
        ? `${text}\n\nIf the link doesn't open, copy it into your browser.`
        : kind === "confirm"
          ? `${text}\n\nA calendar invite is attached. Need to change it? ${appt.base}/i/${rc.token}`
          : text;
      const ics = kind === "invite" ? null : icsFor(appt, row, { name: rc.name, email: rc.email }, kind === "cancel" ? "CANCEL" : "REQUEST");
      const r = await sendMail({ to: rc.email, subject, text: body, ics, icsMethod: kind === "cancel" ? "CANCEL" : "REQUEST" });
      emailed = !!r?.ok;
      sent.push({ key, to: rc.email, ok: emailed, error: r?.error });
    }
    if (rc.phone && Y.validPhone(rc.phone)) {
      queue.push({ id: randomUUID(), kind, key, name: rc.name, phone: rc.phone, body: text, emailed, sentAt: null, createdAt: new Date().toISOString() });
    }
  }
  return { sent, queue };
}

function icsFor(appt, row, attendee, method = "REQUEST") {
  return Y.buildIcs({
    uid: `youth-${appt.id}@placidrose`, sequence: appt.sequence || 0, method,
    startMs: Date.parse(appt.start), endMs: Date.parse(appt.end),
    summary: `${typeName(appt.type)} youth interview – ${row.firstName} with ${appt.interviewerTitle}`,
    description: `${typeName(appt.type)} youth interview (15 minutes).`,
    location: settings().location,
    organizer: senderAddress() ? { name: "Placid Rose Ward", email: senderAddress() } : null,
    attendee,
  });
}

async function notifyInterviewer(kind, appt, row) {
  const u = people().find(p => p.id === appt.interviewerUserId);
  if (!u?.email) return { ok: false, error: "The interviewer has no email in the app" };
  const when = Y.formatWhen(Date.parse(appt.start));
  const parents = PARENT_KEYS.map(k => appt.recipients[k]).filter(p => p?.name).map(p => `${p.name}${p.phone ? ` (${p.phone})` : ""}`).join("; ");
  const text = kind === "cancel"
    ? `${row.fullName}'s ${typeName(appt.type).toLowerCase()} youth interview on ${when} was cancelled.`
    : [`${typeName(appt.type)} youth interview with ${row.fullName} (age ${row.age}) on ${when}, 15 minutes, in ${settings().location}.`,
       `Status: ${row.statusLabel}. Temple recommend: ${row.temple.label}${row.advancement.due ? `. Ready to advance to ${row.advancement.due}` : ""}.`,
       parents ? `Parents: ${parents}.` : "", "", "— Placid Rose Leadership, Youth Interviews"].join("\n");
  const r = await sendMail({
    to: u.email, subject: `${kind === "cancel" ? "Cancelled" : "Youth interview"}: ${row.fullName} – ${when}`, text,
    ics: Y.buildIcs({
      uid: `youth-${appt.id}-interviewer@placidrose`, sequence: appt.sequence || 0, method: kind === "cancel" ? "CANCEL" : "REQUEST",
      startMs: Date.parse(appt.start), endMs: Date.parse(appt.end),
      summary: `${typeName(appt.type)} youth interview – ${row.fullName}`, description: text, location: settings().location,
      organizer: senderAddress() ? { name: "Placid Rose Ward", email: senderAddress() } : null,
      attendee: { name: u.name, email: u.email },
    }),
    icsMethod: kind === "cancel" ? "CANCEL" : "REQUEST",
  });
  return r;
}

function logTo(appt, what, by, extra = {}) {
  return [...(appt.history || []), { at: new Date().toISOString(), what, by, ...extra }].slice(-50);
}

async function confirmAppt(appt, by) {
  const row = rowFor(appt.memberId);
  const sequence = (appt.sequence || 0) + 1;
  let a = update(APPTS, appt.id, { status: "confirmed", confirmedAt: new Date().toISOString(), sequence, history: logTo(appt, "confirmed", by) });
  try { await Cal.updateEvent(a.calendarKey, a.eventId, eventFor(a, row, true)); } catch (err) { console.error("[YOUTH CAL]", err.message); }
  const fam = await notifyFamily("confirm", a, row);
  const iv = await notifyInterviewer("confirm", a, row);
  a = update(APPTS, a.id, { outbox: [...(a.outbox || []), ...fam.queue], emails: [...(a.emails || []), ...fam.sent, { key: "interviewer", ok: !!iv?.ok, error: iv?.error }] });
  return a;
}

async function cancelAppt(appt, by, { notify = true, status = "cancelled", note = "" } = {}) {
  const row = rowFor(appt.memberId);
  try { await Cal.deleteEvent(appt.calendarKey, appt.eventId); } catch (err) { console.error("[YOUTH CAL]", err.message); }
  let a = update(APPTS, appt.id, { status, eventId: null, history: logTo(appt, status, by, note ? { note } : {}) });
  if (notify && appt.status === "confirmed" && row) {
    a = update(APPTS, a.id, { sequence: (a.sequence || 0) + 1 });
    const fam = await notifyFamily("cancel", a, row);
    await notifyInterviewer("cancel", a, row);
    a = update(APPTS, a.id, { outbox: [...(a.outbox || []), ...fam.queue] });
  }
  return a;
}

async function moveAppt(appt, startISO, by, { confirm }) {
  const row = rowFor(appt.memberId);
  const startMs = Date.parse(startISO);
  let a = update(APPTS, appt.id, {
    start: new Date(startMs).toISOString(), end: new Date(startMs + Y.SLOT_MINUTES * 60000).toISOString(),
    history: logTo(appt, "moved", by, { to: new Date(startMs).toISOString() }),
  });
  try { a = update(APPTS, a.id, { eventId: await Cal.updateEvent(a.calendarKey, a.eventId, eventFor(a, row, false)) }); } catch (err) { console.error("[YOUTH CAL]", err.message); }
  if (confirm) a = await confirmAppt(a, by);
  return a;
}

async function slotIsFree(appt, startMs) {
  const evs = Y.busyFor(await Cal.listEvents(appt.calendarKey, startMs - DAY, startMs + DAY), appt.interviewerUserId)
    .filter(e => !e.allDay && e.youthApptId !== appt.id);
  return !evs.some(e => e.startMs < startMs + Y.SLOT_MINUTES * 60000 && e.endMs > startMs);
}

async function propose(row, { type, interviewerId, start, notify = {}, force, base, userId }) {
  if (!["annual", "semi"].includes(type)) return { code: 400, body: { error: "type must be annual or semi" } };
  const u = interviewers().find(x => x.id === interviewerId);
  if (!u) return { code: 400, body: { error: "Pick an interviewer" } };
  const startMs = Date.parse(start);
  if (!Number.isFinite(startMs) || startMs < Date.now()) return { code: 400, body: { error: "Pick a time in the future" } };
  if (getAll(APPTS).some(a => a.memberId === row.id && LIVE.has(a.status))) return { code: 409, body: { error: `${row.firstName} already has an interview in progress. Reschedule or cancel that one first.` } };
  const role = roleOf(u);
  const calendarKey = CAL_FOR[role];
  const me = people().find(p => p.id === userId);
  let appt = {
    id: randomUUID(), memberId: row.id, type, role, calendarKey,
    interviewerUserId: u.id, interviewerTitle: u.title, interviewerName: u.title,
    start: new Date(startMs).toISOString(), end: new Date(startMs + Y.SLOT_MINUTES * 60000).toISOString(),
    status: "proposed", sequence: 0, base, senderTitle: me?.title || "",
    recipients: recipientsFor(row, notify), outbox: [], emails: [],
    createdAt: new Date().toISOString(), createdBy: userId, history: [],
  };
  appt.history = logTo(appt, "proposed", userId);
  try {
    if (!force && !(await slotIsFree(appt, startMs))) return { code: 409, body: { error: "That time is already taken on the calendar.", conflict: true } };
  } catch (err) { return { code: 502, body: { error: `Couldn't read the calendar: ${err.message}` } }; }
  insert(APPTS, appt);
  try { appt = update(APPTS, appt.id, { eventId: await Cal.createEvent(calendarKey, eventFor(appt, row, false)) }); }
  catch (err) { console.error("[YOUTH CAL]", err.message); appt = update(APPTS, appt.id, { calendarError: err.message }); }
  const fam = await notifyFamily("invite", appt, row);
  appt = update(APPTS, appt.id, { outbox: fam.queue, emails: fam.sent });
  return { code: 200, body: { appointment: view(appt), youth: rowFor(row.id) } };
}

function view(a) {
  const { recipients, ...rest } = a;
  const rc = {};
  for (const [k, v] of Object.entries(recipients || {})) { const { token, ...pub } = v; rc[k] = pub; }
  return { ...rest, recipients: rc };
}

// ─── Contact updates from families ───────────────────────────────────────────
function applyContactUpdate(appt, key, field, value) {
  const rec = recordOf(appt.memberId);
  const row = rowFor(appt.memberId);
  const prevSource = key === "youth" ? { phone: row.youthPhone, email: row.youthEmail } : row[key] || {};
  const previous = prevSource[field] || "";
  if (String(previous).trim().toLowerCase() === String(value).trim().toLowerCase()) return false;
  if (key === "youth") rec[field === "email" ? "youthEmail" : "youthPhone"] = value;
  else {
    const cur = rec[key] || (row[key]?.memberId ? { memberId: row[key].memberId } : { name: row[key]?.name || "" });
    rec[key] = { ...cur, [field]: value };
  }
  rec.updates = [...(rec.updates || []), {
    id: randomUUID(), field: `${key}${field === "email" ? "Email" : "Phone"}`, who: key, value, previous,
    at: new Date().toISOString(), entered: false,
  }];
  saveRecord(rec);
  const recips = { ...appt.recipients, [key]: { ...appt.recipients[key], [field]: value } };
  update(APPTS, appt.id, { recipients: recips });
  return true;
}

// ─── Spreadsheet import ──────────────────────────────────────────────────────
export async function parseSheet(buffer) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  const val = (c) => {
    const v = c?.value;
    if (v === null || v === undefined) return null;
    if (v instanceof Date) return v;
    if (typeof v === "object") {
      if (v.richText) return v.richText.map(t => t.text).join("");
      if ("result" in v) return v.result;
      if (v.text) return v.text;
    }
    return v;
  };
  const head = {};
  ws.getRow(1).eachCell((c, col) => {
    const h = String(val(c) || "").toLowerCase().trim();
    if (/dad.*phone/.test(h)) head.dadPhone = col;
    else if (/dad.*name|^dad$|father/.test(h)) head.dadName = col;
    else if (/mom.*phone/.test(h)) head.momPhone = col;
    else if (/mom.*name|^mom$|mother/.test(h)) head.momName = col;
    else if (/^annual/.test(h)) head.annual = col;
    else if (/^semi/.test(h)) head.semi = col;
    else if (/temple/.test(h)) head.temple = col;
    else if (/priesthood|advancement|class/.test(h)) head.advance = col;
    else if (/^birth/.test(h)) head.birth = col;
    else if (/^phone/.test(h)) head.phone = col;
    else if (/e-?mail/.test(h) && col > 1) head.email = col;
    else if (/issue|note/.test(h)) head.notes = col;
  });
  const rows = [];
  ws.eachRow((r, i) => {
    if (i === 1) return;
    const nameCell = r.getCell(1);
    const raw = String(val(nameCell) || "").trim();
    if (!raw) return;
    const ub = /\bUB\b/.test(raw);
    const fills = [nameCell.fill?.fgColor?.argb].map(Y.fillMeaning);
    const get = (k) => (head[k] ? val(r.getCell(head[k])) : null);
    const str = (k) => { const v = get(k); return v === null ? "" : String(v).trim(); };
    const parsed = L.parseChurchName(raw.replace(/\bUB\b/, ""));
    rows.push({
      raw, displayName: parsed.displayName, lastName: parsed.lastName, givenNames: parsed.givenNames, firstName: parsed.firstName,
      unbaptized: ub, inactive: fills.includes("inactive"),
      gender: fills.includes("male") ? "M" : fills.includes("female") ? "F" : "",
      lastAnnual: Y.cellToISO(get("annual")), lastSemi: Y.cellToISO(get("semi")),
      templeExpires: Y.cellToMonthEnd(get("temple")),
      advance: str("advance"), birthDate: Y.cellToISO(get("birth")),
      phone: str("phone"), email: str("email"),
      dadName: str("dadName"), dadPhone: str("dadPhone"), momName: str("momName"), momPhone: str("momPhone"),
      notes: str("notes"),
    });
  });
  return rows;
}

function matchSheetRow(row, members) {
  const id = L.directoryIdentity(row);
  return members.find(m => (m.identity || L.directoryIdentity(m)) === id)
    || members.find(m => row.birthDate && m.birthDate === row.birthDate && L.normalizeName(m.lastName) === L.normalizeName(row.lastName))
    || members.find(m => L.normalizeName(m.lastName) === L.normalizeName(row.lastName) && L.normalizeName(m.firstName) === L.normalizeName(row.firstName))
    || null;
}

function applySheetRow(row, m, members) {
  const rec = recordOf(m.id);
  const info = Y.youthInfo(m);
  rec.status = row.inactive ? "inactive" : "active";
  if (row.unbaptized) rec.baptized = false;
  else if (rec.baptized === null) rec.baptized = !(m.annotations || []).includes("Not Baptized");
  if (row.lastAnnual) rec.lastAnnual = row.lastAnnual;
  if (row.lastSemi) rec.lastSemi = row.lastSemi;
  if (row.templeExpires) rec.temple = { ...rec.temple, has: true, expires: row.templeExpires };
  if ((m.gender || row.gender) === "M" && rec.baptized !== false && !rec.recordedOffice) {
    const to = row.advance.match(/to\s+(deacon|teacher|priest)/i)?.[1]?.toLowerCase();
    if (to) rec.recordedOffice = Y.OFFICES[Y.OFFICES.indexOf(to) - 1] || "";
    else if (info.level >= 0) rec.recordedOffice = Y.OFFICES[info.level];
  }
  if (row.phone && !m.phone && !rec.youthPhone) rec.youthPhone = row.phone;
  if (row.email && !m.email && !rec.youthEmail) rec.youthEmail = row.email;
  const match = L.buildMatcher(members);
  for (const k of PARENT_KEYS) {
    const name = row[`${k}Name`], phone = row[`${k}Phone`];
    if (!name && !phone) continue;
    const hit = name ? match(`${name} ${m.lastName}`).member : null;
    rec[k] = hit ? { memberId: hit.id, ...(phone && phone !== hit.phone ? { phone } : {}) }
      : { name: name ? `${name} ${m.lastName}` : (rec[k]?.name || ""), phone: phone || rec[k]?.phone || "", email: rec[k]?.email || "" };
  }
  if (row.notes) rec.notes = [rec.notes, `From spreadsheet: ${row.notes}`].filter(Boolean).join("\n");
  saveRecord(rec);
}

// ─── Public response page ─────────────────────────────────────────────────────
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function page(title, body) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><style>
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;background:#f6f3ec;color:#2b2b2b;margin:0;padding:20px}
.card{max-width:520px;margin:0 auto;background:#fff;border-radius:14px;padding:22px 20px;box-shadow:0 2px 10px rgba(0,0,0,.06)}
h1{font-size:20px;margin:0 0 6px;color:#8a6d1f}h2{font-size:15px;margin:22px 0 8px}
.when{font-size:18px;font-weight:600;margin:12px 0;padding:12px;border-radius:10px;background:#faf6ea;border:1px solid #eadfba}
button{font-size:16px;padding:12px 16px;border-radius:10px;border:0;cursor:pointer;width:100%;margin-top:8px}
.yes{background:#2f7d4f;color:#fff}.alt{background:#efe7cf;color:#4a3b10}.no{background:#f3e3e3;color:#7a2b2b}
label{display:block;padding:10px;border:1px solid #e2dccb;border-radius:10px;margin:6px 0}
input[type=email],input[type=tel],textarea{width:100%;box-sizing:border-box;font-size:16px;padding:10px;border:1px solid #d8d2c2;border-radius:8px;margin-top:4px}
.muted{color:#777;font-size:13px}.ok{color:#2f7d4f;font-weight:600}</style></head><body><div class="card">${body}</div></body></html>`;
}

function findByToken(token) {
  if (!token || token.length < 20) return null;
  for (const a of getAll(APPTS)) {
    for (const [key, rc] of Object.entries(a.recipients || {})) if (rc.token === token) return { appt: a, key, rc };
  }
  return null;
}

const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < 10 * 60000);
  list.push(now); hits.set(ip, list);
  return list.length > 40;
}

async function publicView(found, notice = "") {
  const { appt, key, rc } = found;
  const row = rowFor(appt.memberId);
  const startMs = Date.parse(appt.start);
  const who = key === "youth" ? "you" : esc(row?.firstName || "your child");
  const kind = `${appt.type === "annual" ? "annual" : "semi-annual"} youth interview`;
  const head = `<h1>Placid Rose Ward</h1><p>${esc(appt.interviewerTitle)} would like to meet with ${who} for ${key === "youth" ? "your" : "a"} ${kind} (15 minutes) in ${esc(settings().location)}.</p>`;
  if (["cancelled", "declined", "expired", "completed", "missed"].includes(appt.status)) {
    const msg = { cancelled: "This interview was cancelled. The executive secretary will reach out with a new time.", declined: "Thanks for letting us know. The executive secretary will follow up.", expired: "This time has passed. The executive secretary will reach out with a new time.", completed: "This interview has already happened. Thank you!", missed: "This time has passed. The executive secretary will reach out with a new time." }[appt.status];
    return page("Youth interview", `${head}${notice}<p>${msg}</p>${contactForm(rc)}`);
  }
  const past = startMs < Date.now();
  const status = appt.status === "confirmed" ? `<p class="ok">✓ Confirmed</p>` : appt.status === "needs_attention" ? `<p class="muted">We got your note and the executive secretary will follow up.</p>` : "";
  let alts = [];
  if (!past) {
    try {
      const u = people().find(p => p.id === appt.interviewerUserId);
      if (u) alts = (await slotsFor({ user: u, role: appt.role, fromISO: L.addDays(L.todayISO(), 1), days: 42, exclude: appt.id })).filter(s => s.start !== appt.start).slice(0, 6);
    } catch { alts = []; }
  }
  const actions = past ? "" : `
<form method="post">${appt.status !== "confirmed" ? `<button class="yes" name="action" value="accept">Yes, that works</button>` : ""}</form>
<h2>${appt.status === "confirmed" ? "Need a different time?" : "Pick another time"}</h2>
<form method="post"><input type="hidden" name="action" value="alt">
${alts.map((s, i) => `<label><input type="radio" name="slot" value="${esc(s.start)}"${i === 0 ? "" : ""}> ${esc(s.label)}</label>`).join("") || `<p class="muted">No other open times in the next few weeks.</p>`}
<label>None of these work — tell us what does:<textarea name="other" rows="2" maxlength="400" placeholder="e.g. any Sunday after 1 PM"></textarea></label>
<button class="alt">Send</button></form>
<form method="post"><input type="hidden" name="action" value="decline">
<h2>Can't meet right now?</h2><textarea name="note" rows="2" maxlength="400" placeholder="Optional note"></textarea>
<button class="no">We can't make it</button></form>`;
  return page("Youth interview", `${head}${notice}<div class="when">${esc(Y.formatWhen(startMs))}</div>${status}${actions}${contactForm(rc)}`);
}

function contactForm(rc) {
  return `<h2>Is your contact info right?</h2>
<p class="muted">${rc.email ? `Email on file: ${esc(Y.maskEmail(rc.email))}` : "We don't have an email for you."} Add or fix it to get calendar invites.</p>
<form method="post"><input type="hidden" name="action" value="contact">
<input type="email" name="email" maxlength="120" placeholder="Email address" autocomplete="email">
<input type="tel" name="phone" maxlength="30" placeholder="Mobile number (optional)" autocomplete="tel">
<button class="alt">Update my info</button></form>`;
}

// ─── Routes ───────────────────────────────────────────────────────────────────
export function registerYouthInterviewRoutes(app) {
  const r = express.Router();

  r.get("/", (req, res) => {
    const appts = getAll(APPTS).filter(a => LIVE.has(a.status) || Date.parse(a.start) > Date.now() - 45 * DAY);
    const st = getState();
    res.json({
      youth: buildRows(),
      appointments: appts.map(view).sort((a, b) => a.start.localeCompare(b.start)),
      settings: settings(),
      interviewers: interviewers().map(u => ({ id: u.id, title: u.title, name: u.name, position: u.position, hasEmail: !!u.email })),
      email: { configured: mailConfigured(), from: senderAddress() },
      calendars: { bishop: Cal.calendarAvailable("bishop_appointments"), counselor: Cal.calendarAvailable("counselor") },
      lastImportAt: st.lastImportAt || null,
      adults: getAll(MEMBERS).filter(m => m.inDirectory !== false && (L.ageOn(m.birthDate, L.todayISO()) ?? m.directoryAge ?? 0) >= 18)
        .map(m => ({ id: m.id, name: m.displayName, gender: m.gender })).sort((a, b) => a.name.localeCompare(b.name)),
      directory: (() => { const p = getById("prayerState", "main"); return { lastUploadAt: p?.lastDirectoryUploadAt || null, reportDate: p?.lastDirectoryReportDate || null }; })(),
    });
  });

  r.patch("/youth/:id", (req, res) => {
    const m = getById(MEMBERS, req.params.id);
    if (!m) return res.status(404).json({ error: "Not found" });
    const b = req.body || {};
    const rec = recordOf(m.id);
    const date = (v) => (v === null || v === "" ? null : /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : undefined);
    const str = (v, n = 120) => (v === null ? null : String(v ?? "").trim().slice(0, n));
    if ("status" in b) { if (!["active", "less_active", "inactive"].includes(b.status)) return res.status(400).json({ error: "Bad status" }); rec.status = b.status; }
    if ("baptized" in b) rec.baptized = b.baptized === null ? null : !!b.baptized;
    if ("recordedOffice" in b) { if (!["", ...Y.OFFICES].includes(b.recordedOffice)) return res.status(400).json({ error: "Bad office" }); rec.recordedOffice = b.recordedOffice; }
    for (const k of ["lastAnnual", "lastSemi"]) if (k in b) { const d = date(b[k]); if (d === undefined) return res.status(400).json({ error: `${k} must be YYYY-MM-DD` }); rec[k] = d; }
    if ("temple" in b) {
      const t = b.temple || {};
      const issued = date(t.issued), expires = date(t.expires);
      if (issued === undefined || expires === undefined) return res.status(400).json({ error: "Recommend dates must be YYYY-MM-DD" });
      rec.temple = { has: !!t.has, issued, expires: expires ? Y.endOfMonth(expires) : (issued ? Y.endOfMonth(Y.addMonths(issued, settings().recommendValidMonths)) : null) };
    }
    if ("youthPhone" in b) rec.youthPhone = str(b.youthPhone, 30) || null;
    if ("youthEmail" in b) { if (b.youthEmail && !Y.validEmail(b.youthEmail)) return res.status(400).json({ error: "That email doesn't look right" }); rec.youthEmail = str(b.youthEmail) || null; }
    for (const k of PARENT_KEYS) if (k in b) {
      const p = b[k];
      if (p === null) rec[k] = null;  // back to the guess
      else if (p.none) rec[k] = { none: true };
      else {
        if (p.email && !Y.validEmail(p.email)) return res.status(400).json({ error: "That email doesn't look right" });
        if (p.memberId && !getById(MEMBERS, p.memberId)) return res.status(400).json({ error: "Unknown member" });
        const out = {};
        if (p.memberId) out.memberId = p.memberId;
        for (const f of ["name", "phone", "email"]) if (f in p && p[f] !== undefined) out[f] = str(p[f], f === "phone" ? 30 : 120);
        rec[k] = out;
      }
    }
    if ("notes" in b) rec.notes = String(b.notes || "").slice(0, 2000);
    if ("leftProgram" in b) rec.leftProgram = !!b.leftProgram;
    saveRecord(rec);
    res.json({ ok: true, youth: rowFor(m.id) });
  });

  r.post("/youth/:id/updates/:uid/entered", (req, res) => {
    const rec = getById(RECORDS, req.params.id);
    if (!rec) return res.status(404).json({ error: "Not found" });
    rec.updates = (rec.updates || []).map(u => (u.id === req.params.uid ? { ...u, entered: true, enteredAt: new Date().toISOString(), enteredBy: req.user.id } : u));
    saveRecord(rec);
    res.json({ ok: true });
  });

  r.post("/youth/:id/suggest", async (req, res) => {
    const row = rowFor(req.params.id);
    if (!row) return res.status(404).json({ error: "Not a youth in the directory" });
    const out = await suggest(row, req.body || {});
    if (out.error) return res.status(400).json(out);
    res.json(out);
  });

  r.post("/youth/:id/propose", async (req, res) => {
    const row = rowFor(req.params.id);
    if (!row) return res.status(404).json({ error: "Not a youth in the directory" });
    const out = await propose(row, { ...(req.body || {}), base: publicBase(req), userId: req.user.id });
    res.status(out.code).json(out.body);
  });

  // Bulk: propose the best slot for everyone due within dueSoonDays who has
  // nothing scheduled. Each one sees the holds placed for the ones before it.
  r.post("/propose-due", async (req, res) => {
    const s = settings();
    const horizon = L.addDays(L.todayISO(), s.dueSoonDays);
    const ids = Array.isArray(req.body?.ids) ? new Set(req.body.ids) : null;
    const due = buildRows({ includeLeft: false }).filter(r => r.inDirectory && !r.next.scheduled && r.next.due <= horizon && (!ids || ids.has(r.id)));
    const results = [];
    for (const row of due.slice(0, 40)) {
      const sug = await suggest(row);
      const opt = sug.options?.find(o => o.slots.length);
      if (!opt) { results.push({ id: row.id, name: row.name, error: sug.error || sug.options?.[0]?.error || "No open slot found" }); continue; }
      const out = await propose(row, { type: sug.type, interviewerId: opt.interviewer.id, start: opt.slots[0].start, base: publicBase(req), userId: req.user.id });
      results.push({ id: row.id, name: row.name, ok: out.code === 200, error: out.body.error, start: opt.slots[0].start, interviewer: opt.interviewer.title });
    }
    res.json({ results });
  });

  r.post("/appointments/:id/confirm", async (req, res) => {
    const a = getById(APPTS, req.params.id);
    if (!a || !LIVE.has(a.status)) return res.status(404).json({ error: "Not an open appointment" });
    res.json({ appointment: view(await confirmAppt(a, req.user.id)) });
  });

  r.post("/appointments/:id/reschedule", async (req, res) => {
    const a = getById(APPTS, req.params.id);
    if (!a || !LIVE.has(a.status)) return res.status(404).json({ error: "Not an open appointment" });
    const startMs = Date.parse(req.body?.start);
    if (!Number.isFinite(startMs) || startMs < Date.now()) return res.status(400).json({ error: "Pick a time in the future" });
    if (!req.body?.force && !(await slotIsFree(a, startMs))) return res.status(409).json({ error: "That time is already taken on the calendar.", conflict: true });
    const wasConfirmed = a.status === "confirmed";
    let out = await moveAppt(a, new Date(startMs).toISOString(), req.user.id, { confirm: !!req.body?.confirm || wasConfirmed });
    if (!req.body?.confirm && !wasConfirmed) {
      out = update(APPTS, out.id, { status: "proposed" });
      const fam = await notifyFamily("invite", out, rowFor(out.memberId));
      out = update(APPTS, out.id, { outbox: [...(out.outbox || []), ...fam.queue], emails: [...(out.emails || []), ...fam.sent] });
    }
    res.json({ appointment: view(out) });
  });

  r.post("/appointments/:id/cancel", async (req, res) => {
    const a = getById(APPTS, req.params.id);
    if (!a || !LIVE.has(a.status)) return res.status(404).json({ error: "Not an open appointment" });
    res.json({ appointment: view(await cancelAppt(a, req.user.id, { notify: req.body?.notify !== false, note: String(req.body?.note || "").slice(0, 300) })) });
  });

  r.post("/appointments/:id/outcome", async (req, res) => {
    const a = getById(APPTS, req.params.id);
    if (!a) return res.status(404).json({ error: "Not found" });
    const outcome = req.body?.outcome;
    if (!["completed", "missed"].includes(outcome)) return res.status(400).json({ error: "outcome must be completed or missed" });
    const rec = recordOf(a.memberId);
    const out = update(APPTS, a.id, { status: outcome, history: logTo(a, outcome, req.user.id), ...(outcome === "completed" && !("previousLast" in a) ? { previousLast: rec[a.type === "annual" ? "lastAnnual" : "lastSemi"] || null } : {}) });
    const day = Y.zonedParts(Date.parse(a.start)).dateISO;
    const k = a.type === "annual" ? "lastAnnual" : "lastSemi";
    if (outcome === "completed" && (!rec[k] || rec[k] < day)) { rec[k] = day; saveRecord(rec); }
    if (outcome === "missed" && rec[k] === day) { rec[k] = a.previousLast || null; saveRecord(rec); }
    res.json({ appointment: view(out) });
  });

  r.post("/appointments/:id/texts/:tid/sent", (req, res) => {
    const a = getById(APPTS, req.params.id);
    if (!a) return res.status(404).json({ error: "Not found" });
    const sent = req.body?.sent !== false;
    update(APPTS, a.id, { outbox: (a.outbox || []).map(t => (t.id === req.params.tid ? { ...t, sentAt: sent ? new Date().toISOString() : null, sentBy: sent ? req.user.id : null } : t)) });
    res.json({ ok: true });
  });

  r.put("/settings", (req, res) => {
    const b = req.body || {};
    const cur = settings();
    const time = (v) => /^(church|([01]\d|2[0-3]):[0-5]\d)$/.test(String(v));
    const next = { ...cur };
    if (b.officeHours) {
      const oh = {};
      for (const role of ["bishop", "counselor"]) {
        const list = Array.isArray(b.officeHours[role]) ? b.officeHours[role] : cur.officeHours[role];
        if (!list.every(h => Number.isInteger(+h.dow) && +h.dow >= 0 && +h.dow <= 6 && time(h.start) && time(h.end) && h.end !== "church")) return res.status(400).json({ error: "Office hours need a day, a start (HH:MM or church) and an end (HH:MM)" });
        oh[role] = list.slice(0, 10).map(h => ({ dow: +h.dow, start: h.start, end: h.end }));
      }
      next.officeHours = oh;
    }
    if ("churchEnds" in b) { if (!time(b.churchEnds) || b.churchEnds === "church") return res.status(400).json({ error: "churchEnds must be HH:MM" }); next.churchEnds = b.churchEnds; }
    for (const [k, lo, hi] of [["minNoticeDays", 0, 30], ["searchWeeks", 1, 26], ["dueSoonDays", 7, 120], ["recommendValidMonths", 1, 60]]) {
      if (k in b) { const n = Math.round(+b[k]); if (!Number.isFinite(n)) return res.status(400).json({ error: `${k} must be a number` }); next[k] = Math.max(lo, Math.min(hi, n)); }
    }
    if (typeof b.location === "string" && b.location.trim()) next.location = b.location.trim().slice(0, 120);
    if (b.counselorByClass) {
      const ids = new Set(interviewers().map(u => u.id));
      next.counselorByClass = { ...cur.counselorByClass };
      for (const k of Object.keys(Y.DEFAULT_SETTINGS.counselorByClass)) if (k in b.counselorByClass) {
        const v = b.counselorByClass[k] || "";
        if (v && !ids.has(v)) return res.status(400).json({ error: "Unknown counselor" });
        next.counselorByClass[k] = v;
      }
    }
    update(STATE, getState().id, { settings: next });
    res.json({ settings: settings() });
  });

  // Import the hand-kept youth spreadsheet (.xlsx): preview, then commit.
  r.post("/import/preview", express.raw({ type: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/octet-stream"], limit: "10mb" }), async (req, res) => {
    try {
      if (!req.body?.length) return res.status(400).json({ error: "No file received" });
      const rows = await parseSheet(req.body);
      const members = getAll(MEMBERS);
      if (!members.length) return res.status(400).json({ error: "Upload the ward directory first (Prayer List → Upload directory), so there's someone to match against." });
      const out = rows.map(row => { const m = matchSheetRow(row, members); return { ...row, memberId: m?.id || null, matchedName: m?.displayName || null }; });
      res.json({ rows: out, matched: out.filter(r => r.memberId).length, unmatched: out.filter(r => !r.memberId).map(r => r.raw) });
    } catch (err) {
      console.error("[YOUTH IMPORT]", err.message);
      res.status(400).json({ error: `Couldn't read that spreadsheet: ${err.message}` });
    }
  });
  r.post("/import/commit", (req, res) => {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 500) : null;
    if (!rows) return res.status(400).json({ error: "No rows" });
    const members = getAll(MEMBERS);
    const byId = new Map(members.map(m => [m.id, m]));
    let applied = 0;
    for (const row of rows) {
      const m = row.memberId && byId.get(row.memberId);
      if (!m) continue;
      applySheetRow({ ...row, advance: String(row.advance || ""), notes: String(row.notes || "").slice(0, 500) }, m, members);
      applied++;
    }
    update(STATE, getState().id, { lastImportAt: new Date().toISOString() });
    res.json({ applied });
  });

  app.use("/api/youth-interviews", r);

  // ─── Public: the link youth and parents open ──────────────────────────────
  const noStore = (res) => { res.set("Cache-Control", "no-store"); res.set("Referrer-Policy", "no-referrer"); res.set("X-Robots-Tag", "noindex"); };
  app.get("/i/:token", async (req, res) => {
    noStore(res);
    const found = findByToken(req.params.token);
    if (!found) return res.status(404).send(page("Link not found", "<h1>Placid Rose Ward</h1><p>This link isn't valid anymore. Please contact the executive secretary.</p>"));
    res.send(await publicView(found));
  });
  app.post("/i/:token", async (req, res) => {
    noStore(res);
    if (limited(req.ip)) return res.status(429).send(page("Slow down", "<p>Too many tries. Please wait a few minutes.</p>"));
    const found = findByToken(req.params.token);
    if (!found) return res.status(404).send(page("Link not found", "<h1>Placid Rose Ward</h1><p>This link isn't valid anymore.</p>"));
    const { appt, key } = found;
    const by = `family:${key}`;
    const b = req.body || {};
    const open = LIVE.has(appt.status) && Date.parse(appt.start) > Date.now();
    let notice = "";
    try {
      if (b.action === "accept" && open) {
        if (appt.status !== "confirmed") await confirmAppt(appt, by);
        notice = `<p class="ok">Thank you! You're confirmed.${found.rc.email ? " A calendar invite is on its way to your email." : ""}</p>`;
      } else if (b.action === "alt" && open) {
        if (b.slot) {
          const ms = Date.parse(b.slot);
          if (!Number.isFinite(ms) || ms < Date.now() || !(await slotIsFree(appt, ms))) notice = `<p class="muted">Sorry, that time was just taken. Please pick another.</p>`;
          else { await moveAppt(appt, new Date(ms).toISOString(), by, { confirm: true }); notice = `<p class="ok">Got it — you're confirmed for the new time.</p>`; }
        } else if (String(b.other || "").trim()) {
          update(APPTS, appt.id, { status: "needs_attention", familyNote: String(b.other).trim().slice(0, 400), history: logTo(appt, "asked for another time", by, { note: String(b.other).trim().slice(0, 400) }) });
          notice = `<p class="ok">Thanks! The executive secretary will follow up with a time that works.</p>`;
        } else notice = `<p class="muted">Pick a time, or tell us what works.</p>`;
      } else if (b.action === "decline" && open) {
        await cancelAppt(appt, by, { notify: false, status: "declined", note: String(b.note || "").trim().slice(0, 400) });
        notice = `<p class="ok">Thanks for letting us know.</p>`;
      } else if (b.action === "contact") {
        const email = String(b.email || "").trim(), phone = String(b.phone || "").trim();
        if (!email && !phone) notice = `<p class="muted">Enter an email or phone number.</p>`;
        else if (email && !Y.validEmail(email)) notice = `<p class="muted">That email doesn't look right.</p>`;
        else if (phone && !Y.validPhone(phone)) notice = `<p class="muted">That phone number doesn't look right.</p>`;
        else {
          let changed = false;
          if (email) changed = applyContactUpdate(appt, key, "email", email.slice(0, 120)) || changed;
          if (phone) changed = applyContactUpdate(getById(APPTS, appt.id), key, "phone", phone.slice(0, 30)) || changed;
          const fresh = getById(APPTS, appt.id);
          if (email && changed && fresh.status === "confirmed") {
            const row = rowFor(fresh.memberId);
            const rc = fresh.recipients[key];
            await sendMail({ to: email, subject: `Youth interview for ${row.firstName}: ${Y.formatWhen(Date.parse(fresh.start))}`, text: textFor("confirm", key, fresh, row), ics: icsFor(fresh, row, { name: rc.name, email }) });
          }
          notice = `<p class="ok">Thanks — your info is updated.</p>`;
        }
      }
    } catch (err) {
      console.error("[YOUTH PUBLIC]", err.message);
      notice = `<p class="muted">Something went wrong. Please try again or contact the executive secretary.</p>`;
    }
    const again = findByToken(req.params.token);
    res.send(await publicView(again, notice));
  });

  // Nightly: proposals nobody answered before the time passed are released;
  // confirmed interviews whose time passed are marked held (the secretary can
  // change that to "missed").
  scheduleJob("15 2 * * *", () => sweep().catch(err => console.error("[YOUTH SWEEP]", err.message)), { timezone: "America/Denver" });
}

export async function sweep(nowMs = Date.now()) {
  for (const a of getAll(APPTS)) {
    if (Date.parse(a.end) > nowMs) continue;
    if (a.status === "proposed" || a.status === "needs_attention") {
      try { await Cal.deleteEvent(a.calendarKey, a.eventId); } catch { /* already gone */ }
      update(APPTS, a.id, { status: "expired", eventId: null, history: logTo(a, "expired (no answer)", "system") });
    } else if (a.status === "confirmed") {
      const rec = recordOf(a.memberId);
      const k = a.type === "annual" ? "lastAnnual" : "lastSemi";
      const day = Y.zonedParts(Date.parse(a.start)).dateISO;
      update(APPTS, a.id, { status: "completed", autoCompleted: true, previousLast: rec[k] || null, history: logTo(a, "marked held", "system") });
      if (!rec[k] || rec[k] < day) { rec[k] = day; saveRecord(rec); }
    }
  }
}
