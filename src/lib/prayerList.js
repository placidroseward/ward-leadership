// ─── Prayer List: pure logic ──────────────────────────────────────────────────
// Name parsing/matching, the church member-directory PDF parser, eligibility
// rules and the weekly prayer-suggestion engine. No database or Google calls
// live here, so everything in this file can be tested in isolation.

// ─── Dates ────────────────────────────────────────────────────────────────────
const MONTHS = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
const MONTH_LABELS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

// Today's date (YYYY-MM-DD) in the ward's time zone.
export function todayISO(tz = "America/Denver") {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

const pad = (n) => String(n).padStart(2, "0");
export function isoFromParts(y, m, d) { return `${y}-${pad(m)}-${pad(d)}`; }

// "2 Jun 1956" → "1956-06-02"
export function parseDirectoryDate(s) {
  const m = String(s || "").trim().match(/^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})$/);
  if (!m) return null;
  const mi = MONTHS.indexOf(m[2].toLowerCase());
  if (mi < 0) return null;
  return isoFromParts(+m[3], mi + 1, +m[1]);
}

// "1956-06-02" → "2 Jun 1956" (the church's D Mon YYYY format)
export function formatDisplayDate(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTH_LABELS[m - 1]} ${y}`;
}

// Parse a date cell from a "YYYY Sacrament Meeting" tab. The year comes from
// the tab name because the cells are usually just "4-Jan".
export function parseSheetDate(cell, year) {
  const s = String(cell || "").trim();
  if (!s) return null;
  let m = s.match(/^(\d{1,2})[-\s/]([A-Za-z]{3})[a-z]*\.?(?:[-\s/](\d{2,4}))?$/);   // 4-Jan, 4 Jan 2026
  if (m) {
    const mi = MONTHS.indexOf(m[2].toLowerCase());
    if (mi < 0) return null;
    const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : year;
    return isoFromParts(y, mi + 1, +m[1]);
  }
  m = s.match(/^([A-Za-z]{3})[a-z]*\.?[-\s/](\d{1,2})(?:,?\s*(\d{4}))?$/);           // Jan 4, Jan-4
  if (m) {
    const mi = MONTHS.indexOf(m[1].toLowerCase());
    if (mi < 0) return null;
    return isoFromParts(m[3] ? +m[3] : year, mi + 1, +m[2]);
  }
  m = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);                             // 1/4, 1/4/26
  if (m) {
    const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : year;
    return isoFromParts(y, +m[1], +m[2]);
  }
  return null;
}

export function daysBetween(fromISO, toISO) {
  if (!fromISO || !toISO) return null;
  return Math.round((Date.parse(toISO + "T00:00:00Z") - Date.parse(fromISO + "T00:00:00Z")) / 86400000);
}

export function addDays(iso, n) {
  const d = new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000);
  return d.toISOString().slice(0, 10);
}

// Next Sunday on or after the given date.
export function nextSunday(fromISO) {
  const dow = new Date(fromISO + "T00:00:00Z").getUTCDay();
  return addDays(fromISO, (7 - dow) % 7);
}

export function ageOn(birthISO, onISO) {
  if (!birthISO || !onISO) return null;
  const [by, bm, bd] = birthISO.split("-").map(Number);
  const [y, m, d] = onISO.split("-").map(Number);
  let age = y - by;
  if (m < bm || (m === bm && d < bd)) age--;
  return age;
}

// The date someone reaches a given age.
export function dateTurning(birthISO, age) {
  if (!birthISO) return null;
  const [by, bm, bd] = birthISO.split("-").map(Number);
  return isoFromParts(by + age, bm, bd);
}

// ─── Name handling ────────────────────────────────────────────────────────────
// Markers the church adds next to a name that are not part of the name itself.
const ANNOTATION_PHRASES = [
  [/not\s*baptized\b/gi, "Not Baptized"],
  [/\bunbaptized\b/gi, "Not Baptized"],
  [/out[\s-]*of[\s-]*unit\b/gi, "Out-of-Unit"],
  [/\bnon[\s-]*member\b/gi, "Non-member"],
  [/\bdeceased\b/gi, "Deceased"],
];
const ANNOTATION_SYMBOLS = /[*&#†‡§¶^~+✝✟•◆★☆]/g;

// Lowercase, strip accents/punctuation, collapse spaces. Hyphens become spaces
// so "Ariun-Erdene" also matches "Ariun Erdene".
export function normalizeName(s) {
  return String(s || "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function tidy(s) { return String(s || "").replace(/\s+/g, " ").trim(); }

// Parse a name exactly as the church directory shows it ("Last, First Middle").
export function parseChurchName(raw) {
  let s = tidy(raw);
  const annotations = [];
  const nicknames = [];

  for (const [re, label] of ANNOTATION_PHRASES) {
    if (re.test(s)) { annotations.push(label); s = s.replace(re, " "); }
  }
  // Parenthetical / bracketed text: a preferred name like "(Bob)" or a note.
  s = s.replace(/[([{]([^)\]}]*)[)\]}]/g, (_, inner) => {
    const t = tidy(inner);
    if (/^[A-Za-zÀ-ÿ'’-]+$/.test(t)) nicknames.push(t); else if (t) annotations.push(t);
    return " ";
  });
  if (ANNOTATION_SYMBOLS.test(s)) {
    const syms = s.match(ANNOTATION_SYMBOLS);
    annotations.push(...new Set(syms));
    s = s.replace(ANNOTATION_SYMBOLS, " ");
  }
  // A lone "X"/"x" token is a marker, not an initial.
  s = s.replace(/(^|[\s,])[xX](?=$|[\s,])/g, (m, pre) => { annotations.push("X"); return pre; });
  s = tidy(s).replace(/\s*,\s*/g, ", ").replace(/^,\s*|,\s*$/g, "");

  let lastName, givenNames, noComma = false;
  const ci = s.indexOf(",");
  if (ci >= 0) {
    lastName = tidy(s.slice(0, ci));
    givenNames = tidy(s.slice(ci + 1).replace(/,/g, " "));
  } else {
    // No comma (e.g. "Kori Leigh Kofoed"): treat it as First … Last.
    noComma = true;
    const parts = s.split(" ");
    lastName = parts.length > 1 ? parts.pop() : "";
    givenNames = parts.join(" ");
  }
  const givenParts = givenNames ? givenNames.split(" ") : [];
  const firstName = givenParts[0] || "";
  const middleNames = givenParts.slice(1);
  const displayName = lastName && givenNames ? `${lastName}, ${givenNames}` : (lastName || givenNames);

  return {
    raw: tidy(raw), displayName, lastName, givenNames, firstName, middleNames,
    fullName: tidy(`${firstName} ${lastName}`),   // First Last, as used in the meeting tabs
    nicknames, annotations: [...new Set(annotations)], noComma,
  };
}

// Strip titles, topics and filler from a name typed into a meeting tab.
// Speaker cells look like "Asher Larsen- Christ's divinity"; prayer cells are
// usually just "Cindy Denamur" but can be "Sister Guy" or "Bishop Banks".
const TITLE_RE = /^(bishop|brother|bro|sister|sis|elder|president|pres|dr|mr|mrs|ms)\.?\s+/i;
const FILLER_RE = /^(n\/?a|na|none|tbd|tba|\?+|-+|fast( sunday)?.*|testimony.*|general conference.*|stake conference.*|ward conference.*|high council.*|primary program.*|christmas program.*|no speakers?.*|musical number.*|youth speaker.*)$/i;

export function cleanSheetPersonName(cell, { isSpeaker = false } = {}) {
  let s = tidy(cell);
  if (!s) return null;
  // Topic separator: a dash/colon with a space on at least one side, so
  // hyphenated surnames like "Ariun-Erdene" survive.
  if (isSpeaker || /\s[-–—:]|[-–—:]\s/.test(s)) s = s.split(/\s+[-–—:]+\s*|\s*[-–—:]+\s+/)[0];
  s = s.replace(/\(.*?\)|\(.*$/g, " ").replace(/["“”].*$/, " ");
  s = tidy(s);
  if (!s || FILLER_RE.test(s)) return null;
  while (TITLE_RE.test(s)) s = s.replace(TITLE_RE, "");
  s = s.replace(ANNOTATION_SYMBOLS, " ");
  s = tidy(s);
  if (!s || FILLER_RE.test(s) || !/[a-z]/i.test(s)) return null;
  return s;
}

// All the "First Last" spellings a member could plausibly appear under.
// tier 1 = strong; tier 2 = goes-by-middle-name, weaker.
export function nameKeys(member) {
  const strong = new Set(), weak = new Set();
  const last = normalizeName(member.lastName);
  const lastParts = last.split(" ").filter(Boolean);
  const first = normalizeName(member.firstName);
  const given = normalizeName(member.givenNames);
  const add = (set, f, l) => { const k = tidy(`${f} ${l}`); if (f && l) set.add(k); };

  const lastVariants = new Set([last, lastParts.join(""), ...lastParts]);
  for (const l of lastVariants) {
    add(strong, first, l);
    add(strong, given, l);
    for (const nick of member.nicknames || []) add(strong, normalizeName(nick), l);
    for (const mid of member.middleNames || []) add(weak, normalizeName(mid), l);
  }
  for (const a of member.aliases || []) strong.add(normalizeName(a));
  return { strong, weak };
}

function levenshtein(a, b) {
  if (a === b) return 0;
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]; dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

// Build a reusable matcher over the member list. match("Dave Wells") returns
// { member, how } or { member: null, candidates } when it can't decide.
export function buildMatcher(members) {
  const strong = new Map(), weak = new Map();
  const push = (map, k, m) => { if (!map.has(k)) map.set(k, []); if (!map.get(k).includes(m)) map.get(k).push(m); };
  for (const m of members) {
    const { strong: s, weak: w } = nameKeys(m);
    s.forEach(k => push(strong, k, m));
    w.forEach(k => push(weak, k, m));
  }
  // Prefer people still in the directory when two share a key.
  const pick = (list) => {
    if (!list) return null;
    if (list.length === 1) return list[0];
    const active = list.filter(m => m.inDirectory !== false);
    return active.length === 1 ? active[0] : null;
  };

  return function match(rawName) {
    const n = normalizeName(rawName);
    if (!n) return { member: null, candidates: [] };
    let hit = pick(strong.get(n));
    if (hit) return { member: hit, how: "exact" };
    if (strong.get(n)?.length > 1) return { member: null, candidates: strong.get(n), ambiguous: true };
    hit = pick(weak.get(n));
    if (hit) return { member: hit, how: "middle-name" };

    // Fuzzy: same last name and a first name that's a nickname/prefix or a
    // typo away ("Dave"/"David", "Ballie"/"Baillie"), or a near-identical
    // full name ("Andersen"/"Anderson").
    const parts = n.split(" ");
    if (parts.length < 2) return { member: null, candidates: [] };
    const f = parts[0], l = parts.slice(1).join(" ");
    const scored = [];
    for (const m of members) {
      const mf = normalizeName(m.firstName);
      const mlParts = normalizeName(m.lastName).split(" ");
      const lastOk = mlParts.includes(l) || mlParts.join(" ") === l || mlParts.join("") === l.replace(/ /g, "");
      const lastDist = levenshtein(l, mlParts.join(" "));
      const firstDist = levenshtein(f, mf);
      const prefix = f.length >= 3 && mf.length >= 3 && (mf.startsWith(f) || f.startsWith(mf));
      let score = null;
      if (lastOk && prefix) score = 1;
      else if (lastOk && firstDist <= (f.length > 4 ? 2 : 1)) score = 1 + firstDist;
      else if (firstDist === 0 && lastDist <= (l.length > 5 ? 2 : 1)) score = 1.5 + lastDist;
      if (score !== null) scored.push({ m, score: score + (m.inDirectory === false ? 0.5 : 0) });
    }
    scored.sort((a, b) => a.score - b.score);
    if (scored.length === 1 || (scored.length > 1 && scored[0].score < scored[1].score)) {
      return { member: scored[0].m, how: "fuzzy" };
    }
    return { member: null, candidates: scored.slice(0, 5).map(s => s.m), ambiguous: scored.length > 1 };
  };
}

// Same person across two directory loads? Used when merging an upload.
export function directoryIdentity(p) {
  return `${normalizeName(p.lastName)}|${normalizeName(p.givenNames)}`;
}

// ─── Directory PDF parser ─────────────────────────────────────────────────────
// The church "Member List" export is a table: Name | Gender | Age | Birth Date
// | Phone Number | Email. Long names wrap onto a second line that sits above
// and/or below the rest of the row, so each record is anchored on its Age cell
// and every other cell joins the nearest anchor on the same page.
const COLUMN_HEADERS = [
  { key: "name", re: /^name$/i },
  { key: "gender", re: /^gender$/i },
  { key: "age", re: /^age$/i },
  { key: "birthDate", re: /^birth\s*date$/i },
  { key: "phone", re: /^phone(\s*number)?$/i },
  { key: "email", re: /^e-?mail$/i },
];

export async function parseDirectoryPdf(buffer) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await getDocument({ data: new Uint8Array(buffer), useSystemFonts: true, isEvalSupported: false }).promise;
  const records = [];
  const warnings = [];
  let unitName = "", reportDate = "", expectedCount = null;

  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const items = content.items
      .filter(it => it.str && it.str.trim())
      .map(it => ({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width || 0 }));

    // The last page ends with "Count: N" — use it to check nothing was missed.
    const countItem = items.find(i => /^\s*Count:\s*\d+\s*$/i.test(i.str));
    if (countItem) { expectedCount = Number(countItem.str.replace(/\D/g, "")); items.splice(items.indexOf(countItem), 1); }

    if (p === 1) {
      const unit = items.find(it => /\(\d{5,}\)\s*$/.test(it.str));
      if (unit) unitName = unit.str;
    }

    // Locate the header row on this page.
    const headers = {};
    for (const h of COLUMN_HEADERS) {
      const it = items.find(i => h.re.test(i.str));
      if (it) headers[h.key] = it;
    }
    if (!headers.name || !headers.age) {
      if (items.length) warnings.push(`Page ${p}: couldn't find the column headers, skipped.`);
      continue;
    }
    const headerY = headers.name.y;
    const cols = Object.entries(headers).map(([key, it]) => ({ key, x: it.x })).sort((a, b) => a.x - b.x);
    const colFor = (x) => {
      let c = cols[0];
      for (const col of cols) if (x >= col.x - 3) c = col;
      return c.key;
    };

    // Footer: anything on the line with the page number / copyright.
    const footer = items.find(i => /For Church Use Only|Intellectual Reserve/i.test(i.str));
    const footerY = footer ? footer.y + 4 : -Infinity;
    if (footer && !reportDate) {
      const d = items.find(i => Math.abs(i.y - footer.y) < 3 && /^\d{1,2}\s+[A-Za-z]{3}\s+\d{4}$/.test(i.str));
      if (d) reportDate = parseDirectoryDate(d.str) || "";
    }

    const body = items.filter(i => i.y < headerY - 2 && i.y > footerY);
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
      records.push({
        ...parsed,
        gender: gender === "M" || gender === "F" ? gender : "",
        directoryAge: Number(text("age")) || null,
        birthDate: parseDirectoryDate(text("birthDate")),
        phone: text("phone"),
        email: text("email"),
        page: p,
      });
      if (parsed.noComma) warnings.push(`"${parsed.raw}" has no comma; read it as first name "${parsed.givenNames}", last name "${parsed.lastName}".`);
      if (!parseDirectoryDate(text("birthDate")) && text("birthDate")) warnings.push(`Couldn't read the birth date for ${parsed.displayName} ("${text("birthDate")}").`);
    }
  }
  if (!records.length) warnings.push("No members were found. Is this the church 'Member List' PDF?");
  if (expectedCount !== null && expectedCount !== records.length) {
    warnings.push(`The PDF says it lists ${expectedCount} members but ${records.length} were read. Check the preview before saving.`);
  }
  return { records, warnings, unitName, reportDate, expectedCount };
}

// Join the text pieces of one cell: lines top-to-bottom, pieces left-to-right.
// PDF text often splits a word at an accented letter ("Elys" "é" "e"), so a
// space is only added where there's a visible gap.
export function joinCell(parts) {
  const lines = [];
  for (const it of parts.slice().sort((u, v) => v.y - u.y || u.x - v.x)) {
    const line = lines.find(l => Math.abs(l.y - it.y) < 2);
    if (line) line.items.push(it); else lines.push({ y: it.y, items: [it] });
  }
  return lines.map(l => {
    l.items.sort((u, v) => u.x - v.x);
    let out = "", prevEnd = null;
    for (const it of l.items) {
      const gap = prevEnd === null ? 0 : it.x - prevEnd;
      out += (prevEnd !== null && gap > 1.2 ? " " : "") + it.str;
      prevEnd = it.x + it.w;
    }
    return out.trim();
  }).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}

// ─── Families ─────────────────────────────────────────────────────────────────
// The directory has no household data, so families are inferred: same last
// name, or a shared phone/email (kids are often listed with a parent's
// contact). A manual "family label" on a member overrides the inference.
export function buildFamilies(members) {
  const parent = new Map(members.map(m => [m.id, m.id]));
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
  const groups = new Map();
  const key = (k, m) => { if (!groups.has(k)) groups.set(k, []); groups.get(k).push(m.id); };
  const phoneDigits = (p) => String(p || "").replace(/\D/g, "").slice(-10);

  for (const m of members) {
    if (m.familyLabel) { key(`label:${normalizeName(m.familyLabel)}`, m); continue; }
    key(`last:${normalizeName(m.lastName)}`, m);
    const ph = phoneDigits(m.phone); if (ph.length >= 7) key(`phone:${ph}`, m);
    const em = String(m.email || "").trim().toLowerCase(); if (em) key(`email:${em}`, m);
  }
  for (const ids of groups.values()) for (let i = 1; i < ids.length; i++) union(ids[0], ids[i]);
  const familyOf = new Map();
  for (const m of members) familyOf.set(m.id, find(m.id));
  return familyOf;
}

// ─── Eligibility & suggestions ────────────────────────────────────────────────
export const DEFAULT_SETTINGS = {
  minAge: 15,              // youngest age you'll ask
  adultAge: 18,            // under this counts as a kid
  kidsClosingOnly: true,   // kids only get the closing prayer
  reminderDays: 14,        // directory refresh reminder
};

// Reasons someone is never suggested (independent of the week).
export function standingExclusions(m, { today, settings, bishopricIds }) {
  const reasons = [];
  const age = ageOn(m.birthDate, today) ?? m.directoryAge;
  if (m.unable) reasons.push("Unable/Unwilling");
  // Deferred (e.g. serving a mission): skipped until the date, then back in.
  if (m.deferredUntil && m.deferredUntil > today) reasons.push(`Deferred until ${formatDisplayDate(m.deferredUntil)}`);
  if (m.inDirectory === false) reasons.push("Not in directory");
  if (age !== null && age !== undefined && age < settings.minAge) reasons.push(`Under ${settings.minAge}`);
  if (bishopricIds?.has(m.id)) reasons.push("Bishopric");
  return reasons;
}

// Summary used by both the table and the engine.
export function memberStatus(m, ctx) {
  const { today, settings } = ctx;
  const age = ageOn(m.birthDate, today) ?? m.directoryAge ?? null;
  const history = (m.prayerHistory || []).slice().sort((a, b) => a.date.localeCompare(b.date));
  const past = history.filter(h => h.date <= today);
  const upcoming = history.filter(h => h.date > today);
  const lastPrayed = past.length ? past[past.length - 1].date : null;
  const exclusions = standingExclusions(m, ctx);
  // When did this person first become someone you could ask? Used to float
  // brand-new move-ins and newly-old-enough youth to the top.
  const turnedMin = dateTurning(m.birthDate, settings.minAge);
  // Only count addedAt for people who arrived in a later directory upload, not
  // the very first load (when everyone is "new").
  const addedOn = m.addedFromDirectory ? m.addedAt?.slice(0, 10) : null;
  const eligibleSince = [addedOn, turnedMin].filter(Boolean).sort().pop() || null;
  return {
    age, lastPrayed,
    lastRole: past.length ? past[past.length - 1].role : null,
    daysSince: lastPrayed ? daysBetween(lastPrayed, today) : null,
    scheduled: upcoming[0] || null,
    timesPrayed: past.length,
    exclusions,
    doNotSelect: exclusions.length > 0,
    eligibleSince,
    isKid: age !== null && age < settings.adultAge,
  };
}

// Suggest people to ask for one Sunday.
//   members:      all prayer-list members
//   meeting:      that Sunday's row from the sheet (may be null)
//                 { opening, closing, speakers:[{slot, name, memberId}] , openingId, closingId }
//   declines:     Set of member ids declined for that Sunday
export function suggestPrayers({ members, meeting, sunday, today, settings = DEFAULT_SETTINGS, bishopricIds = new Set(), declines = new Set() }) {
  const ctx = { today, settings, bishopricIds };
  const familyOf = buildFamilies(members);
  const byId = new Map(members.map(m => [m.id, m]));
  const status = new Map(members.map(m => [m.id, memberStatus(m, ctx)]));
  const speakerIds = new Set((meeting?.speakers || []).map(s => s.memberId).filter(Boolean));
  const filled = { opening: meeting?.openingId || null, closing: meeting?.closingId || null };
  const filledText = { opening: meeting?.opening || "", closing: meeting?.closing || "" };

  // Week-specific exclusions on top of the standing ones.
  const weekReasons = (m) => {
    const r = [...status.get(m.id).exclusions];
    if (speakerIds.has(m.id)) r.push("Speaking this week");
    if (declines.has(m.id)) r.push("Declined this week");
    const sch = status.get(m.id).scheduled;
    if (sch && sch.date !== sunday) r.push(`Already scheduled ${formatDisplayDate(sch.date)}`);
    if (filled.opening === m.id || filled.closing === m.id) r.push("Already praying this week");
    return r;
  };
  const eligible = members.filter(m => weekReasons(m).length === 0);

  // Ranking: never-prayed first (newest arrivals / newly-old-enough first),
  // then everyone else from longest since they last prayed.
  const rankKey = (m) => {
    const s = status.get(m.id);
    if (!s.lastPrayed) return `0|${invertDate(s.eligibleSince)}|${m.lastName}`;
    return `1|${s.lastPrayed}|${m.lastName}`;
  };
  eligible.sort((a, b) => rankKey(a).localeCompare(rankKey(b)));
  const rank = new Map(eligible.map((m, i) => [m.id, i]));

  const describe = (m, why) => {
    const s = status.get(m.id);
    let reason = why;
    if (!reason) {
      if (!s.lastPrayed) {
        const added = m.addedAt?.slice(0, 10);
        const turned = dateTurning(m.birthDate, settings.minAge);
        if (added && m.addedFromDirectory && daysBetween(added, today) <= 120) reason = `New to the list ${formatDisplayDate(added)}; has never prayed`;
        else if (turned && turned <= today && daysBetween(turned, today) <= 365) reason = `Turned ${settings.minAge} on ${formatDisplayDate(turned)}; has never prayed`;
        else reason = "Has never prayed in sacrament meeting";
      } else reason = `Last prayed ${s.daysSince} days ago (${formatDisplayDate(s.lastPrayed)})`;
    }
    return {
      id: m.id, name: m.displayName, fullName: m.fullName, gender: m.gender, age: s.age,
      phone: m.phone, email: m.email, lastPrayed: s.lastPrayed, daysSince: s.daysSince,
      isKid: s.isKid, reason,
    };
  };

  const canOpen = (m) => !(settings.kidsClosingOnly && status.get(m.id).isKid);
  const familyMembers = (m) => eligible.filter(o => o.id !== m.id && familyOf.get(o.id) === familyOf.get(m.id));

  // Best partner from the same family for an anchor.
  function familyPartner(anchor, slotNeeded) {
    const sa = status.get(anchor.id);
    const opts = familyMembers(anchor).filter(o => slotNeeded !== "opening" || canOpen(o));
    const score = (o) => {
      const so = status.get(o.id);
      let s = rank.get(o.id) / 1000;
      if (!sa.isKid && !so.isKid && o.gender && anchor.gender && o.gender !== anchor.gender
          && Math.abs((so.age ?? 0) - (sa.age ?? 0)) <= 15) s -= 3;          // spouse
      else if (!sa.isKid && so.isKid) s -= 2;                                 // their kid
      else if (sa.isKid && !so.isKid && (so.age ?? 0) >= (sa.age ?? 0) + 16) s -= 3; // kid's parent
      return s;
    };
    return opts.sort((a, b) => score(a) - score(b))[0] || null;
  }

  // Put two people into opening/closing respecting the kids rule.
  function assign(a, b) {
    if (!b) return canOpen(a) ? { opening: a, closing: null } : { opening: null, closing: a };
    if (!canOpen(a) && canOpen(b)) return { opening: b, closing: a };
    if (!canOpen(b)) return { opening: canOpen(a) ? a : null, closing: b };
    return { opening: a, closing: b };
  }

  const pairs = [];
  const seenPair = new Set();
  const addPair = (p, reason, tag) => {
    const opening = filled.opening ? null : p.opening;
    const closing = filled.closing ? null : p.closing;
    if (!opening && !closing) return;
    const k = [opening?.id || "", closing?.id || ""].sort().join("|");
    if (seenPair.has(k)) return;
    seenPair.add(k);
    pairs.push({
      tag, reason,
      opening: opening ? describe(opening, p.openingWhy) : null,
      closing: closing ? describe(closing, p.closingWhy) : null,
    });
  };

  // 1) Parents of a youth/young-adult child giving the 2nd or 3rd talk.
  for (const sp of meeting?.speakers || []) {
    if (!(sp.slot === 2 || sp.slot === 3) || !sp.memberId) continue;
    const child = byId.get(sp.memberId);
    if (!child) continue;
    const childAge = status.get(child.id).age;
    if (childAge === null || childAge > 30) continue;
    const parents = members.filter(o => o.id !== child.id && familyOf.get(o.id) === familyOf.get(child.id)
      && (status.get(o.id).age ?? 0) >= childAge + 16);
    // Youngest qualifying adults are the parents (not grandparents).
    parents.sort((a, b) => (status.get(a.id).age ?? 0) - (status.get(b.id).age ?? 0));
    const dad = parents.find(o => o.gender === "M");
    const mom = parents.find(o => o.gender === "F");
    const picked = [dad, mom].filter(Boolean).filter(o => weekReasons(o).length === 0);
    if (!picked.length) continue;
    const why = `Parent of ${child.fullName}, who is giving talk #${sp.slot}`;
    const p = assign(picked[0], picked[1] || null);
    if (!picked[1]) {
      // Only one parent available: fill the other slot normally.
      const slot = p.opening ? "closing" : "opening";
      const other = eligible.find(o => o.id !== picked[0].id && (slot !== "opening" || canOpen(o)));
      if (other) p[slot] = other;
    }
    p.openingWhy = picked.includes(p.opening) ? why : undefined;
    p.closingWhy = picked.includes(p.closing) ? why : undefined;
    addPair(p, why, "speaker-parents");
  }

  // 2) Top-ranked people, paired with someone from their own family.
  for (const anchor of eligible) {
    if (pairs.length >= 4) break;
    const partner = familyPartner(anchor);
    if (!partner) continue;
    addPair(assign(anchor, partner), `Same family: ${anchor.lastName}`, "family");
  }

  // 3) Plain top two, no family tie (fallback).
  const openers = eligible.filter(canOpen);
  const first = openers[0];
  const second = first ? eligible.find(m => m.id !== first.id) : null;
  if (first) addPair({ opening: first, closing: second }, "Longest waiting", "top");

  const exclusionCounts = {};
  for (const m of members) for (const r of weekReasons(m)) {
    const k = r.startsWith("Already scheduled") ? "Already scheduled" : r.startsWith("Deferred") ? "Deferred" : r;
    exclusionCounts[k] = (exclusionCounts[k] || 0) + 1;
  }

  return {
    sunday,
    filled: {
      opening: filled.opening ? describe(byId.get(filled.opening), "Already in the program") : (filledText.opening ? { name: filledText.opening, unmatched: true } : null),
      closing: filled.closing ? describe(byId.get(filled.closing), "Already in the program") : (filledText.closing ? { name: filledText.closing, unmatched: true } : null),
    },
    speakers: (meeting?.speakers || []).map(s => ({ slot: s.slot, raw: s.raw, name: s.memberId ? byId.get(s.memberId)?.fullName : s.name, matched: !!s.memberId })),
    pairs,
    openingCandidates: openers.slice(0, 15).map(m => describe(m)),
    closingCandidates: eligible.slice(0, 15).map(m => describe(m)),
    eligibleCount: eligible.length,
    exclusionCounts,
  };
}

function invertDate(iso) {
  // Sort helper: newer dates first within the never-prayed group.
  if (!iso) return "9";
  return String(99999999 - Number(iso.replace(/-/g, ""))).padStart(8, "0");
}
