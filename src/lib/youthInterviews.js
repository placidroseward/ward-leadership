// ─── Youth Interviews: rules engine (no I/O) ──────────────────────────────────
// Everything here is pure so it can be unit-tested: who counts as youth, which
// class/office they belong in, who interviews them, when the next interview is
// due, which 15-minute slot to suggest, and the text of invites and .ics files.
import { ageOn, addDays, todayISO, normalizeName } from "./prayerList.js";

export const TZ = "America/Denver";
export const SLOT_MINUTES = 15;

export const DEFAULT_SETTINGS = {
  // Office hours. "church" means "when church ends that Sunday": the end of an
  // event called Church / Sacrament Meeting on the calendar, else churchEnds.
  officeHours: {
    bishop: [
      { dow: 2, start: "18:00", end: "21:00" },   // Tuesday evenings
      { dow: 0, start: "church", end: "15:30" },  // Sunday after church
    ],
    counselor: [
      { dow: 0, start: "church", end: "15:30" },
    ],
  },
  churchEnds: "11:00",
  minNoticeDays: 3,        // never suggest a slot sooner than this
  searchWeeks: 8,          // how far ahead to look for an open slot
  dueSoonDays: 30,         // "due soon" list looks this far ahead
  recommendValidMonths: 12, // used to fill in an expiration from an issued date
  location: "the bishop's office at the church",
  // Which counselor does semi-annual interviews for each class. "" = whichever
  // counselor has the soonest open slot.
  counselorByClass: { deacon: "", teacher: "", priest: "", gatherers: "", messengers: "", builders: "" },
};

// ─── Dates and time zones ─────────────────────────────────────────────────────
export function addMonths(iso, n) {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return t.toISOString().slice(0, 10);
}
export function endOfMonth(iso) {
  const [y, m] = iso.slice(0, 7).split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
const DOW = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const fmtCache = new Map();
function partsFmt(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(tz, new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", weekday: "short",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }));
  }
  return fmtCache.get(tz);
}
// Wall-clock parts of an instant in the ward's time zone.
export function zonedParts(ms, tz = TZ) {
  const p = Object.fromEntries(partsFmt(tz).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return {
    dateISO: `${p.year}-${p.month}-${p.day}`,
    hhmm: `${p.hour}:${p.minute}`,
    dow: DOW[p.weekday],
    utcOfWall: Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second),
  };
}
// The instant at a wall-clock date/time in the ward's time zone (DST-safe).
export function zonedToUtcMs(dateISO, hhmm, tz = TZ) {
  const [y, m, d] = dateISO.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  const wall = Date.UTC(y, m - 1, d, h, mi);
  let guess = wall;
  for (let i = 0; i < 3; i++) {
    const off = zonedParts(guess, tz).utcOfWall - Math.floor(guess / 1000) * 1000;
    guess = wall - off;
  }
  return guess;
}
export function formatWhen(ms, tz = TZ) {
  const d = new Date(ms);
  const day = d.toLocaleDateString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" });
  const time = d.toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  return `${day} at ${time}`;
}
export function formatTime(ms, tz = TZ) {
  return new Date(ms).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
}

// ─── Who is a youth, and which class ──────────────────────────────────────────
// Youth: from January of the year they turn 12 through age 18.
export function youthInfo(member, today = todayISO()) {
  const year = +today.slice(0, 4);
  const age = ageOn(member.birthDate, today) ?? member.directoryAge ?? null;
  const birthYear = member.birthDate ? +member.birthDate.slice(0, 4) : (age !== null ? year - age - 1 : null);
  const turning = birthYear !== null ? year - birthYear : null;  // age reached this calendar year
  const isYouth = age !== null && turning !== null && turning >= 12 && age <= 18;
  return { age, turning, isYouth, level: classLevel(turning) };
}

// 0 = Deacons / Gatherers of Light (turning 12–13), 1 = Teachers / Messengers
// of Hope (turning 14–15), 2 = Priests / Builders of Faith (turning 16+).
export function classLevel(turning) {
  if (turning === null || turning === undefined || turning < 12) return -1;
  if (turning >= 16) return 2;
  if (turning >= 14) return 1;
  return 0;
}
export const OFFICES = ["deacon", "teacher", "priest"];
export const OFFICE_NAMES = { deacon: "Deacon", teacher: "Teacher", priest: "Priest" };
export const YW_CLASSES = ["gatherers", "messengers", "builders"];
export const YW_NAMES = { gatherers: "Gatherers of Light", messengers: "Messengers of Hope", builders: "Builders of Faith" };
export const CLASS_LABELS = { ...OFFICE_NAMES, ...YW_NAMES };

export function classKeyFor(gender, level) {
  if (level < 0) return null;
  return gender === "F" ? YW_CLASSES[level] : OFFICES[level];
}

// What the Class Advancement column shows.
//   { classKey, shownKey, label, due } — due is e.g. "Teacher" when a young man
//   is old enough for the next office but it isn't recorded yet. shownKey is the
//   office he holds, which can be behind classKey (the one for his age).
export function advancement({ gender, level, baptized, recordedOffice }) {
  const classKey = classKeyFor(gender, level);
  if (!classKey) return { classKey: null, label: "", due: null };
  if (gender === "F") return { classKey, label: YW_NAMES[classKey], due: null };
  if (!baptized) return { classKey, label: `${OFFICE_NAMES[classKey]}s quorum age`, due: null, note: "Not baptized" };
  const have = OFFICES.indexOf(recordedOffice || "");
  if (have < 0) return { classKey, label: `Office not recorded (${OFFICE_NAMES[classKey]} age)`, due: null, unknown: true };
  if (have < level) return { classKey, shownKey: OFFICES[have], label: OFFICE_NAMES[OFFICES[have]], due: OFFICE_NAMES[OFFICES[have + 1]] };
  return { classKey, shownKey: OFFICES[have], label: OFFICE_NAMES[OFFICES[have]], due: null };
}

// The gender and class dropdowns above the table; "" means everyone. Class
// goes by what the Class Advancement column shows: the office a young man
// holds, or the one for his age when none is recorded.
export function matchesGroup(row, { gender = "", classKey = "" } = {}) {
  if (gender && row.gender !== gender) return false;
  return !classKey || (row.advancement.shownKey || row.advancement.classKey) === classKey;
}

export function statusLabel(status, baptized) {
  const s = status === "inactive" ? "inactive" : status === "less_active" ? "less active" : "active";
  return baptized ? s : `${s}-unbaptized`;
}
// Rule 3: less active, inactive, or unbaptized youth always meet with the bishop.
export const needsBishop = (rec) => (rec.status && rec.status !== "active") || rec.baptized === false;

// ─── Temple recommend ─────────────────────────────────────────────────────────
// Recommends are valid through the end of the month shown on them.
export function recommendStatus(t, today = todayISO()) {
  if (!t || (!t.has && !t.expires)) return { status: "none", label: "None" };
  if (!t.expires) return { status: "unknown", label: "Expiration unknown" };
  const exp = endOfMonth(t.expires);
  if (exp < today) return { status: "expired", label: "Expired" };
  if (exp <= addDays(today, 60)) return { status: "expiring", label: "Expiring soon" };
  return { status: "current", label: "Current" };
}

// ─── When is the next interview due? ──────────────────────────────────────────
const OTHER = { annual: "semi", semi: "annual" };
export const TYPE_NAMES = { annual: "Annual", semi: "Semi-annual" };
const LIVE = new Set(["proposed", "confirmed", "needs_attention"]);

// Rule 5: an interview (held or just scheduled) puts the other type 6 months
// after it. Returns { type, due, scheduled, basis }.
export function nextInterview(rec, appts = [], today = todayISO()) {
  const live = appts.filter(a => LIVE.has(a.status)).sort((a, b) => a.start.localeCompare(b.start));
  const dateOf = (a) => zonedParts(Date.parse(a.start)).dateISO;
  const held = [
    rec.lastAnnual && { type: "annual", date: rec.lastAnnual },
    rec.lastSemi && { type: "semi", date: rec.lastSemi },
    ...appts.filter(a => a.status === "completed").map(a => ({ type: a.type, date: dateOf(a) })),
  ].filter(Boolean).sort((a, b) => b.date.localeCompare(a.date));
  const last = held[0] || null;
  if (live.length) {
    const s = live[0];
    return { type: s.type, due: dateOf(s), scheduled: s, basis: last, after: { type: OTHER[s.type], due: addMonths(dateOf(s), 6) } };
  }
  if (!last) return { type: "annual", due: today, scheduled: null, basis: null, never: true };
  return { type: OTHER[last.type], due: addMonths(last.date, 6), scheduled: null, basis: last };
}

// ─── Who interviews ───────────────────────────────────────────────────────────
// users: app users with .position (bishop / first_counselor / …).
export function pickInterviewer({ type, rec, classKey, users, settings }) {
  const bishop = users.find(u => u.position === "bishop") || null;
  const counselors = users.filter(u => ["first_counselor", "second_counselor", "counselor"].includes(u.position));
  if (type === "annual" || needsBishop(rec)) return { role: "bishop", user: bishop, choices: bishop ? [bishop] : [] };
  const fixedId = settings?.counselorByClass?.[classKey];
  const fixed = counselors.find(u => u.id === fixedId);
  return { role: "counselor", user: fixed || null, choices: fixed ? [fixed] : counselors };
}

// ─── Slot finder ──────────────────────────────────────────────────────────────
// events: [{ startMs, endMs, title, allDay, interviewerUserId }] already read
// from the interviewer's calendar. Returns slots sorted best-first.
const CHURCH_RE = /\b(church|sacrament meeting)\b/i;
const BLOCKING_ALL_DAY = /conference|no church|cancel|out of town|vacation|away|holiday/i;

export function windowsFor({ role, dateISO, settings, events }) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const hours = (s.officeHours || DEFAULT_SETTINGS.officeHours)[role] || [];
  const dow = new Date(dateISO + "T12:00:00Z").getUTCDay();
  const out = [];
  for (const h of hours) {
    if (h.dow !== dow) continue;
    let startMs;
    if (h.start === "church") {
      const church = events.filter(e => !e.allDay && CHURCH_RE.test(e.title || "") && zonedParts(e.startMs).dateISO === dateISO)
        .sort((a, b) => b.endMs - a.endMs)[0];
      startMs = church ? church.endMs : zonedToUtcMs(dateISO, s.churchEnds || "11:00");
    } else startMs = zonedToUtcMs(dateISO, h.start);
    const endMs = zonedToUtcMs(dateISO, h.end);
    if (endMs > startMs) out.push({ startMs, endMs });
  }
  return out;
}

export function findSlots({ role, events, fromISO, days, settings, nowMs = Date.now(), minutes = SLOT_MINUTES, limit = 6, perDay = 2 }) {
  const len = minutes * 60000;
  const timed = events.filter(e => !e.allDay);
  const out = [];
  for (let i = 0; i < days && out.length < limit; i++) {
    const dateISO = addDays(fromISO, i);
    if (events.some(e => e.allDay && BLOCKING_ALL_DAY.test(e.title || "") && e.startDate <= dateISO && dateISO < (e.endDate || addDays(e.startDate, 1)))) continue;
    const windows = windowsFor({ role, dateISO, settings, events });
    const dayEvents = timed.filter(e => !CHURCH_RE.test(e.title || "") && (zonedParts(e.startMs).dateISO === dateISO || zonedParts(e.endMs).dateISO === dateISO));
    const cands = [];
    for (const w of windows) {
      for (let t = w.startMs; t + len <= w.endMs; t += len) {
        if (t < nowMs) continue;
        if (timed.some(e => e.startMs < t + len && e.endMs > t)) continue;
        // "As close to other appointments as possible": distance to the
        // nearest appointment that day (0 = right before/after one). With no
        // appointments, the earliest slot in the window wins.
        const near = dayEvents.length
          ? Math.min(...dayEvents.map(e => (e.endMs <= t ? t - e.endMs : e.startMs >= t + len ? e.startMs - (t + len) : 0)))
          : t - w.startMs;
        cands.push({ startMs: t, endMs: t + len, gapMinutes: Math.round(near / 60000), nextTo: dayEvents.length > 0 && near === 0 });
      }
    }
    cands.sort((a, b) => a.gapMinutes - b.gapMinutes || a.startMs - b.startMs);
    out.push(...cands.slice(0, perDay));
  }
  return out.slice(0, limit).map(s => ({ ...s, start: new Date(s.startMs).toISOString(), end: new Date(s.endMs).toISOString(), label: formatWhen(s.startMs) }));
}

// Events on a shared calendar that keep a given interviewer busy: everything,
// except youth interviews tagged for someone else.
export function busyFor(events, interviewerUserId) {
  return events.filter(e => !e.interviewerUserId || e.interviewerUserId === interviewerUserId);
}

// ─── Parents ──────────────────────────────────────────────────────────────────
// The directory has no households, so guess: adults in the same inferred
// family who are at least 15 years older, preferring a shared phone/email and
// the same last name, then the youngest (parents before grandparents).
export function guessParents(youth, members, familyOf, today = todayISO()) {
  const yAge = ageOn(youth.birthDate, today) ?? youth.directoryAge ?? 0;
  const fam = familyOf.get(youth.id);
  const digits = (p) => String(p || "").replace(/\D/g, "").slice(-10);
  const cands = members.filter(m => m.id !== youth.id && m.inDirectory !== false && familyOf.get(m.id) === fam)
    .map(m => ({ m, age: ageOn(m.birthDate, today) ?? m.directoryAge ?? null }))
    .filter(x => x.age !== null && x.age >= Math.max(25, yAge + 15))
    .map(x => {
      let score = 0;
      if (youth.phone && digits(x.m.phone) && digits(x.m.phone) === digits(youth.phone)) score += 3;
      if (youth.email && x.m.email && x.m.email.toLowerCase() === youth.email.toLowerCase()) score += 3;
      if (normalizeName(x.m.lastName) === normalizeName(youth.lastName)) score += 1;
      return { ...x, score };
    })
    .sort((a, b) => b.score - a.score || a.age - b.age);
  return {
    dad: cands.find(c => c.m.gender === "M")?.m || null,
    mom: cands.find(c => c.m.gender === "F")?.m || null,
  };
}

// ─── Messages ─────────────────────────────────────────────────────────────────
// Kept short so they read well as a text message.
export function inviteText({ audience, youthFirst, parentFirst, interviewerTitle, type, whenLabel, link, senderTitle }) {
  const kind = `${type === "annual" ? "annual" : "semi-annual"} youth interview`;
  const sign = senderTitle ? ` — ${senderTitle}, Placid Rose Ward` : " — Placid Rose Ward";
  if (audience === "youth") {
    return `Hi ${youthFirst}! ${interviewerTitle} would like to meet with you for your ${kind} on ${whenLabel} (15 min). Does that work? Tap to accept or pick another time: ${link}${sign}`;
  }
  return `Hi ${parentFirst || "there"}, ${interviewerTitle} would like to meet with ${youthFirst} for a ${kind} on ${whenLabel} (15 min). You can accept, ask for another time, or update your email here: ${link}${sign}`;
}
export function confirmText({ audience, youthFirst, parentFirst, interviewerTitle, type, whenLabel, location }) {
  const kind = `${type === "annual" ? "annual" : "semi-annual"} youth interview`;
  if (audience === "youth") return `You're set! Your ${kind} with ${interviewerTitle} is ${whenLabel} in ${location}. See you then!`;
  return `Hi ${parentFirst || "there"}, ${youthFirst}'s ${kind} with ${interviewerTitle} is confirmed for ${whenLabel} in ${location}. Thank you!`;
}
export function cancelText({ youthFirst, interviewerTitle, whenLabel }) {
  return `${youthFirst}'s youth interview with ${interviewerTitle} on ${whenLabel} has been cancelled. We'll reach out with a new time.`;
}

// sms: link that opens the phone's Messages app with the text filled in.
// Sent from the secretary's own phone, so it costs nothing.
export function smsLink(phone, body) {
  const num = String(phone || "").replace(/[^\d+]/g, "");
  return `sms:${num}?&body=${encodeURIComponent(body)}`;
}

export function maskEmail(e) {
  const [u, d] = String(e || "").split("@");
  if (!d) return "";
  return `${u.slice(0, 1)}${"•".repeat(Math.max(1, Math.min(6, u.length - 1)))}@${d}`;
}
export const validEmail = (e) => /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[a-z]{2,}$/i.test(String(e || "").trim());
export const validPhone = (p) => String(p || "").replace(/\D/g, "").length >= 10;

// ─── iCalendar invite ─────────────────────────────────────────────────────────
const icsEsc = (s) => String(s || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const icsDate = (ms) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
function fold(line) {
  const out = [];
  let s = line;
  while (Buffer.byteLength(s, "utf8") > 74) {
    let n = 74;
    while (Buffer.byteLength(s.slice(0, n), "utf8") > 74) n--;
    out.push(s.slice(0, n));
    s = " " + s.slice(n);
  }
  out.push(s);
  return out.join("\r\n");
}
export function buildIcs({ uid, sequence = 0, method = "REQUEST", startMs, endMs, summary, description, location, organizer, attendee }) {
  const lines = [
    "BEGIN:VCALENDAR", "PRODID:-//Placid Rose Ward//Youth Interviews//EN", "VERSION:2.0", "CALSCALE:GREGORIAN", `METHOD:${method}`,
    "BEGIN:VEVENT",
    `UID:${uid}`, `SEQUENCE:${sequence}`, `DTSTAMP:${icsDate(Date.now())}`,
    `DTSTART:${icsDate(startMs)}`, `DTEND:${icsDate(endMs)}`,
    `SUMMARY:${icsEsc(summary)}`,
    description ? `DESCRIPTION:${icsEsc(description)}` : null,
    location ? `LOCATION:${icsEsc(location)}` : null,
    organizer?.email ? `ORGANIZER;CN=${icsEsc(organizer.name || organizer.email)}:mailto:${organizer.email}` : null,
    attendee?.email ? `ATTENDEE;CN=${icsEsc(attendee.name || attendee.email)};ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;RSVP=FALSE:mailto:${attendee.email}` : null,
    `STATUS:${method === "CANCEL" ? "CANCELLED" : "CONFIRMED"}`,
    "BEGIN:VALARM", "TRIGGER:-PT1H", "ACTION:DISPLAY", "DESCRIPTION:Reminder", "END:VALARM",
    "END:VEVENT", "END:VCALENDAR",
  ].filter(Boolean);
  return lines.map(fold).join("\r\n") + "\r\n";
}

// ─── Spreadsheet import helpers ───────────────────────────────────────────────
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
// A cell that's a Date, "2025-05-25", "5/25/2025" or "25 May 2025" → ISO date.
export function cellToISO(v) {
  if (!v) return null;
  if (v instanceof Date) return isNaN(v) ? null : v.toISOString().slice(0, 10);
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (m) { const y = m[3].length === 2 ? 2000 + +m[3] : +m[3]; return `${y}-${String(m[1]).padStart(2, "0")}-${String(m[2]).padStart(2, "0")}`; }
  m = s.match(/^(\d{1,2})\s+([A-Za-z]{3,})\.?\s+(\d{4})$/);
  if (m && MONTHS[m[2].slice(0, 3).toLowerCase()]) {
    const mo = MONTHS[m[2].slice(0, 3).toLowerCase()];
    return `${m[3]}-${String(mo).padStart(2, "0")}-${String(m[1]).padStart(2, "0")}`;
  }
  return null;
}
// "Apr 2026", "Jun 2025 / 8-10" or a date → the last day of that month.
export function cellToMonthEnd(v) {
  if (!v) return null;
  if (v instanceof Date) return isNaN(v) ? null : endOfMonth(v.toISOString().slice(0, 10));
  const m = String(v).match(/([A-Za-z]{3,})\.?\s+(\d{4})/);
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()]) return endOfMonth(`${m[2]}-${String(MONTHS[m[1].slice(0, 3).toLowerCase()]).padStart(2, "0")}-01`);
  const iso = cellToISO(v);
  return iso ? endOfMonth(iso) : null;
}
// Highlight colours used in the ward's youth spreadsheet.
export function fillMeaning(argb) {
  const c = String(argb || "").toUpperCase().slice(-6);
  if (!c) return null;
  if (c === "FFFF00") return "inactive";
  if (["DAEEF3", "DBE5F1", "BDD7EE", "DDEBF7", "C5D9F1", "B7DEE8"].includes(c)) return "male";
  if (["FFC6C6", "E5B8B7", "F2DCDB", "FCE4D6", "FFCCCC", "F4CCCC"].includes(c)) return "female";
  return null;
}
