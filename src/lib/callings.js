// ─── Member Callings: pure logic ──────────────────────────────────────────────
// PDF parsing for the church "Members with Callings" and "Members without
// Callings" reports, merge rules for re-uploads, the "not set apart yet"
// rule, and name matching for set-apart messages from the Bishopric GroupMe.
// No database or network calls live here.
import { parseChurchName, parseDirectoryDate, normalizeName, buildMatcher, joinCell, ageOn, daysBetween, todayISO, isoFromParts } from "./prayerList.js";

export const SET_APART_GRACE_DAYS = 14;

// ─── Dates ────────────────────────────────────────────────────────────────────
// The church reports use "2 Jun 2024"; accept "6/2/2024" and "2024-06-02" too.
export function parseReportDate(s) {
  const t = String(s || "").trim();
  if (!t) return null;
  const d = parseDirectoryDate(t);
  if (d) return d;
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return isoFromParts(+m[1], +m[2], +m[3]);
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (m) return isoFromParts(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[1], +m[2]);
  // "December 5, 2026" (the report footer)
  m = t.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m) {
    const mi = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"].indexOf(m[1].toLowerCase());
    if (mi >= 0) return isoFromParts(+m[3], mi + 1, +m[2]);
  }
  return null;
}

// ─── PDF parsing ──────────────────────────────────────────────────────────────
// Both reports are tables with one row per person (or per calling). Each row is
// anchored on its Age cell, and every other piece of text joins the nearest
// anchor on the same page, the same way the Prayer List's directory parser
// works. Headers are matched loosely because column titles can wrap.
const HEADERS = {
  name: /^name$/i,
  gender: /^gender$/i,
  age: /^age$/i,
  birthDate: /^birth(\s*date)?$/i,
  phone: /^phone(\s*number)?$/i,
  email: /^e-?mail(\s*address)?$/i,
  organization: /^(organi[sz]ations?|org(\.|anization)?)$/i,
  calling: /^(callings?|positions?)$/i,
  sustained: /^(date\s*)?sustained$/i,
  setApart: /^set(\s*apart)?$/i,
};

// Any mark in the Set Apart column (a tick, "Yes", a date) means set apart.
const NO_RE = /^(no|n|false|-|–|—|0)$/i;

export async function parseCallingsPdf(buffer, kind) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await getDocument({ data: new Uint8Array(buffer), useSystemFonts: true, isEvalSupported: false }).promise;
  const rows = [];
  const warnings = [];
  let unitName = "", reportDate = "", title = "", expectedCount = null;
  let sawCallingColumns = false;

  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const items = content.items
      .filter(it => it.str && it.str.trim())
      .map(it => ({ str: it.str.trim(), x: it.transform[4], y: it.transform[5], w: it.width || 0 }));

    const countItem = items.find(i => /^\s*Count:\s*\d+\s*$/i.test(i.str));
    if (countItem) { expectedCount = (expectedCount || 0) + Number(countItem.str.replace(/\D/g, "")); items.splice(items.indexOf(countItem), 1); }

    if (p === 1) {
      const unit = items.find(it => /\(\d{5,}\)\s*$/.test(it.str));
      if (unit) unitName = unit.str;
      const t = items.find(it => /members?\s+(with|without)\s+callings?/i.test(it.str));
      if (t) title = t.str;
    }

    // Header row: the "Name" cell, plus any header text on (about) the same line.
    const nameHeader = items.find(i => HEADERS.name.test(i.str));
    if (!nameHeader) {
      if (items.length) warnings.push(`Page ${p}: couldn't find the column headers, skipped.`);
      continue;
    }
    const headerBand = items.filter(i => Math.abs(i.y - nameHeader.y) < 14);
    const headers = {};
    for (const [key, re] of Object.entries(HEADERS)) {
      const it = headerBand.find(i => re.test(i.str));
      if (it) headers[key] = it;
    }
    if (!headers.age) { warnings.push(`Page ${p}: no Age column found, skipped.`); continue; }
    if (headers.calling || headers.sustained) sawCallingColumns = true;
    const headerLow = Math.min(...Object.values(headers).map(h => h.y));
    const cols = Object.entries(headers).map(([key, it]) => ({ key, x: it.x })).sort((a, b) => a.x - b.x);
    const colFor = (x) => {
      let c = cols[0];
      for (const col of cols) if (x >= col.x - 3) c = col;
      return c.key;
    };

    const footer = items.find(i => /For Church Use Only|Intellectual Reserve/i.test(i.str));
    const footerY = footer ? footer.y + 4 : -Infinity;
    if (footer && !reportDate) {
      const d = items.find(i => Math.abs(i.y - footer.y) < 3 && parseReportDate(i.str));
      if (d) reportDate = parseReportDate(d.str);
    }

    const body = items.filter(i => i.y < headerLow - 2 && i.y > footerY && !headerBand.includes(i));
    const anchors = body.filter(i => colFor(i.x) === "age" && /^\d{1,3}$/.test(i.str))
      .map(a => ({ y: a.y, cells: { age: [a] } }));
    if (!anchors.length) continue;

    for (const it of body) {
      const key = colFor(it.x);
      if (key === "age" && anchors.some(a => a.cells.age[0] === it)) continue;
      let best = anchors[0], bestD = Infinity;
      for (const a of anchors) {
        const d = Math.abs(a.y - it.y);
        if (d < bestD) { bestD = d; best = a; }
      }
      (best.cells[key] ||= []).push(it);
    }

    for (const a of anchors) {
      const text = (key) => joinCell(a.cells[key] || []);
      const rawName = text("name");
      if (!rawName) { warnings.push(`Page ${p}: a row with age ${text("age")} has no name, skipped.`); continue; }
      const parsed = parseChurchName(rawName);
      const gender = text("gender").toUpperCase().slice(0, 1);
      const sustainedRaw = text("sustained");
      const setApartRaw = text("setApart");
      const row = {
        ...parsed,
        gender: gender === "M" || gender === "F" ? gender : "",
        directoryAge: Number(text("age")) || null,
        birthDate: parseReportDate(text("birthDate")),
        phone: text("phone"),
        email: text("email"),
      };
      if (kind === "with") {
        Object.assign(row, {
          organization: text("organization"),
          calling: text("calling"),
          sustained: parseReportDate(sustainedRaw),
          setApart: !!setApartRaw && !NO_RE.test(setApartRaw),
        });
        if (sustainedRaw && !row.sustained) warnings.push(`Couldn't read the sustained date for ${parsed.displayName} ("${sustainedRaw}").`);
      }
      rows.push(row);
    }
  }

  if (!rows.length) warnings.push(`No members were found. Is this the church "Members ${kind === "with" ? "with" : "without"} Callings" PDF?`);
  if (kind === "with" && rows.length && !sawCallingColumns) warnings.push("This PDF has no Calling or Sustained column. Is it the Members with Callings report?");
  if (kind === "without" && sawCallingColumns) warnings.push("This PDF has a Calling column. Is it the Members without Callings report?");
  if (expectedCount !== null && expectedCount !== rows.length) {
    warnings.push(`The PDF says it lists ${expectedCount} but ${rows.length} rows were read. Check the preview before saving.`);
  }
  return { records: rows, warnings, unitName, reportDate, title, expectedCount };
}

// ─── Identity & merging ───────────────────────────────────────────────────────
export function personKey(r) {
  return `${normalizeName(r.lastName)}|${normalizeName(r.givenNames)}|${r.birthDate || ""}`;
}
export function callingKey(r) {
  // The sustained date is part of the key: the church can list the same
  // calling twice for one person (e.g. two classes), sustained on different days.
  return `${personKey(r)}|${normalizeName(r.organization)}|${normalizeName(r.calling)}|${r.sustained || ""}`;
}

const CONTACT_FIELDS = ["displayName", "lastName", "givenNames", "firstName", "middleNames", "nicknames", "fullName", "annotations", "gender", "directoryAge", "birthDate", "phone", "email"];
const pickContact = (r) => Object.fromEntries(CONTACT_FIELDS.map(k => [k, r[k] ?? null]));

// Merge a new "with callings" upload into what's saved. A calling keeps its id
// and any Set Apart tick made in the app; the PDF can turn Set Apart on but
// never off. Callings missing from the new PDF are dropped (released).
export function mergeWithCallings(existing, incoming, { newId, now }) {
  const byKey = new Map(existing.map(e => [e.key, e]));
  const seen = new Set();
  const out = [];
  let added = 0, kept = 0, newlySetApart = 0;
  for (const r of incoming) {
    const key = callingKey(r);
    if (seen.has(key)) continue;
    seen.add(key);
    const prev = byKey.get(key);
    const base = {
      ...pickContact(r),
      key,
      organization: r.organization || "",
      calling: r.calling || "",
      sustained: r.sustained || prev?.sustained || null,
    };
    if (prev) {
      kept++;
      const setApart = prev.setApart || r.setApart;
      if (!prev.setApart && r.setApart) newlySetApart++;
      out.push({
        ...prev, ...base, setApart,
        setApartSource: prev.setApart ? prev.setApartSource : (r.setApart ? "report" : null),
        setApartAt: prev.setApart ? prev.setApartAt : (r.setApart ? now : null),
      });
    } else {
      added++;
      out.push({
        id: newId(), ...base,
        setApart: !!r.setApart,
        setApartSource: r.setApart ? "report" : null,
        setApartAt: r.setApart ? now : null,
        setApartBy: null,
        addedAt: now,
      });
    }
  }
  const removed = existing.filter(e => !seen.has(e.key));
  return { list: out, summary: { total: out.length, added, kept, removed: removed.length, newlySetApart }, removed };
}

// Same idea for "without callings": Open to Being Called and Preferred
// Callings are kept for anyone still on the report.
export function mergeWithoutCallings(existing, incoming, { newId, now }) {
  const byKey = new Map(existing.map(e => [e.key, e]));
  const seen = new Set();
  const out = [];
  let added = 0, kept = 0;
  for (const r of incoming) {
    const key = personKey(r);
    if (seen.has(key)) continue;
    seen.add(key);
    const prev = byKey.get(key);
    if (prev) { kept++; out.push({ ...prev, ...pickContact(r), key }); }
    else {
      added++;
      out.push({ id: newId(), ...pickContact(r), key, openToCall: false, preferredCallings: "", addedAt: now });
    }
  }
  const removed = existing.filter(e => !seen.has(e.key));
  return { list: out, summary: { total: out.length, added, kept, removed: removed.length } };
}

// The callings reports have no phone column, so phone numbers come from the
// member directory uploaded for the Prayer List (same person = same birth
// date, first name and last name).
export function contactLookup(directory) {
  const key = (r) => `${r.birthDate || ""}|${normalizeName(r.firstName)}|${normalizeName(r.lastName)}`;
  const map = new Map();
  for (const m of directory || []) if (m.birthDate) map.set(key(m), m);
  return (r) => map.get(key(r)) || null;
}

// ─── Computed columns ─────────────────────────────────────────────────────────
export function daysInCalling(c, today = todayISO()) {
  return c.sustained ? Math.max(0, daysBetween(c.sustained, today)) : null;
}

// Sustained more than two weeks ago and still not set apart.
export function isOverdue(c, today = todayISO(), grace = SET_APART_GRACE_DAYS) {
  if (c.setApart || !c.sustained) return false;
  return daysBetween(c.sustained, today) > grace;
}

export function presentWith(c, today = todayISO()) {
  return {
    ...c,
    name: c.displayName,
    age: ageOn(c.birthDate, today) ?? c.directoryAge,
    daysInCalling: daysInCalling(c, today),
    overdue: isOverdue(c, today),
  };
}

export function presentWithout(m, today = todayISO()) {
  return { ...m, name: m.displayName, age: ageOn(m.birthDate, today) ?? m.directoryAge };
}

// ─── Set-apart messages ───────────────────────────────────────────────────────
// Quick gate before any AI call: does the message even mention setting apart?
export function mentionsSetApart(text) {
  return /\bset(ting)?\s*-?\s*apart\b/i.test(String(text || ""));
}

// Fallback when the AI isn't available: obvious "future" phrasing is not a
// report that it happened.
export function looksLikeCompletedSetApart(text) {
  const t = String(text || "").toLowerCase();
  if (!mentionsSetApart(t)) return false;
  if (/\?\s*$/.test(t)) return false;
  if (/\b(need(s)? to|needs? to be|will|going to|gonna|plan(ning)? to|schedul\w*|can we|could we|should|reminder|remind|not (yet|been)|hasn'?t|haven'?t|still needs?|waiting)\b/.test(t)) return false;
  return true;
}

const TITLE_WORDS = /^(brother|bro|sister|sis|elder|president|pres|bishop)\.?\s+/i;
const genderFromTitle = (s) => {
  const m = String(s || "").trim().match(TITLE_WORDS);
  if (!m) return null;
  const t = m[1].toLowerCase();
  return t.startsWith("sis") ? "F" : (t.startsWith("bro") || t === "elder") ? "M" : null;
};

// Match the names a message mentions to callings in the list. `names` are
// what the AI pulled out ("Sister Jones", "John Smith"); with no names, the
// whole text is scanned for anyone in the list who isn't set apart yet.
// Returns { matched: [callings], unmatched: [names], ambiguous: [{name, candidates}] }.
export function matchSetApartNames({ text, names, callings, callingHint }) {
  const pending = callings.filter(c => !c.setApart);
  const pool = pending.length ? pending : callings;
  const matched = new Map(), unmatched = [], ambiguous = [];

  const narrowByCalling = (list, hint) => {
    if (!hint || list.length < 2) return list;
    const h = normalizeName(hint);
    const hits = list.filter(c => normalizeName(c.calling).includes(h) || h.includes(normalizeName(c.calling)));
    return hits.length ? hits : list;
  };

  const lookup = (rawName, hint) => {
    const clean = String(rawName || "").replace(TITLE_WORDS, "").trim();
    if (!clean) return;
    const n = normalizeName(clean);
    const parts = n.split(" ");
    let hits = [];
    if (parts.length >= 2) {
      const m = buildMatcher(pool)(clean);
      if (m.member) hits = pool.filter(c => personKey(c) === personKey(m.member));
      else if (m.candidates?.length) hits = m.candidates;
    }
    if (!hits.length) {
      // "Sister Jones" / "Jones": last name only.
      const last = parts[parts.length - 1];
      hits = pool.filter(c => normalizeName(c.lastName).split(" ").includes(last));
      // "Jane": first name only, when unique.
      if (!hits.length && parts.length === 1) hits = pool.filter(c => normalizeName(c.firstName) === last || (c.nicknames || []).some(k => normalizeName(k) === last));
    }
    const g = genderFromTitle(rawName);
    if (g) hits = hits.filter(c => !c.gender || c.gender === g);
    hits = narrowByCalling(hits, hint);
    const people = new Set(hits.map(personKey));
    if (people.size === 1) hits.forEach(h => matched.set(h.id, h));
    else if (people.size > 1) ambiguous.push({ name: rawName, candidates: hits });
    else unmatched.push(rawName);
  };

  if (names && names.length) {
    for (const n of names) lookup(typeof n === "string" ? n : n.name, typeof n === "string" ? callingHint : n.calling);
  } else {
    const t = ` ${normalizeName(text)} `;
    for (const c of pool) {
      const full = normalizeName(`${c.firstName} ${c.lastName}`);
      const nick = (c.nicknames || []).map(k => normalizeName(`${k} ${c.lastName}`));
      if ([full, ...nick].some(k => k && t.includes(` ${k} `))) matched.set(c.id, c);
    }
    // "Sister Jones" / "Brother Smith" when nobody was named in full.
    if (!matched.size) {
      const re = /\b(brother|bro|sister|sis|elder)\.?\s+([a-z][a-z'-]+)/gi;
      let m;
      while ((m = re.exec(String(text || "")))) lookup(`${m[1]} ${m[2]}`);
    }
  }
  // A person with several pending callings gets all of them ticked unless the
  // message named the calling.
  return { matched: [...matched.values()], unmatched, ambiguous };
}
