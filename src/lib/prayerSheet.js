// ─── Prayer List ↔ Google Sheet ───────────────────────────────────────────────
// Reads the "YYYY Sacrament Meeting" tabs (prayers + speakers) and writes the
// app's Prayer List back to a tab. Uses the same service account as the Ward
// Calendar (GOOGLE_SERVICE_ACCOUNT_KEY); the spreadsheet must be shared with
// that service account's email as an Editor.
import { parseSheetDate, cleanSheetPersonName, formatDisplayDate } from "./prayerList.js";
import { rowsFromGrid, customCellPosition, CUSTOM_COLUMN } from "./sacramentProgram.js";

export const SPREADSHEET_ID = process.env.SACRAMENT_SHEET_ID || "1MhtUPBuSjRuQ6Y3qcEYqVsnGq5rSfR-coFsy5dGHzqs";
export const SHEET_URL = `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/edit`;

let cachedClient = null;
export function sheetsConfigured() {
  return !!process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
}
export function serviceAccountEmail() {
  try { return JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_KEY || "{}").client_email || null; } catch { return null; }
}

async function client() {
  if (cachedClient) return cachedClient;
  if (!sheetsConfigured()) throw new Error("GOOGLE_SERVICE_ACCOUNT_KEY is not set");
  const { google } = await import("googleapis");
  const key = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_KEY);
  const auth = new google.auth.GoogleAuth({ credentials: key, scopes: ["https://www.googleapis.com/auth/spreadsheets"] });
  cachedClient = google.sheets({ version: "v4", auth });
  return cachedClient;
}

// Friendlier errors for the most common setup problem.
function explain(err) {
  const msg = err?.errors?.[0]?.message || err?.message || String(err);
  if (/permission|403|does not have/i.test(msg)) {
    return new Error(`The app can't open the sheet. Share it with ${serviceAccountEmail() || "the service account"} as an Editor. (${msg})`);
  }
  return new Error(msg);
}

const quote = (title) => `'${title.replace(/'/g, "''")}'`;
const MEETING_TAB_RE = /^\s*(\d{4})\s+Sacrament\s+(Meeting|Mtg)\b/i;

export async function listTabs() {
  const sheets = await client();
  try {
    const { data } = await sheets.spreadsheets.get({ spreadsheetId: SPREADSHEET_ID, fields: "sheets.properties(title,sheetId,gridProperties.columnCount)" });
    return data.sheets.map(s => s.properties);
  } catch (err) { throw explain(err); }
}

export function meetingTabName(year, tabs) {
  const hit = tabs.find(t => { const m = t.title.match(MEETING_TAB_RE); return m && +m[1] === year; });
  return hit ? hit.title : null;
}

function colLetter(i) {
  let s = ""; i += 1;
  while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); }
  return s;
}

// Parse one meeting tab's grid into Sunday rows.
export function parseMeetingGrid(values, { title, year }) {
  const headerIdx = values.findIndex(r => r.some(c => /^(opening prayer|invocation)$/i.test(String(c).trim())));
  if (headerIdx < 0) return { rows: [], warning: `${title}: no "Opening Prayer" column found` };
  const header = values[headerIdx].map(c => String(c || "").trim());
  const find = (re) => header.findIndex(h => re.test(h));
  const openIdx = find(/^(opening prayer|invocation)$/i);
  const closeIdx = find(/^(benediction|closing prayer)$/i);
  const speakerCols = header
    .map((h, i) => ({ i, m: h.match(/^speaker\s*(\d)/i) }))
    .filter(x => x.m)
    .map(x => ({ i: x.i, slot: +x.m[1] }));

  const rows = [];
  for (let r = headerIdx + 1; r < values.length; r++) {
    const row = values[r] || [];
    const date = parseSheetDate(row[0], year);
    if (!date) continue;
    const cell = (i) => (i >= 0 ? String(row[i] || "").trim() : "");
    rows.push({
      tab: title, year, rowNumber: r + 1, date,
      opening: cell(openIdx), closing: cell(closeIdx),
      openingCell: openIdx >= 0 ? `${quote(title)}!${colLetter(openIdx)}${r + 1}` : null,
      closingCell: closeIdx >= 0 ? `${quote(title)}!${colLetter(closeIdx)}${r + 1}` : null,
      speakers: speakerCols.map(s => ({ slot: s.slot, raw: cell(s.i), name: cleanSheetPersonName(cell(s.i), { isSpeaker: true }) })).filter(s => s.raw),
    });
  }
  return { rows };
}

// Read every "YYYY Sacrament Meeting/Mtg" tab.
export async function readMeetings() {
  const sheets = await client();
  const tabs = await listTabs();
  const meetingTabs = tabs
    .map(t => ({ ...t, m: t.title.match(MEETING_TAB_RE) }))
    .filter(t => t.m)
    .map(t => ({ title: t.title, year: +t.m[1] }));
  if (!meetingTabs.length) return { rows: [], warnings: ["No 'YYYY Sacrament Meeting' tabs found"] };

  let data;
  try {
    ({ data } = await sheets.spreadsheets.values.batchGet({
      spreadsheetId: SPREADSHEET_ID,
      ranges: meetingTabs.map(t => `${quote(t.title)}!A1:AD200`),
      valueRenderOption: "FORMATTED_VALUE",
    }));
  } catch (err) { throw explain(err); }

  const rows = [], warnings = [];
  data.valueRanges.forEach((vr, i) => {
    const { rows: r, warning } = parseMeetingGrid(vr.values || [], meetingTabs[i]);
    rows.push(...r);
    if (warning) warnings.push(warning);
  });
  rows.sort((a, b) => a.date.localeCompare(b.date));
  return { rows, warnings, tabs: meetingTabs.map(t => t.title) };
}

// Read the existing hand-kept Prayer List tab (one-time import of Unable marks).
export async function readLegacyPrayerList(tabName = "Prayer List") {
  const sheets = await client();
  try {
    const { data } = await sheets.spreadsheets.values.get({ spreadsheetId: SPREADSHEET_ID, range: `${quote(tabName)}!A1:I1000` });
    const values = data.values || [];
    const header = (values[0] || []).map(h => String(h).trim().toLowerCase());
    const idx = (re) => header.findIndex(h => re.test(h));
    const c = { name: idx(/^name$/), gender: idx(/^gender$/), birth: idx(/^birth/), phone: idx(/^phone/), email: idx(/^e-?mail/), unable: idx(/^unable/) };
    return values.slice(1)
      .filter(r => r[c.name])
      .map(r => ({
        name: String(r[c.name]).trim(),
        gender: c.gender >= 0 ? String(r[c.gender] || "").trim() : "",
        birthDate: c.birth >= 0 ? String(r[c.birth] || "").trim() : "",
        phone: c.phone >= 0 ? String(r[c.phone] || "").trim() : "",
        email: c.email >= 0 ? String(r[c.email] || "").trim() : "",
        unable: c.unable >= 0 && String(r[c.unable] || "").trim() !== "",
      }));
  } catch (err) { throw explain(err); }
}

// Overwrite a tab with the Prayer List (created if missing). Values only, plus
// a live Days Since formula, so the sheet stays readable without the app.
export async function writePrayerListTab(tabName, rows) {
  const sheets = await client();
  try {
    const tabs = await listTabs();
    let tab = tabs.find(t => t.title === tabName);
    if (!tab) {
      const { data } = await sheets.spreadsheets.batchUpdate({
        spreadsheetId: SPREADSHEET_ID,
        requestBody: { requests: [{ addSheet: { properties: { title: tabName, gridProperties: { frozenRowCount: 1 } } } }] },
      });
      tab = data.replies[0].addSheet.properties;
    }
    const header = ["Name", "Gender", "Age", "Birthdate", "Phone Number", "E-mail", "Unable/Unwilling", "Last Prayed", "Days Since Last Prayed", "Do Not Select"];
    const body = rows.map((r, i) => [
      r.name, r.gender, r.age ?? "", r.birthDate ? formatDisplayDate(r.birthDate) : "",
      r.phone || "", r.email || "", r.unable ? "x" : "",
      r.lastPrayed || "",   // ISO so Sheets stores a real date; formatted below
      `=IF(ISNUMBER(H${i + 2}),TODAY()-H${i + 2},"")`,
      r.doNotSelect || "",
    ]);
    await sheets.spreadsheets.values.clear({ spreadsheetId: SPREADSHEET_ID, range: `${quote(tabName)}!A:Z` });
    await sheets.spreadsheets.values.update({
      spreadsheetId: SPREADSHEET_ID,
      range: `${quote(tabName)}!A1`,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: [header, ...body] },
    });
    // Show Last Prayed as "4 Jan 2026" to match the church's date style.
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId: SPREADSHEET_ID,
      requestBody: { requests: [{
        repeatCell: {
          range: { sheetId: tab.sheetId, startRowIndex: 1, startColumnIndex: 7, endColumnIndex: 8 },
          cell: { userEnteredFormat: { numberFormat: { type: "DATE", pattern: "d mmm yyyy" } } },
          fields: "userEnteredFormat.numberFormat",
        },
      }] },
    });
    return { written: body.length };
  } catch (err) { throw explain(err); }
}

// Put a name in a Sunday's Opening Prayer / Benediction cell.
export async function writePrayerCell(a1, value) {
  const sheets = await client();
  try {
    await sheets.spreadsheets.values.update({
      spreadsheetId: SPREADSHEET_ID, range: a1, valueInputOption: "RAW",
      requestBody: { values: [[value]] },
    });
  } catch (err) { throw explain(err); }
}

// ─── Sacrament Program ────────────────────────────────────────────────────────
// Full rows for the current year's tab onward (last year's stays through early
// February, so a program from Christmas can still be opened in January).
export async function readMeetingSchedule(today) {
  const sheets = await client();
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - 40 * 86400000).getUTCFullYear();
  const tabs = (await listTabs())
    .map(t => ({ title: t.title, year: +(t.title.match(MEETING_TAB_RE)?.[1] || 0) }))
    .filter(t => t.year >= from)
    .sort((a, b) => a.year - b.year);
  if (!tabs.length) return [];
  try {
    const { data } = await sheets.spreadsheets.values.batchGet({
      spreadsheetId: SPREADSHEET_ID, ranges: tabs.map(t => `${quote(t.title)}!A1:AD200`), valueRenderOption: "FORMATTED_VALUE",
    });
    return data.valueRanges.flatMap((vr, i) => rowsFromGrid(vr.values || [], tabs[i].year));
  } catch (err) { throw explain(err); }
}

// Put a plain-text copy of a custom program in its Sunday's row (blank clears
// it). The column is added on the far right the first time it's needed.
export async function writeCustomProgram(sundayKey, value) {
  const sheets = await client();
  const year = +sundayKey.slice(0, 4);
  const tabs = await listTabs();
  const title = meetingTabName(year, tabs);
  if (!title) throw new Error(`No "${year} Sacrament Meeting" tab found`);
  const tab = tabs.find(t => t.title === title);
  try {
    const { data } = await sheets.spreadsheets.values.get({ spreadsheetId: SPREADSHEET_ID, range: quote(title) });
    const pos = customCellPosition(data.values || [], year, sundayKey);
    if (!pos) throw new Error(`${title}: no row for ${sundayKey}`);
    if (pos.needsHeader && !value) return;
    const missing = pos.col + 1 - (tab.gridProperties?.columnCount || 0);
    if (missing > 0) {
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId: SPREADSHEET_ID,
        requestBody: { requests: [{ appendDimension: { sheetId: tab.sheetId, dimension: "COLUMNS", length: missing } }] },
      });
    }
    const cell = (row, v) => ({ range: `${quote(title)}!${colLetter(pos.col)}${row + 1}`, values: [[v]] });
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: SPREADSHEET_ID,
      requestBody: { valueInputOption: "RAW", data: [...(pos.needsHeader ? [cell(pos.headerRow, CUSTOM_COLUMN)] : []), cell(pos.row, value)] },
    });
  } catch (err) { throw explain(err); }
}
