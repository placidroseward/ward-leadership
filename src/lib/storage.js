import { readFileSync, writeFileSync, existsSync, renameSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
// DB_FILE lets tests (and alternative deployments) point at another file.
export const DB_PATH = process.env.DB_FILE || join(__dirname, "../../data/db.json");

const DEFAULT_DB = {
  pulseResponses: [],   // { id, memberId, memberName, org, week, q1, q2, q3, raw, receivedAt }
  agendas: [],          // { id, week, items, generatedAt, editedAt, status }
  goals: [],            // { id, title, description, orgs, status, progress, createdAt, updatedAt, notes[] }
  sentPulses: [],       // { week, sentAt, memberIds[] }
  councilMembers: [],   // { id, name, role, phone, orgKey, org, orgColor }
};

function readDB() {
  if (!existsSync(DB_PATH)) {
    writeFileSync(DB_PATH, JSON.stringify(DEFAULT_DB, null, 2));
    return DEFAULT_DB;
  }
  return JSON.parse(readFileSync(DB_PATH, "utf8"));
}

function writeDB(data) {
  // Write to a temp file then rename, so a crash mid-write can't leave a
  // half-written (unparseable) database behind.
  const tmp = `${DB_PATH}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2));
  renameSync(tmp, DB_PATH);
}

export function getAll(collection) {
  const db = readDB();
  return db[collection] || [];
}

export function getById(collection, id) {
  const db = readDB();
  return (db[collection] || []).find((item) => item.id === id);
}

export function insert(collection, item) {
  const db = readDB();
  if (!db[collection]) db[collection] = [];
  db[collection].push(item);
  writeDB(db);
  return item;
}

export function update(collection, id, updates) {
  const db = readDB();
  const idx = (db[collection] || []).findIndex((item) => item.id === id);
  if (idx === -1) return null;
  db[collection][idx] = { ...db[collection][idx], ...updates };
  writeDB(db);
  return db[collection][idx];
}

export function remove(collection, id) {
  const db = readDB();
  db[collection] = (db[collection] || []).filter((item) => item.id !== id);
  writeDB(db);
}

// Replace a whole collection in one write (bulk updates like the prayer list).
export function replaceAll(collection, items) {
  const db = readDB();
  db[collection] = items;
  writeDB(db);
  return items;
}

export function upsert(collection, id, item) {
  const existing = getById(collection, id);
  if (existing) return update(collection, id, item);
  return insert(collection, { id, ...item });
}

// Get the ISO week string for a date (e.g. "2024-W12")
export function getWeekKey(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}
