// ─── Sacrament Program: pure logic ────────────────────────────────────────────
// Shared by the browser and the server. A regular Sunday's program comes from
// its row in the Google Sheet. A custom program (Christmas, Easter, Primary...)
// is an ordered list of items saved in the app, and replaces the sheet's
// speaker columns for that one Sunday. No database or network calls here.
import { parseSheetDate } from "./prayerList.js";

export const WARD = "Placid Rose Ward";
export const STAKE = "Herriman Utah South Stake";

export const ITEM_TYPES = {
  speaker:   { label: "Speaker",             nameHint: "Speaker's name",       detailHint: "Topic (optional)" },
  music:     { label: "Musical Number",      nameHint: "Who is performing",    detailHint: "Song title" },
  hymn:      { label: "Congregational Hymn", nameHint: "Hymn number and name", detailHint: "Note (optional)" },
  testimony: { label: "Testimony",           nameHint: "Who is sharing",       detailHint: "Note (optional)" },
  other:     { label: "Other",               nameHint: "What it is",           detailHint: "Details (optional)" },
};

// Details that can be changed for one Sunday. `col` is the sheet column.
export const OVERRIDE_FIELDS = [
  { key: "presiding",     label: "Presiding",      col: "Presiding" },
  { key: "conducting",    label: "Conducting",     col: "Conducting" },
  { key: "organist",      label: "Organist",       col: "Organ" },
  { key: "choirDirector", label: "Choir Director", col: "Conducting Music" },
  { key: "openingHymn",   label: "Opening Hymn",   col: "Opening Hymn", hymn: true },
  { key: "sacramentHymn", label: "Sacrament Hymn", col: "Sacrament Hymn", hymn: true },
  { key: "closingHymn",   label: "Closing Hymn",   col: "Closing Hymn", hymn: true },
];
export const HIDEABLE_SECTIONS = { music: "Music", announcements: "Announcements", business: "Ward Business", sacrament: "Sacrament" };

const seq = (...types) => types.map(type => ({ type, name: "", detail: "" }));
export const TEMPLATES = {
  christmas: { label: "Christmas", title: "Christmas Program", items: seq("speaker", "music", "speaker", "speaker", "music", "speaker", "hymn", "speaker", "music", "speaker") },
  easter:    { label: "Easter",    title: "Easter Program",    items: seq("speaker", "music", "speaker", "music", "speaker") },
  primary:   { label: "Primary",   title: "Primary Program",   items: [{ type: "other", name: "Primary Presentation", detail: "Children of the ward" }] },
  blank:     { label: "Blank",     title: "",                  items: [] },
};

let counter = 0;
export const newItemId = () => `i${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
export const withIds = (items) => items.map(({ type, name, detail }) => ({ id: newItemId(), type, name: name || "", detail: detail || "" }));

// ─── Reading the sheet ────────────────────────────────────────────────────────
const isBlank = (v) => !String(v || "").trim() || /^n\/?a$/i.test(String(v).trim());
export const hymnDisplay = (v) => (isBlank(v) ? null : String(v).trim());
const SPEAKER_COLS = ["Speaker1", "Speaker2", "Speaker 3", "Speaker 4"];
// "N/A" as the first speaker only means there's no youth speaker, unless the
// row has no topic and no other speakers either.
export const isFastSunday = (row) => /\bfast\b/i.test(row["Topic"] || "")
  || (/^n\/?a$/i.test(row["Speaker1"] || "") && !(row["Topic"] || "").trim() && SPEAKER_COLS.slice(1).every(c => isBlank(row[c])));
// No sacrament meeting: stake or general conference.
export const isNoMeeting = (row) => /\b(stake|general) conf/i.test(row["Topic"] || "");

// "Asher Larsen- Christ's mission" → name + topic. A plain hyphen only counts
// as the separator when there's a space beside it, so "Mary Smith-Jones" stays
// whole.
const NO_SPEAKER = /^(n\/?a|no (youth )?speakers?)$/i;
export function parseNameTopic(v) {
  if (isBlank(v) || NO_SPEAKER.test(String(v).trim())) return null;
  const s = String(v).trim();
  if (/^https?:/i.test(s)) return { name: s, topic: null };
  const m = s.match(/^(.+?)(?:\s+[-–—:]+\s*|[-–—:]+\s+|[–—:]+)(.+)$/);
  return m ? { name: m[1].trim(), topic: m[2].trim() } : { name: s, topic: null };
}

export function itemsFromRow(row) {
  if (isFastSunday(row)) return [{ type: "testimony", name: "Sharing of Testimonies", detail: "" }];
  const sp = (col) => { const p = parseNameTopic(row[col]); return p && { type: "speaker", name: p.name, detail: p.topic || "" }; };
  const special = hymnDisplay(row["Special #/Rest Hymn"]);
  return [
    sp("Speaker1"), sp("Speaker2"),
    special && { type: /^#?\d/.test(special) ? "hymn" : "music", name: special, detail: "", fromSheet: true },
    sp("Speaker 3"), sp("Speaker 4"),
  ].filter(Boolean);
}

// Standard CSV, including quoted commas, quotes and line breaks.
export function parseCSVGrid(text) {
  const rows = [[]];
  let cur = "", quoted = false;
  const s = String(text).replace(/\r\n?/g, "\n");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c !== '"') cur += c;
      else if (s[i + 1] === '"') { cur += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") { rows[rows.length - 1].push(cur); cur = ""; }
    else if (c === "\n") { rows[rows.length - 1].push(cur); cur = ""; rows.push([]); }
    else cur += c;
  }
  rows[rows.length - 1].push(cur);
  return rows;
}

const cleanDateCell = (v) => String(v || "").replace(/[\u200b\u200c\u200d\ufeff]/g, "").replace(/\u00a0/g, " ").trim();
const isSunday = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay() === 0;

// The published sheet only says "4-Jan". The right year is the one in which
// those dates are Sundays.
export function inferSundayYear(cells, thisYear) {
  const score = (y) => cells.filter(c => { const d = parseSheetDate(cleanDateCell(c), y); return d && isSunday(d); }).length;
  return [thisYear, thisYear + 1, thisYear - 1].reduce((best, y) => (score(y) > score(best) ? y : best));
}

export const headerRowIndex = (values) => values.findIndex(r => r.some(c => /^(opening prayer|invocation)$/i.test(String(c || "").trim())));

// A meeting tab's grid → one object per Sunday, keyed by column heading.
export function rowsFromGrid(values, year) {
  const h = headerRowIndex(values);
  if (h < 0) return [];
  const header = values[h].map(c => String(c || "").trim());
  return values.slice(h + 1).map(r => {
    const sundayKey = parseSheetDate(cleanDateCell(r[0]), year);
    if (!sundayKey) return null;
    const row = {};
    header.forEach((name, i) => { if (name && !(name in row)) row[name] = String(r[i] ?? "").trim(); });
    return { ...row, sundayKey };
  }).filter(Boolean);
}

export const sundayRowIndex = (values, year, sundayKey) => values.findIndex((r, i) => i > headerRowIndex(values) && parseSheetDate(cleanDateCell(r[0]), year) === sundayKey);

// Where a Sunday's custom program goes in its tab: the "Custom Program" column,
// or the first unused column on the right if there isn't one yet.
export const CUSTOM_COLUMN = "Custom Program";
export function customCellPosition(values, year, sundayKey) {
  const h = headerRowIndex(values);
  if (h < 0) return null;
  const row = sundayRowIndex(values, year, sundayKey);
  if (row < 0) return null;
  const found = values[h].findIndex(c => String(c || "").trim().toLowerCase() === CUSTOM_COLUMN.toLowerCase());
  return { headerRow: h, row, col: found >= 0 ? found : Math.max(...values.map(r => r.length)), needsHeader: found < 0 };
}

// ─── Planner ──────────────────────────────────────────────────────────────────
// The table's columns, in the spreadsheet's order. Everything typed in the
// planner goes straight to that column in the sheet.
export const PLAN_FIELDS = [
  { key: "conducting", label: "Conducting", col: "Conducting", kind: "person" },
  { key: "presiding", label: "Presiding", col: "Presiding" },
  { key: "getting", label: "Getting Speakers", col: "Getting Speaker", kind: "person" },
  { key: "topic", label: "Topic", col: "Topic" },
  { key: "organ", label: "Organ", col: "Organ" },
  { key: "chorister", label: "Conducting Music", col: "Conducting Music" },
  { key: "prelude", label: "Prelude", col: "Prelude" },
  { key: "openingHymn", label: "Opening Hymn", col: "Opening Hymn" },
  { key: "openingPrayer", label: "Opening Prayer", col: "Opening Prayer" },
  { key: "sacramentHymn", label: "Sacrament Hymn", col: "Sacrament Hymn" },
  { key: "speaker1", label: "Speaker 1 (youth)", col: "Speaker1", kind: "speaker" },
  { key: "speaker2", label: "Speaker 2", col: "Speaker2", kind: "speaker" },
  { key: "special", label: "Special # / Rest Hymn", col: "Special #/Rest Hymn", kind: "slot" },
  { key: "speaker3", label: "Speaker 3", col: "Speaker 3", kind: "speaker" },
  { key: "speaker4", label: "Speaker 4", col: "Speaker 4", kind: "speaker" },
  { key: "closingHymn", label: "Closing Hymn", col: "Closing Hymn" },
  { key: "closingPrayer", label: "Benediction", col: "Benediction" },
];
export const PLAN_COLS = new Set(PLAN_FIELDS.map(f => f.col));
export const PROGRAM_COLS = PLAN_FIELDS.filter(f => f.kind === "speaker" || f.kind === "slot").map(f => f.col);

export const WEEK_TYPES = {
  regular: { label: "Regular" },
  fast: { label: "Fast Sunday", topic: "Fast Sunday" },
  highCouncil: { label: "High Council", topic: "High Council" },
  special: { label: "Special program" },
  stake: { label: "Stake Conference", topic: "Stake Conference" },
  general: { label: "General Conference", topic: "General Conference" },
};
export function weekType(row, hasProgram) {
  const t = row["Topic"] || "";
  if (hasProgram) return "special";
  if (/\bgeneral conf/i.test(t)) return "general";
  if (/\bstake conf/i.test(t)) return "stake";
  if (isFastSunday(row)) return "fast";
  if (/\bhigh council/i.test(t)) return "highCouncil";
  return "regular";
}

// Sheet changes that turn a Sunday into another type. The topic carries the
// type in the sheet, so the app and the sheet always agree.
export function typeChanges(row, type) {
  const topic = (row["Topic"] || "").trim();
  const from = weekType(row, false);
  const plain = from === "regular" ? topic : from === "highCouncil" ? topic.replace(/^high council\s*[-:]?\s*/i, "") : "";
  const out = {};
  if (type === "highCouncil") out["Topic"] = plain ? `High Council - ${plain}` : "High Council";
  else out["Topic"] = WEEK_TYPES[type].topic || plain;
  if (["fast", "stake", "general"].includes(type)) for (const c of PROGRAM_COLS) if ((row[c] || "").trim()) out[c] = "";
  return Object.entries(out).filter(([col, value]) => value !== (row[col] || "").trim()).map(([col, value]) => ({ col, value }));
}

const PLACEHOLDER = /^(tbd|tba|\?+)$/i;
export const splitSpeaker = (cell) => {
  const raw = String(cell || "").trim();
  if (NO_SPEAKER.test(raw)) return { name: raw, topic: "" };
  const p = parseNameTopic(raw);
  return p ? { name: PLACEHOLDER.test(p.name) ? "" : p.name, topic: p.topic || "" } : { name: "", topic: "" };
};
export const joinSpeaker = (name, topic) => {
  const n = name.trim(), t = topic.trim();
  return t ? `${n || "TBD"} - ${t}` : n;
};
export const isSlotOpen = (cell) => !splitSpeaker(cell).name;

// Which speakers a Sunday still needs from the ward. "N/A" for the youth
// speaker counts as settled; the High Council brings its own adult speakers.
export function openSlots(row, hasProgram) {
  const type = weekType(row, hasProgram);
  if (!["regular", "highCouncil"].includes(type) || /\bprogram\b/i.test(row["Topic"] || "")) return [];
  return [1, 2, 3].filter(n => (n === 1 || type === "regular") && isSlotOpen(row[SPEAKER_COLS[n - 1]]));
}

// "Bishop Cole", "Nate Cole" and "Brother Cole" are the same person.
const lastName = (v) => String(v || "").trim().toLowerCase().split(/\s+/).pop();
export const samePerson = (a, b) => !!lastName(a) && lastName(a) === lastName(b);

// The month's usual person: whoever has the most weeks (the earliest on a tie).
export function monthDefault(rows, col) {
  const seen = [];
  for (const r of rows) {
    const v = (r[col] || "").trim();
    if (isBlank(v)) continue;
    const hit = seen.find(x => samePerson(x.v, v));
    if (hit) hit.n++; else seen.push({ v, n: 1 });
  }
  return seen.reduce((best, x) => (x.n > (best?.n || 0) ? x : best), null)?.v || "";
}
export function groupMonths(rows) {
  const months = [];
  for (const r of rows) {
    const key = r.sundayKey.slice(0, 7);
    if (months[months.length - 1]?.key !== key) months.push({ key, rows: [] });
    months[months.length - 1].rows.push(r);
  }
  return months;
}
// Fill blank weeks by continuing the month-by-month rotation. Never replaces
// a name that's already there.
export function rotationChanges(rows, col, order, from) {
  if (!order.length) return [];
  const out = [];
  let prev = null;
  for (const m of groupMonths(rows)) {
    let who = monthDefault(m.rows, col);
    if (!who) {
      const i = order.findIndex(o => samePerson(o, prev));
      who = order[(i + 1) % order.length];
    }
    for (const r of m.rows) if (r.sundayKey >= from && !(r[col] || "").trim()) out.push({ sundayKey: r.sundayKey, col, value: who });
    prev = who;
  }
  return out;
}

// ─── Custom programs ──────────────────────────────────────────────────────────
const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
export function normalizeProgram(p) {
  const overrides = {};
  for (const { key } of OVERRIDE_FIELDS) { const v = text(p?.overrides?.[key], 200); if (v.trim()) overrides[key] = v; }
  return {
    title: text(p?.title, 120),
    items: (Array.isArray(p?.items) ? p.items : []).filter(i => i && typeof i === "object").slice(0, 60).map(i => ({
      id: text(i.id, 40) || newItemId(),
      type: Object.hasOwn(ITEM_TYPES, i.type) ? i.type : "other",
      name: text(i.name, 200), detail: text(i.detail, 300),
    })),
    overrides,
    hidden: Object.keys(HIDEABLE_SECTIONS).filter(k => Array.isArray(p?.hidden) && p.hidden.includes(k)),
  };
}

export const isEmptyItem = (i) => !i.name.trim() && !i.detail.trim();

const ORDINALS = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth", "Ninth", "Tenth"];
// Items as they appear on the program: blanks dropped, speakers numbered.
export function displayItems(items) {
  let n = 0;
  return items.filter(i => !isEmptyItem(i)).map(i => ({
    ...i,
    label: i.type === "speaker" ? `${ORDINALS[n++] || `${n}th`} Speaker`
      : i.fromSheet ? "Musical Number / Intermediate Hymn" : ITEM_TYPES[i.type].label,
  }));
}

// Everything the screen and the printout need for one Sunday. Order of
// precedence: custom program, then changes sent by GroupMe, then the sheet.
export function resolveProgram(row, edits, program) {
  const out = { custom: !!program, title: program?.title?.trim() || "Sacrament Meeting", hidden: program?.hidden || [], fast: !program && isFastSunday(row) };
  for (const f of OVERRIDE_FIELDS) {
    const sheet = f.hymn ? hymnDisplay(row[f.col]) || "" : row[f.col] || "";
    const groupMe = f.key === "conducting" ? (edits?.conducting || "").trim() : "";
    out[f.key] = program?.overrides?.[f.key]?.trim() || groupMe || sheet;
  }
  out.items = displayItems(program ? program.items : itemsFromRow(row));
  return out;
}

export function programToText(program) {
  const items = displayItems(program.items).map((i, n) =>
    `${n + 1}. ${ITEM_TYPES[i.type].label}: ${[i.name, i.detail].map(s => s.trim()).filter(Boolean).join(" - ")}`);
  const changes = OVERRIDE_FIELDS.filter(f => program.overrides?.[f.key]).map(f => `${f.label}: ${program.overrides[f.key].trim()}`);
  return [program.title.trim(), ...items, ...changes].filter(Boolean).join(" | ");
}

// Speakers in the shape the Prayer List uses for the sheet's speaker columns.
export const programSpeakers = (program) => program.items
  .filter(i => i.type === "speaker" && i.name.trim())
  .map((i, n) => ({ slot: n + 1, raw: [i.name, i.detail].map(s => s.trim()).filter(Boolean).join(" - ") }));

const HYMN_WORDS = /\b(hymn|congregation)/i;
const MUSIC_WORDS = /\b(choir|music|musical|solo|duet|trio|quartet|song|violin|piano|organ|cello|flute|guitar|harp|vocal|instrumental)/i;
function typeFromLabel(label) {
  if (HYMN_WORDS.test(label)) return "hymn";
  if (/\b(speaker|talk|address|remarks|message)/i.test(label)) return "speaker";
  if (/\btestimon/i.test(label)) return "testimony";
  return MUSIC_WORDS.test(label) ? "music" : null;
}
// One item per line, e.g. "Speaker: Ann Lee - Hope" or "Choir: O Holy Night".
export function parsePastedProgram(input) {
  return String(input || "").split("\n")
    .map(l => l.replace(/^\s*(?:[-*•·]+\s+|\d{1,2}[.)]\s+)/, "").trim()).filter(Boolean)
    .map(line => {
      const m = line.match(/^([^:]{1,60}):\s+(.+)$/);
      const labelType = m && typeFromLabel(m[1]);
      if (labelType) {
        const p = parseNameTopic(m[2]) || { name: m[2], topic: "" };
        // "Ward choir: O Holy Night" names the performer; "Musical number: ..." doesn't.
        const performer = labelType === "music" && !/^(special\s+)?(music(al)?(\s+(number|selection))?|song)(\s*#?\d+)?$/i.test(m[1].trim());
        if (performer) return { type: "music", name: m[1].trim(), detail: m[2].trim() };
        return { type: labelType, name: p.name, detail: p.topic || "" };
      }
      if (m) return { type: "other", name: m[1].trim(), detail: m[2].trim() };
      const p = parseNameTopic(line) || { name: line, topic: "" };
      const type = HYMN_WORDS.test(line) ? "hymn" : MUSIC_WORDS.test(p.name) ? "music" : /\btestimon/i.test(line) ? "testimony" : "speaker";
      return { type, name: p.name, detail: p.topic || "" };
    });
}

// ─── Dates and times ──────────────────────────────────────────────────────────
export function formatSunday(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
}
export function formatTime(hhmm) {
  const [h, m] = String(hhmm || "09:00").split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

// ─── Printing ─────────────────────────────────────────────────────────────────
const PRINT_CSS = `
  @import url('https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,400;0,500;0,600;1,400&family=EB+Garamond:ital,wght@0,400;0,500;1,400&display=swap');
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'EB Garamond', Georgia, serif; font-size: 14pt; color: #1a1814; background: white; width: 7.5in; margin: 0 auto; padding: 0.5in; }
  .prog-header { text-align: center; margin-bottom: 0.3in; border-bottom: 1.5pt solid #8B6914; padding-bottom: 0.18in; }
  .prog-ward { font-family: 'Cormorant Garamond', serif; font-size: 28pt; font-weight: 600; letter-spacing: 0.12em; text-transform: uppercase; color: #1a1814; }
  .prog-subtitle { font-size: 13pt; letter-spacing: 0.18em; text-transform: uppercase; color: #6B6760; margin-top: 2pt; }
  .prog-date { font-family: 'Cormorant Garamond', serif; font-size: 20pt; font-weight: 400; font-style: italic; color: #8B6914; margin-top: 6pt; }
  .prog-time { font-size: 12pt; color: #6B6760; letter-spacing: 0.1em; margin-top: 2pt; }
  hr { border: none; border-top: 0.5pt solid #D4CFC6; margin: 12pt 0; }
  .section-title { font-family: 'Cormorant Garamond', serif; font-size: 11pt; font-weight: 600; letter-spacing: 0.2em; text-transform: uppercase; color: #8B6914; margin-bottom: 6pt; }
  .line { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 4pt; gap: 8pt; }
  .line-label { color: #6B6760; font-size: 12pt; flex-shrink: 0; }
  .line-value { text-align: right; flex: 1; font-size: 14pt; }
  .line-value.hymn { font-style: italic; }
  .line-only { font-size: 14pt; margin-bottom: 4pt; }
  .announcement-list { margin: 0; padding-left: 16pt; list-style: none; }
  .announcement-list li { font-size: 14pt; margin-bottom: 6pt; position: relative; padding-left: 4pt; }
  .announcement-list li::before { content: "•"; position: absolute; left: -13pt; color: #8B6914; }
  .notice { font-style: italic; color: #6B6760; font-size: 13pt; margin-bottom: 4pt; padding-left: 4pt; }
  .new-member-intro { font-size: 13pt; font-style: italic; color: #4a4540; margin-bottom: 6pt; line-height: 1.5; }
  .new-member-outro { font-size: 13pt; font-style: italic; color: #4a4540; margin-top: 6pt; line-height: 1.5; }
  .speaker-block { margin-bottom: 10pt; }
  .speaker-order { font-size: 10pt; letter-spacing: 0.15em; text-transform: uppercase; color: #8B6914; margin-bottom: 2pt; }
  .speaker-name { font-size: 14pt; font-weight: 500; }
  .speaker-topic { font-size: 12pt; font-style: italic; color: #4a4540; margin-top: 2pt; }
  .compact { font-size: 13pt; }
  .compact .speaker-block { margin-bottom: 6pt; break-inside: avoid; }
  .compact .speaker-order { font-size: 9pt; margin-bottom: 0; }
  .compact .speaker-name { font-size: 13pt; }
  .compact .speaker-topic { font-size: 11.5pt; margin-top: 0; }
  .compact hr { margin: 8pt 0; }
  .fast-notice { text-align: center; font-family: 'Cormorant Garamond', serif; font-size: 18pt; font-style: italic; color: #8B6914; padding: 0.2in 0; }
  .paperwork-ref { font-size: 12pt; font-style: italic; color: #6B6760; margin-bottom: 4pt; }
  .prog-footer { margin-top: 0.25in; border-top: 1pt solid #D4CFC6; padding-top: 0.12in; text-align: center; font-size: 11pt; color: #9A9590; letter-spacing: 0.08em; }
  @media print { @page { margin: 0.5in; } body { padding: 0; } }
`;

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function toBusinessArray(v) {
  if (Array.isArray(v)) return v.filter(x => typeof x === "string");
  if (typeof v === "string" && v.trim()) return [v];
  return [];
}

export function buildPrintHTML(row, edits, program, meetingTime) {
  const r = resolveProgram(row, edits, program);
  const shown = (section) => !r.hidden.includes(section);
  const date = formatSunday(row.sundayKey);
  const announcements = (edits.announcements || []).filter(a => a?.trim());
  const newMembers = (edits.newMembers || []).filter(a => a?.trim());
  const releasings = (edits.releasings || []).filter(x => x?.name?.trim());
  const sustainings = (edits.sustainings || []).filter(x => x?.name?.trim());
  const otherBusiness = toBusinessArray(edits.otherBusiness).filter(x => x.trim());
  const hasWardBusiness = newMembers.length || releasings.length || sustainings.length || otherBusiness.length;

  const line = (label, value, hymn) =>
    value ? `<div class="line"><span class="line-label">${label}</span><span class="line-value${hymn ? " hymn" : ""}">${esc(value)}</span></div>` : "";
  const section = (title, content) => `<div class="section-title">${title}</div>${content}`;
  const notice = (t) => `<div class="notice">${t}</div>`;

  const sections = [section("Presiding &amp; Conducting", line("Presiding", r.presiding) + line("Conducting", r.conducting))];
  if (shown("music")) sections.push(section("Music", line("Organist", r.organist) + line("Choir Director", r.choirDirector)));
  if (shown("announcements") && announcements.length) {
    sections.push(section("Announcements", `<ul class="announcement-list">${announcements.map(a => `<li>${esc(a)}</li>`).join("")}</ul>`));
  }
  sections.push(section("Opening", line("Opening Hymn", r.openingHymn, true) + line("Opening Prayer", row["Opening Prayer"])));
  if (shown("business") && hasWardBusiness) {
    let b = "";
    if (newMembers.length) {
      b += `<div class="new-member-intro">We have received the records of the following new members in the ward and would invite them to stand and be recognized...</div>`;
      b += newMembers.map(m => line("New Member", m)).join("");
      b += `<div class="new-member-outro">All those who can join with me in welcoming these new members into our ward, please do so by the uplifted hand.</div>`;
    }
    if (releasings.length) b += `<div class="paperwork-ref">Releasings — see accompanying paperwork</div>`;
    if (sustainings.length) b += `<div class="paperwork-ref">Sustainings — see accompanying paperwork</div>`;
    b += otherBusiness.map(x => `<div class="line-only">${esc(x)}</div>`).join("");
    sections.push(section("Ward Business", b));
  }
  if (shown("sacrament")) {
    sections.push(section("Sacrament", line("Sacrament Hymn", r.sacramentHymn, true)
      + notice("Sacrament to be administered to the congregation by the Aaronic Priesthood")
      + notice("Please reverence the sacrament and put away all distractions")));
  }
  sections.push(r.fast
    ? `<div class="fast-notice">Fast &amp; Testimony Meeting<br/>Sharing of Testimonies</div>`
    : section("Program", r.items.map(i => i.fromSheet
      ? `<div class="speaker-block"><div class="speaker-name" style="font-style:italic">${esc(i.name)}</div><div class="speaker-topic">${i.label}</div></div>`
      : `<div class="speaker-block"><div class="speaker-order">${i.label}</div>${i.name.trim() ? `<div class="speaker-name">${esc(i.name)}</div>` : ""}${i.detail.trim() ? `<div class="speaker-topic">${esc(i.detail)}</div>` : ""}</div>`).join("")));
  sections.push(section("Closing", line("Closing Hymn", r.closingHymn, true) + line("Closing Prayer", row["Benediction"])));

  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<title>${esc(r.title)} — ${date}</title>
<style>${PRINT_CSS}</style></head><body${r.items.length > 5 ? ' class="compact"' : ""}>
<div class="prog-header">
  <div class="prog-ward">${WARD}</div>
  <div class="prog-subtitle">${esc(r.title)}</div>
  <div class="prog-date">${date}</div>
  <div class="prog-time">${formatTime(meetingTime)}</div>
</div>
${sections.join("<hr/>")}
<div class="prog-footer">The Church of Jesus Christ of Latter-day Saints &nbsp;·&nbsp; ${WARD} &nbsp;·&nbsp; ${STAKE}</div>
</body></html>`;
}
