import "dotenv/config";
import express from "express";
import cors from "cors";
import cron from "node-cron";
import { randomUUID, createHash } from "crypto";
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

import { getAll, insert, update, remove, getById, getWeekKey } from "./src/lib/storage.js";
import { sendPulse, sendBishopricPulse, sendToWardCouncil, sendToBishopric, parsePulseResponse, matchMember } from "./groupme.js";
import { generateAgenda, suggestGoals, suggestMissionActions, generateBishopricAgenda, routeSMS, parseSacramentEdit, summarizeInboxItem } from "./src/lib/claude.js";
import { ALL_MEMBERS, ORG_CATALOG } from "./src/data/council.js";
import { registerPrayerRoutes } from "./prayerRoutes.js";
import { registerCallingsRoutes, handleSetApartMessage } from "./callingsRoutes.js";

// Resolve an orgKey to its canonical { orgKey, org, orgColor } tuple.
// Falls back to empty strings if the key isn't in the catalog.
function resolveOrg(orgKey) {
  const hit = ORG_CATALOG.find(o => o.key === orgKey);
  if (!hit) return { orgKey: "", org: "", orgColor: "" };
  return { orgKey: hit.key, org: hit.name, orgColor: hit.color };
}

const __dirname = dirname(fileURLToPath(import.meta.url));

// Ensure data directory exists
const dataDir = join(__dirname, "data");
if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });

// One-shot migration: consolidate the legacy councilMembers collection into
// the users collection. Matches by phone; creates a placeholder user for any
// council member that has no matching user account. Runs on every startup
// but is idempotent — once councilMembers is empty, it does nothing.
try {
  const dbPath = join(__dirname, "data/db.json");
  let db = { pulseResponses: [], agendas: [], goals: [], sentPulses: [], councilMembers: [], minutes: [], users: [], missionPlan: [], bishopricAgendas: [], bishopricPulse: [], bishopricNotes: [], bishopricInbox: [], bishopricGoals: [], calendarEvents: [] };
  if (existsSync(dbPath)) {
    db = JSON.parse(readFileSync(dbPath, "utf8"));
  }
  if (!Array.isArray(db.users)) db.users = [];

  const legacy = Array.isArray(db.councilMembers) ? db.councilMembers : [];
  if (legacy.length > 0) {
    let merged = 0, created = 0;
    for (const m of legacy) {
      const orgInfo = resolveOrg(m.orgKey);
      const parts = (m.name || "").trim().split(/\s+/);
      const first = parts[0] || "Member";
      const last  = parts.slice(1).join(" ");

      // Match existing user by phone (canonical), then fall back to name.
      let user = m.phone ? db.users.find(u => u.phone && u.phone === m.phone) : null;
      if (!user) {
        user = db.users.find(u => {
          const full = [u.firstName, u.lastName].filter(Boolean).join(" ").toLowerCase();
          return full && full === (m.name || "").toLowerCase();
        });
      }

      if (user) {
        Object.assign(user, {
          phone: user.phone || m.phone || "",
          carrier: user.carrier || m.carrier || "",
          calling: user.calling || m.role || "",
          isWardCouncil: true,
          orgKey: orgInfo.orgKey, org: orgInfo.org, orgColor: orgInfo.orgColor,
        });
        merged++;
      } else {
        db.users.push({
          id: randomUUID(),
          firstName: first, lastName: last,
          // Placeholder email — admin can update in User Management before login.
          email: `placeholder-${(m.id || randomUUID()).toString().toLowerCase()}@placid-rose.local`,
          calling: m.role || "",
          phone: m.phone || "", carrier: m.carrier || "",
          role: "user",
          isWardCouncil: true,
          orgKey: orgInfo.orgKey, org: orgInfo.org, orgColor: orgInfo.orgColor,
          passwordHash: null, stayLoggedIn: false,
          createdAt: new Date().toISOString(),
        });
        created++;
      }
    }
    db.councilMembers = [];
    writeFileSync(dbPath, JSON.stringify(db, null, 2));
    console.log(`[MIGRATE] Consolidated councilMembers → users (${merged} merged, ${created} created). councilMembers cleared.`);
  }
} catch (err) {
  console.error("[MIGRATE] Error:", err.message);
}

// Ward-council members are users whose orgKey is in the council org set.
// Returned in the legacy member shape so callers that expect
// id/name/org/orgKey/orgColor/phone/carrier keep working unchanged.
const COUNCIL_ORG_KEYS = new Set(["bishopric","exec_secretary","ward_clerk","relief_society","elders_quorum","young_women","primary","sunday_school","ward_mission"]);
function isWardCouncilMember(u) { return COUNCIL_ORG_KEYS.has(u.orgKey); }
function getMembers() {
  return getAll("users")
    .filter(isWardCouncilMember)
    .map(u => ({
      id: u.id,
      name: [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || u.email,
      role: u.calling || "",
      phone: u.phone || "",
      carrier: u.carrier || "",
      orgKey: u.orgKey || "",
      org: u.org || "",
      orgColor: u.orgColor || "#888",
    }));
}

const app = express();
app.use(cors());
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: false }));

// ─── Serve built frontend in production ───────────────────────────────────────
if (process.env.NODE_ENV === "production") {
  app.use(express.static(join(__dirname, "dist")));
}

// ─── Privacy Policy ────────────────────────────────────────────────────────────
app.get("/privacy", (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>Privacy Policy - Placid Rose Ward Council</title>
      <style>
        body { font-family: Arial, sans-serif; max-width: 800px; margin: 40px auto; padding: 0 20px; color: #333; }
        h1 { color: #C9A84C; }
      </style>
    </head>
    <body>
      <h1>Privacy Policy</h1>
      <p><strong>Placid Rose Ward Council Communication System</strong></p>
      <p><strong>Last updated: March 2026</strong></p>
      <h2>Overview</h2>
      <p>This application is a private internal communication tool used exclusively by volunteer leaders of the Placid Rose Ward of The Church of Jesus Christ of Latter-day Saints.</p>
      <h2>Information We Collect</h2>
      <p>We collect phone numbers and text message responses voluntarily provided by ward council members for the purpose of coordinating council meetings and welfare efforts.</p>
      <h2>How We Use Your Information</h2>
      <p>Phone numbers and responses are used solely for internal ward council coordination. Information is never sold, shared, or used for any commercial purpose.</p>
      <h2>Who Has Access</h2>
      <p>Only the Ward Executive Secretary and Bishopric have access to this system and its data.</p>
      <h2>Opt Out</h2>
      <p>Council members may opt out at any time by contacting the Executive Secretary directly.</p>
      <h2>Contact</h2>
      <p>For questions about this privacy policy, contact the Ward Executive Secretary.</p>
    </body>
    </html>
  `);
});

// ─── Terms and Conditions ──────────────────────────────────────────────────────
app.get("/terms", (req, res) => {
  res.send(`
    <!DOCTYPE html>
    <html>
    <head>
      <title>Terms and Conditions - Placid Rose Ward Council</title>
      <style>
        body { font-family: Arial, sans-serif; max-width: 800px; margin: 40px auto; padding: 0 20px; color: #333; }
        h1 { color: #C9A84C; }
      </style>
    </head>
    <body>
      <h1>Terms and Conditions</h1>
      <p><strong>Placid Rose Ward Council Communication System</strong></p>
      <p><strong>Last updated: March 2026</strong></p>
      <h2>Acceptance of Terms</h2>
      <p>By providing your phone number and participating in this communication system, you agree to these terms. This system is for the exclusive use of volunteer leaders of the Placid Rose Ward of The Church of Jesus Christ of Latter-day Saints.</p>
      <h2>Purpose of Service</h2>
      <p>This service is used solely for internal ward council coordination, including weekly check-ins, meeting agenda preparation, and welfare efforts on behalf of ward members.</p>
      <h2>Message Frequency</h2>
      <p>Participants will receive approximately 1-2 automated SMS messages per week. Additional messages may be sent as needed for council coordination purposes.</p>
      <h2>Message and Data Rates</h2>
      <p>Message and data rates may apply depending on your mobile carrier and plan. This service does not charge participants for messages sent or received.</p>
      <h2>Opt Out</h2>
      <p>You may opt out of receiving messages at any time by replying STOP to any message or by contacting the Executive Secretary directly. After opting out you will receive one final confirmation message.</p>
      <h2>Opt In</h2>
      <p>To re-subscribe after opting out, reply START to any message from this service or contact the Executive Secretary directly.</p>
      <h2>Help</h2>
      <p>For help or questions about this service, reply HELP to any message or contact the Executive Secretary directly.</p>
      <h2>Privacy</h2>
      <p>Your privacy is important to us. Please review our <a href="/privacy">Privacy Policy</a> for details on how your information is handled.</p>
      <h2>Limitation of Liability</h2>
      <p>This service is provided as-is for internal church coordination purposes. We are not liable for any delays or failures in message delivery caused by mobile carriers or other third parties.</p>
      <h2>Changes to Terms</h2>
      <p>These terms may be updated at any time. Continued participation in the service constitutes acceptance of any updated terms.</p>
      <h2>Contact</h2>
      <p>For questions about these terms, contact the Ward Executive Secretary.</p>
    </body>
    </html>
  `);
});

// ─── AUTH HELPERS ─────────────────────────────────────────────────────────────
function hashPassword(pw) {
  return createHash("sha256").update(pw + "wc-salt-2026").digest("hex");
}

function safeUser(u) {
  const { passwordHash, ...rest } = u;
  return rest;
}

// Seed initial admin user (Executive Secretary) if no users exist.
// The seeded admin is also flagged as a Ward Council member so they land on
// the pulse/agenda roster by default.
try {
  const existing = getAll("users");
  if (existing.length === 0) {
    const adminOrg = resolveOrg("exec_secretary");
    insert("users", {
      id: "admin-es",
      firstName: "Tyler",
      lastName: "Peterson",
      email: "tyler@placidrose.org",
      calling: "Executive Secretary",
      phone: "+18013802475",
      role: "admin",
      isWardCouncil: true,
      orgKey: adminOrg.orgKey, org: adminOrg.org, orgColor: adminOrg.orgColor,
      passwordHash: null,
      stayLoggedIn: false,
      createdAt: new Date().toISOString(),
    });
    console.log("[INIT] Created initial admin user — update email in User Management");
  }
} catch (err) {
  console.error("[INIT] User seeding error:", err.message);
}

// Idempotent upgrade: ensure the Executive Secretary account (matched by the
// seeded phone number) is an admin and a Ward Council member, in case an
// older deploy created the record before these fields existed. Matches by
// phone so it works regardless of which email was used to sign up.
try {
  const EXEC_PHONE = "+18013802475";
  const existing = getAll("users").find(u => u.phone === EXEC_PHONE);
  if (existing) {
    const needsUpgrade =
      existing.role !== "admin" ||
      !existing.isWardCouncil ||
      existing.orgKey !== "exec_secretary";
    if (needsUpgrade) {
      const execOrg = resolveOrg("exec_secretary");
      update("users", existing.id, {
        role: "admin",
        isWardCouncil: true,
        orgKey: execOrg.orgKey, org: execOrg.org, orgColor: execOrg.orgColor,
      });
      console.log(`[INIT] Restored admin + ward-council rights for ${existing.email}`);
    }
  }
} catch (err) {
  console.error("[INIT] Admin restore error:", err.message);
}

// ─── AUTH ROUTES ──────────────────────────────────────────────────────────────
app.post("/api/auth/check", (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ error: "Email required" });
  const users = getAll("users");
  const user = users.find(u => u.email.toLowerCase() === email.toLowerCase());
  if (!user) return res.status(404).json({ error: "No account found for that email. Contact the Executive Secretary to be added." });
  res.json({
    user: safeUser(user),
    hasPassword: !!user.passwordHash,
    stayLoggedIn: user.stayLoggedIn,
  });
});

app.post("/api/auth/login", (req, res) => {
  const { email, password, stayLoggedIn } = req.body;
  const users = getAll("users");
  const user = users.find(u => u.email.toLowerCase() === email.toLowerCase());
  if (!user) return res.status(404).json({ error: "Account not found" });
  if (user.passwordHash !== hashPassword(password)) return res.status(401).json({ error: "Incorrect password" });
  const updated = update("users", user.id, { stayLoggedIn: !!stayLoggedIn });
  res.json({ user: safeUser(updated) });
});

app.post("/api/auth/set-password", (req, res) => {
  const { email, password, stayLoggedIn } = req.body;
  if (!password) return res.status(400).json({ error: "Password required" });
  const users = getAll("users");
  const user = users.find(u => u.email.toLowerCase() === email.toLowerCase());
  if (!user) return res.status(404).json({ error: "Account not found" });
  if (user.passwordHash) return res.status(400).json({ error: "Password already set — use login" });
  const updated = update("users", user.id, { passwordHash: hashPassword(password), stayLoggedIn: !!stayLoggedIn });
  res.json({ user: safeUser(updated) });
});

// ─── USER MANAGEMENT API ──────────────────────────────────────────────────────
function requireAdmin(req, res, next) {
  const userId = req.headers["x-user-id"];
  const users = getAll("users");
  const user = users.find(u => u.id === userId);
  if (!user || user.role !== "admin") return res.status(403).json({ error: "Admin access required" });
  next();
}

app.get("/api/users", requireAdmin, (req, res) => {
  res.json(getAll("users").map(safeUser));
});

// Canonical list of ward-council organizations (for the User Management dropdown).
app.get("/api/orgs", (req, res) => {
  res.json(ORG_CATALOG);
});

app.post("/api/users", requireAdmin, (req, res) => {
  const { firstName, lastName, email, calling, phone, role, carrier, orgKey } = req.body;
  if (!email || !firstName) return res.status(400).json({ error: "First name and email required" });
  const existing = getAll("users").find(u => u.email.toLowerCase() === email.toLowerCase());
  if (existing) return res.status(409).json({ error: "A user with that email already exists" });
  const orgInfo = orgKey ? resolveOrg(orgKey) : { orgKey: "", org: "", orgColor: "" };
  const user = insert("users", {
    id: randomUUID(),
    firstName, lastName: lastName || "", email: email.toLowerCase(),
    calling: calling || "", phone: phone || "", carrier: carrier || "",
    role: role === "admin" ? "admin" : "user",
    orgKey: orgInfo.orgKey, org: orgInfo.org, orgColor: orgInfo.orgColor,
    passwordHash: null, stayLoggedIn: false,
    createdAt: new Date().toISOString(),
  });
  res.json(safeUser(user));
});

// NOTE: The legacy councilMembers↔users sync helpers were removed when the
// two collections were consolidated. The user record is now the single source
// of truth for ward-council membership (see getMembers above).

app.put("/api/users/:id", (req, res) => {
  const existing = getById("users", req.params.id);
  if (!existing) return res.status(404).json({ error: "Not found" });
  const { passwordHash, ...allowed } = req.body;
  // When ward-council membership or org changes, derive org/orgColor from the
  // canonical catalog so UI-supplied values stay consistent.
  if ("orgKey" in allowed) {
    const keyToResolve = allowed.orgKey || "";
    const orgInfo = keyToResolve ? resolveOrg(keyToResolve) : { orgKey: "", org: "", orgColor: "" };
    allowed.orgKey   = orgInfo.orgKey;
    allowed.org      = orgInfo.org;
    allowed.orgColor = orgInfo.orgColor;
  }
  // Normalize role to admin or user only
  if ("role" in allowed) allowed.role = allowed.role === "admin" ? "admin" : "user";
  const updated = update("users", req.params.id, allowed);
  res.json(safeUser(updated));
});

app.put("/api/users/:id/password", (req, res) => {
  const { current, next } = req.body;
  const user = getById("users", req.params.id);
  if (!user) return res.status(404).json({ error: "Not found" });
  if (user.passwordHash && user.passwordHash !== hashPassword(current)) {
    return res.status(401).json({ error: "Current password is incorrect" });
  }
  if (!next) return res.status(400).json({ error: "New password required" });
  update("users", user.id, { passwordHash: hashPassword(next) });
  res.json({ ok: true });
});

app.post("/api/users/:id/reset-password", requireAdmin, (req, res) => {
  const user = getById("users", req.params.id);
  if (!user) return res.status(404).json({ error: "Not found" });
  update("users", user.id, { passwordHash: null });
  res.json({ ok: true });
});

app.delete("/api/users/:id", requireAdmin, (req, res) => {
  remove("users", req.params.id);
  res.json({ ok: true });
});

// ─── TWILIO WEBHOOK ───────────────────────────────────────────────────────────
// ─── GROUPME WEBHOOKS ─────────────────────────────────────────────────────────
// GroupMe calls these URLs when anyone posts in the group

app.post("/webhook/groupme/wardcouncil", async (req, res) => {
  res.sendStatus(200); // Respond immediately
  const { name, text, sender_type } = req.body;
  if (!text || sender_type === "bot") return; // Ignore bot's own messages

  const memberList = getMembers();
  const member = matchMember(name, memberList);
  const week = getWeekKey();
  const parsed = parsePulseResponse(text.trim());

  const existing = getAll("pulseResponses").find(
    r => r.memberId === (member?.id || name) && r.week === week
  );

  if (existing) {
    update("pulseResponses", existing.id, {
      q1: existing.q1 || parsed.q1,
      q2: existing.q2 || parsed.q2,
      q3: existing.q3 || parsed.q3,
      raw: existing.raw + "\n---\n" + text.trim(),
      updatedAt: new Date().toISOString(),
    });
  } else {
    insert("pulseResponses", {
      id: randomUUID(),
      memberId: member?.id || name,
      memberName: member?.name || name,
      org: member?.org || "Unknown",
      orgKey: member?.orgKey || "unknown",
      orgColor: member?.orgColor || "#888",
      week, q1: parsed.q1, q2: parsed.q2, q3: parsed.q3,
      raw: text.trim(), receivedAt: new Date().toISOString(),
    });
  }
  console.log(`[GROUPME] Ward Council response from ${member?.name || name}`);
});

// ─── SACRAMENT PROGRAM CROSS-WEEK HELPERS ─────────────────────────────────────
// Used by the auto-routing webhook below to read/write a given Sunday's
// sacramentEdits record (defaulting to an empty shape when none exists yet)
// and to move sustaining/releasing records between weeks (deferrals, and the
// UI's "postpone to next week" action).
function addDaysToSundayKey(sundayKey, days) {
  const [y, m, d] = sundayKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  const pad = n => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

function blankSacramentRecord(sundayKey) {
  return { sundayKey, announcements: [], newMembers: [], releasings: [], sustainings: [], otherBusiness: [], conducting: "" };
}

function getSacramentEditsRecord(sundayKey) {
  const found = getAll("sacramentEdits").find(e => e.sundayKey === sundayKey);
  return found || blankSacramentRecord(sundayKey);
}

function saveSacramentEditsRecord(sundayKey, fields) {
  const existing = getAll("sacramentEdits").find(e => e.sundayKey === sundayKey);
  const payload = { ...fields, lastUpdated: new Date().toISOString() };
  if (existing) return update("sacramentEdits", existing.id, payload);
  return insert("sacramentEdits", { id: randomUUID(), sundayKey, ...payload });
}

// The block schedule (and with it, Sacrament Meeting's start time) changes
// from time to time — e.g. 9:00am this year, 11:00am next year — so it's
// kept as an admin-editable per-year setting (Settings → Sacrament Meeting
// Start Time) rather than hardcoded. Stored in the same "appConfig"
// key/value store as the OneNote notebook associations, under the key
// "sacramentMeetingSchedule", as a JSON object of { "2026": "09:00", ... }.
// Falls back to the most recently configured year at or before the target
// year (so a ward doesn't have to re-enter an unchanged time every January),
// then to 9:00 AM if nothing has ever been configured.
function getSacramentMeetingStartTime(date) {
  const DEFAULT_START = "09:00";
  const rec = getAll("appConfig").find(c => c.key === "sacramentMeetingSchedule");
  let schedule = {};
  if (rec && rec.value) {
    try { schedule = JSON.parse(rec.value) || {}; } catch { schedule = {}; }
  }
  const targetYear = date.getFullYear();
  const configuredYears = Object.keys(schedule)
    .map(Number)
    .filter(y => Number.isInteger(y) && y <= targetYear)
    .sort((a, b) => b - a);
  if (configuredYears.length > 0) {
    const val = schedule[String(configuredYears[0])];
    if (typeof val === "string" && /^\d{1,2}:\d{2}$/.test(val)) return val;
  }
  return DEFAULT_START;
}

app.post("/webhook/groupme/bishopric", async (req, res) => {
  res.sendStatus(200);
  const { name, text, sender_type } = req.body;
  if (!text || sender_type === "bot") return;

  const memberList = getMembers();
  const member = matchMember(name, memberList);
  const fromName = member?.name || name;
  const week = getWeekKey();

  // "Jane Doe was set apart today" → tick Set Apart in Member Callings and
  // reply in the chat. Anything else carries on to the normal routing below.
  try {
    const setApart = await handleSetApartMessage({ text: text.trim(), fromName });
    if (setApart) {
      console.log(`[GROUPME] Set-apart message from ${fromName} handled`);
      try { await sendToBishopric(setApart.reply); }
      catch (e) { console.error("[GROUPME REPLY]", e.message); }
      return;
    }
  } catch (err) {
    console.error("[CALLINGS GROUPME]", err.message);
  }

  // AI route bishopric messages: "sacrament" (Sacrament Meeting announcement/
  // business), "bishopric" (Bishopric Meeting agenda item — default), or
  // "wardcouncil" (only when explicitly mentioned). Each destination is now
  // applied automatically — nothing sits waiting for manual routing — and a
  // confirmation is posted back into the Bishopric GroupMe so the sender can
  // see how their message was classified.
  try {
    const routingResult = await routeSMS({ body: text.trim(), fromName, currentWeek: week });
    const targetWeek = routingResult.targetWeek || week;
    console.log(`[GROUPME] Bishopric message from ${fromName} routed to ${routingResult.destination}`);

    if (routingResult.destination === "sacrament") {
      // Parse the message for sacrament program edits — announcements, ward
      // business, new members/conducting, and now structured sustainings,
      // releasings, and deferral requests too.
      const edits = await parseSacramentEdit({ body: text.trim(), fromName });
      // Find the target Sunday's date key (YYYY-MM-DD format for storage).
      // Resolved in the ward's local timezone (America/Denver) — matching
      // how the rest of the app anchors dates (calendar events, cron
      // schedules) — rather than the server's raw UTC clock.
      const localNow = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Denver" }));
      // If today is Sunday and it's still more than 30 minutes before
        // Sacrament Meeting starts (Settings → Sacrament Meeting Start Time,
        // configurable per year), target TODAY's program, not next Sunday.
        // The old `|| 7` fallback always rolled a Sunday message a full week
        // forward, even one sent hours before that same day's meeting (e.g.
        // the 6:20/6:21/6:57/7:18am messages on 2026-08-30 all landed on
        // 2026-09-06 instead). Once inside that 30-minute buffer — or after
        // the meeting's already started — roll to next Sunday instead, since
        // there's no longer time to get an edit into today's program.
        const meetingStart = getSacramentMeetingStartTime(localNow); // "HH:MM"
        const [meetH, meetM] = meetingStart.split(":").map(Number);
        const cutoffMinutes = meetH * 60 + meetM - 30;
        const nowMinutes = localNow.getHours() * 60 + localNow.getMinutes();
        const isSundayBeforeMeeting = localNow.getDay() === 0 && nowMinutes < cutoffMinutes;
        const daysUntilSunday = isSundayBeforeMeeting ? 0 : (7 - localNow.getDay()) % 7 || 7;
      const targetSunday = new Date(localNow);
      targetSunday.setDate(localNow.getDate() + daysUntilSunday);
      const pad2 = n => String(n).padStart(2, "0");
      const sundayKey = `${targetSunday.getFullYear()}-${pad2(targetSunday.getMonth() + 1)}-${pad2(targetSunday.getDate())}`;

      const replyParts = [];

      // Announcements, ward business, new members, conducting — always
      // apply to the upcoming week's program.
      const existing = getSacramentEditsRecord(sundayKey);
      const mergedAnnouncements = [
        ...(existing.announcements || []),
        ...(edits.announcements || []),
      ].filter(a => !(edits.removeAnnouncements || []).includes(a));
      const mergedOtherBusiness = [
        ...toBusinessArray(existing.otherBusiness),
        ...toBusinessArray(edits.otherBusiness),
      ];
      const mergedNewMembers = [...new Set([...(existing.newMembers || []), ...(edits.newMembers || [])])];

      // New sustainings/releasings — stored as structured records matching
      // the program editor's shape (id/title/name/calling), not bare
      // strings, so they actually show up in the Sustainings/Releasings
      // sections of the UI. Title defaults to "Brother" when the message
      // doesn't say — the Executive Secretary can correct it in the editor.
      const toRecord = (r) => ({
        id: randomUUID(),
        title: r.title === "Sister" ? "Sister" : "Brother",
        name: r.name,
        calling: r.calling || "",
      });
      const mergedSustainings = [...(existing.sustainings || []), ...(edits.sustainings || []).map(toRecord)];
      const mergedReleasings = [...(existing.releasings || []), ...(edits.releasings || []).map(toRecord)];

      saveSacramentEditsRecord(sundayKey, {
        announcements: mergedAnnouncements,
        newMembers: mergedNewMembers,
        releasings: mergedReleasings,
        sustainings: mergedSustainings,
        otherBusiness: mergedOtherBusiness,
        conducting: edits.conducting ?? existing.conducting ?? "",
        lastUpdatedBy: fromName,
      });

      (edits.announcements || []).forEach(a => replyParts.push(`📢 Announcement: ${a}`));
      (edits.otherBusiness || []).forEach(b => replyParts.push(`📋 Ward Business: ${b}`));
      (edits.sustainings || []).forEach(s => replyParts.push(`🗳️ Sustaining: ${s.name}${s.calling ? ` as ${s.calling}` : ""}`));
      (edits.releasings || []).forEach(r => replyParts.push(`🗳️ Release: ${r.name}${r.calling ? ` from ${r.calling}` : ""}`));

      // Deferrals — "hold off on Jane's calling for 3 weeks". Find the
      // matching sustaining/releasing in an upcoming week (searching up to
      // 12 weeks out, starting with the week we just updated, so a
      // deferral combined with a brand-new sustaining in the same message
      // still resolves) and move it forward by the requested number of
      // weeks so it doesn't appear on the program until then.
      for (const deferral of edits.deferrals || []) {
        const nameLower = deferral.name.toLowerCase();
        const fieldsToCheck = deferral.type === "sustaining" ? ["sustainings"]
          : deferral.type === "releasing" ? ["releasings"]
          : ["sustainings", "releasings"];
        let found = false;
        for (let w = 0; w <= 12 && !found; w++) {
          const checkKey = addDaysToSundayKey(sundayKey, w * 7);
          const rec = getSacramentEditsRecord(checkKey);
          for (const field of fieldsToCheck) {
            const list = rec[field] || [];
            const idx = list.findIndex(p => {
              const pName = (p.name || "").toLowerCase();
              return pName === nameLower || pName.includes(nameLower) || nameLower.includes(pName);
            });
            if (idx !== -1) {
              const remaining = list.filter((_, i) => i !== idx);
              const moved = list[idx];
              saveSacramentEditsRecord(checkKey, { ...rec, [field]: remaining });

              const targetKey = addDaysToSundayKey(checkKey, deferral.weeks * 7);
              const targetRec = getSacramentEditsRecord(targetKey);
              saveSacramentEditsRecord(targetKey, { ...targetRec, [field]: [...(targetRec[field] || []), moved] });

              const weekWord = deferral.weeks === 1 ? "week" : "weeks";
              replyParts.push(`⏳ Postponed ${moved.name}'s ${field === "sustainings" ? "sustaining" : "release"} by ${deferral.weeks} ${weekWord}`);
              found = true;
              break;
            }
          }
        }
        if (!found) {
          replyParts.push(`⚠️ Couldn't find an existing record for ${deferral.name} to postpone`);
        }
      }

      console.log(`[SACRAMENT] Applied edits for ${sundayKey} from ${fromName}`);

      // Keep a routed (not pending) record in the inbox for history/audit.
      const replySummary = replyParts.length > 0
        ? replyParts.join("\n")
        : await summarizeInboxItem({ body: text.trim(), fromName });
      insert("bishopricInbox", {
        id: randomUUID(), body: text.trim(), fromName, targetWeek,
        receivedAt: new Date().toISOString(),
        routed: true, routedTo: "sacrament", routedAt: new Date().toISOString(),
        summary: replySummary,
      });

      try { await sendToBishopric(replySummary); }
      catch (e) { console.error("[GROUPME REPLY]", e.message); }

    } else if (routingResult.destination === "wardcouncil") {
      const summary = await summarizeInboxItem({ body: text.trim(), fromName });
      const agendas = getAll("agendas").filter(a => a.week === targetWeek);
      if (agendas.length > 0) {
        const agenda = agendas[0];
        const maxOrder = Math.max(0, ...(agenda.items || []).map(i => i.order));
        const items = [...(agenda.items || []), {
          order: maxOrder + 1, title: summary, duration: 5, type: "discussion",
          owner: fromName, notes: text.trim(), fromText: true, collaborationFlag: false,
        }];
        update("agendas", agenda.id, { items });
      }
      insert("bishopricInbox", {
        id: randomUUID(), body: text.trim(), fromName, targetWeek,
        receivedAt: new Date().toISOString(),
        routed: true, routedTo: "wardcouncil", routedAt: new Date().toISOString(),
        summary,
      });

      try { await sendToBishopric(`🗓️ Ward Council item: ${summary}`); }
      catch (e) { console.error("[GROUPME REPLY]", e.message); }

    } else {
      // "bishopric" — default: Bishopric Meeting agenda item (Round Table)
      const summary = await summarizeInboxItem({ body: text.trim(), fromName });

      // Always persist as a routed round-table item for this week so the
      // agenda generator picks it up even if no draft agenda exists yet.
      insert("bishopricRoutedItems", {
        id: randomUUID(), week: targetWeek, body: text.trim(), summary, fromName,
        routedAt: new Date().toISOString(),
      });

      // Also live-append to an existing draft agenda for this week, if one
      // exists, so it shows up immediately in Round Table Discussion.
      const draftAgendas = getAll("bishopricAgendas").filter(a => a.week === targetWeek && a.status === "draft");
      if (draftAgendas.length > 0) {
        const agenda = draftAgendas[0];
        const agendaData = agenda.agendaData || {};
        const roundTableItems = [
          ...(agendaData.roundTableItems || []),
          { id: randomUUID(), title: summary, raisedBy: fromName, category: "ward-matter", notes: text.trim() },
        ];
        const maxOrder = Math.max(0, ...(agenda.items || []).map(i => i.order));
        const items = [...(agenda.items || []), {
          order: maxOrder + 1, title: summary, duration: 5, type: "discussion",
          owner: fromName, notes: text.trim(), fromText: true, collaborationFlag: false,
        }];
        update("bishopricAgendas", agenda.id, { agendaData: { ...agendaData, roundTableItems }, items });
      }

      insert("bishopricInbox", {
        id: randomUUID(), body: text.trim(), fromName, targetWeek,
        receivedAt: new Date().toISOString(),
        routed: true, routedTo: "bishopric", routedAt: new Date().toISOString(),
        summary,
      });

      try { await sendToBishopric(`📝 Agenda item: ${summary}`); }
      catch (e) { console.error("[GROUPME REPLY]", e.message); }
    }
  } catch (err) {
    console.error("[GROUPME ROUTING]", err.message);
    // Classification/apply failed — store unrouted so it shows in the
    // Bishopric inbox for manual handling, and let the sender know.
    insert("bishopricInbox", {
      id: randomUUID(), body: text.trim(),
      fromName, targetWeek: week,
      receivedAt: new Date().toISOString(),
      routed: false,
    });
    try { await sendToBishopric(`⚠️ Couldn't auto-sort that message — it's in the Bishopric inbox for manual routing.`); }
    catch { /* best-effort — don't let a failed reply mask the original error */ }
  }
});


// ─── PULSE API ─────────────────────────────────────────────────────────────────
app.get("/api/pulse", (req, res) => {
  const { week } = req.query;
  const all = getAll("pulseResponses");
  const responses = week ? all.filter((r) => r.week === week) : all;
  res.json(responses);
});

app.post("/api/pulse/send", async (req, res) => {
  const week = getWeekKey();
  try {
    await sendPulse();
    insert("sentPulses", {
      id: randomUUID(), week, sentAt: new Date().toISOString(), via: "groupme",
    });
    res.json({ sent: 1, total: 1, results: [{ memberName: "Ward Council Group", success: true, gatewayEmail: "GroupMe" }] });
  } catch (err) {
    console.error(`[GROUPME ERROR] ${err.message}`);
    res.json({ sent: 0, total: 1, results: [{ memberName: "Ward Council Group", success: false, error: err.message, gatewayEmail: "GroupMe" }] });
  }
});

app.post("/api/pulse/manual", (req, res) => {
  const { memberId, q1, q2, q3, raw } = req.body;
  const memberList = getMembers();
  const member = memberList.find((m) => m.id === memberId);
  if (!member) return res.status(404).json({ error: "Member not found" });

  const week = getWeekKey();
  const entry = insert("pulseResponses", {
    id: randomUUID(),
    memberId: member.id,
    memberName: member.name,
    org: member.org,
    orgKey: member.orgKey,
    orgColor: member.orgColor,
    week,
    q1: q1 || null,
    q2: q2 || null,
    q3: q3 || null,
    raw: raw || [q1, q2, q3].filter(Boolean).join("\n"),
    receivedAt: new Date().toISOString(),
    manual: true,
  });
  res.json(entry);
});

app.delete("/api/pulse/:id", (req, res) => {
  remove("pulseResponses", req.params.id);
  res.json({ ok: true });
});

// ─── AGENDA API ────────────────────────────────────────────────────────────────
app.get("/api/agendas", (req, res) => {
  res.json(getAll("agendas").sort((a, b) => new Date(b.generatedAt) - new Date(a.generatedAt)));
});

app.post("/api/agendas/generate", async (req, res) => {
  const existingDraft = getAll("agendas").find(a => a.status === "draft");
  if (existingDraft) {
    return res.status(409).json({ error: "A draft agenda already exists. Send or delete it before creating a new one." });
  }
  const week = req.body.week || getWeekKey();
  const pulseResponses = getAll("pulseResponses").filter((r) => r.week === week);
  const goals = getAll("goals");
  const members = getMembers();

  // Fetch minutes if a URL or text was provided
  let minutesText = "";
  const minutesEntries = getAll("minutes").filter(m => m.week === week);
  if (minutesEntries.length > 0) {
    const latest = minutesEntries[minutesEntries.length - 1];
    if (latest.text) {
      minutesText = latest.text;
    } else if (latest.url) {
      try {
        const r = await fetch(latest.url);
        minutesText = await r.text();
        // Strip HTML tags if it came back as HTML
        minutesText = htmlToPlainText(minutesText).slice(0, 3000);
      } catch (err) {
        console.error("[MINUTES] Failed to fetch URL:", err.message);
        minutesText = `[Minutes URL provided but could not be fetched: ${latest.url}]`;
      }
    }
  }
  // Fall back to latest OneNote page from Make webhook if no manual minutes set
  if (!minutesText) {
    const oneNotePages = getAll("wardCouncilOneNotePages")
      .sort((a, b) => new Date(b.receivedAt) - new Date(a.receivedAt));
    if (oneNotePages.length > 0) {
      const latestPage = oneNotePages[0];
      minutesText = `[From OneNote — "${latestPage.title}" (${latestPage.pageCreatedAt?.slice(0,10)})]

${latestPage.content}`.slice(0, 3000);
      console.log(`[ONENOTE-WC] Using page "${latestPage.title}" for agenda generation`);
    }
  }

  try {
    const agenda = await generateAgenda({ pulseResponses, goals, weekKey: week, members, minutesText });
    const saved = insert("agendas", {
      id: randomUUID(),
      week,
      ...agenda,
      generatedAt: new Date().toISOString(),
      status: "draft",
    });
    res.json(saved);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put("/api/agendas/:id", (req, res) => {
  const updated = update("agendas", req.params.id, { ...req.body, editedAt: new Date().toISOString() });
  if (!updated) return res.status(404).json({ error: "Not found" });
  res.json(updated);
});

app.post("/api/agendas/:id/send", async (req, res) => {
  const agenda = getById("agendas", req.params.id);
  if (!agenda) return res.status(404).json({ error: "Not found" });

  const a = agenda.assignments || {};
  const itemLines = (agenda.items || []).map(i => `${i.order}. ${i.title} (${i.duration} min) — ${i.owner}`);
  const msg = [
    `📋 Ward Council ${agenda.week}`,
    ``,
    a.openingPrayer    ? `Opening Prayer: ${a.openingPrayer}`    : null,
    a.spiritualThought ? `Spiritual Thought: ${a.spiritualThought}` : null,
    a.closingPrayer    ? `Closing Prayer: ${a.closingPrayer}`    : null,
    ``,
    ...itemLines,
  ].filter(s => s !== null).join("\n");

  try {
    await sendToWardCouncil(msg);
    update("agendas", agenda.id, { status: "sent", sentAt: new Date().toISOString() });
    res.json({ sent: 1, total: 1, results: [{ memberName: "Ward Council Group", success: true, gatewayEmail: "GroupMe" }] });
  } catch (err) {
    console.error(`[GROUPME ERROR] ${err.message}`);
    res.json({ sent: 0, total: 1, results: [{ memberName: "Ward Council Group", success: false, error: err.message, gatewayEmail: "GroupMe" }] });
  }
});

app.delete("/api/agendas/:id", (req, res) => {
  remove("agendas", req.params.id);
  res.json({ ok: true });
});

// ─── GOALS API ─────────────────────────────────────────────────────────────────
app.get("/api/goals", (req, res) => {
  res.json(getAll("goals").sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)));
});

app.post("/api/goals", (req, res) => {
  const goal = insert("goals", {
    id: randomUUID(),
    title: req.body.title,
    description: req.body.description || "",
    orgs: req.body.orgs || [],
    status: "active",
    progress: req.body.progress || "Not started",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    notes: [],
  });
  res.json(goal);
});

app.put("/api/goals/:id", (req, res) => {
  const updated = update("goals", req.params.id, { ...req.body, updatedAt: new Date().toISOString() });
  if (!updated) return res.status(404).json({ error: "Not found" });
  res.json(updated);
});

app.post("/api/goals/:id/notes", (req, res) => {
  const goal = getById("goals", req.params.id);
  if (!goal) return res.status(404).json({ error: "Not found" });
  const note = { id: randomUUID(), text: req.body.text, addedAt: new Date().toISOString() };
  const updated = update("goals", goal.id, { notes: [...(goal.notes || []), note], updatedAt: new Date().toISOString() });
  res.json(updated);
});

app.delete("/api/goals/:id", (req, res) => {
  remove("goals", req.params.id);
  res.json({ ok: true });
});

app.post("/api/goals/suggest", async (req, res) => {
  const pulseResponses = getAll("pulseResponses");
  const existingGoals = getAll("goals");
  try {
    const suggestions = await suggestGoals({ pulseResponses, existingGoals });
    res.json(suggestions);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── COUNCIL MEMBERS (read-only alias) ────────────────────────────────────────
// Ward council members are now managed entirely through the Users API — this
// endpoint stays for existing consumers (e.g., the manual-pulse dropdown) that
// just need to read the current roster.
app.get("/api/members", (req, res) => {
  res.json(getMembers());
});

// ─── BISHOPRIC API ────────────────────────────────────────────────────────────
// Bishopric participants for agenda assignments are drawn from users whose
// role === "bishopric". Returned in the {id, name} shape the agenda generator
// expects.
function getBishopricMembers() {
  return getBishopricPrayerPool();
}

// Prayer pool for Bishopric agenda = Bishopric members + Ward Clerk + Executive Secretary
function getBishopricPrayerPool() {
  const seen = new Set();
  return getAll("users")
    .filter(u => {
      if (u.role === "bishopric") return true;
      if (u.role === "admin") return true;
      const calling = (u.calling || "").toLowerCase();
      const org = (u.org || "").toLowerCase();
      const orgKey = (u.orgKey || "").toLowerCase();
      if (calling.includes("bishop")) return true;
      if (org.includes("bishopric") || orgKey.includes("bishopric")) return true;
      if (calling.includes("clerk")) return true;
      if (calling.includes("executive secretary") || calling.includes("exec secretary")) return true;
      return false;
    })
    .filter(u => {
      if (seen.has(u.id)) return false;
      seen.add(u.id);
      return true;
    })
    .map(u => ({
      id: u.id,
      name: [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || u.email,
      calling: u.calling || "",
    }));
}

app.get("/api/bishopric/prayer-pool", (req, res) => {
  res.json(getBishopricPrayerPool());
});

app.get("/api/bishopric/agendas", (req, res) => {
  res.json(getAll("bishopricAgendas").sort((a, b) => new Date(b.generatedAt) - new Date(a.generatedAt)));
});

app.post("/api/bishopric/agendas/create", (req, res) => {
  const existingDraft = getAll("bishopricAgendas").find(a => a.status === "draft");
  if (existingDraft) {
    return res.status(409).json({ error: "A draft agenda already exists. Send or delete it before creating a new one." });
  }
  const { week, title, status, agendaData } = req.body;
  const resolvedWeek = week || getWeekKey();

  // Pull in any Bishopric-routed GroupMe items that arrived before this
  // agenda was created. Unlike /api/bishopric/agendas/generate (the AI
  // path), this "blank" create path used to ignore bishopricRoutedItems
  // entirely — so any item auto-routed from GroupMe *before* someone
  // clicked "+ New Agenda" was silently dropped: it's already marked
  // routed:true, so it never shows up in the manual inbox either, and
  // nothing else ever re-checks for it. Items that arrive *after* the
  // agenda exists are unaffected — the GroupMe webhook already live-
  // appends those to any open draft for the matching week.
  const routedItems = getAll("bishopricRoutedItems").filter(r => r.week === resolvedWeek);
  const routedRoundTableItems = routedItems.map(r => ({
    id: randomUUID(),
    title: (r.summary || r.body || "").slice(0, 60),
    raisedBy: r.fromName,
    category: "ward-matter",
    notes: r.body,
  }));
  const baseAgendaData = agendaData || {};
  const mergedAgendaData = {
    ...baseAgendaData,
    roundTableItems: [...(baseAgendaData.roundTableItems || []), ...routedRoundTableItems],
  };
  const routedTopLevelItems = routedItems.map((r, idx) => ({
    order: idx + 1,
    title: r.summary || (r.body || "").slice(0, 60),
    duration: 5, type: "discussion",
    owner: r.fromName, notes: r.body,
    fromText: true, collaborationFlag: false,
  }));

  const saved = insert("bishopricAgendas", {
    id: randomUUID(),
    week: resolvedWeek,
    title: title || `Bishopric Meeting — ${resolvedWeek}`,
    status: status || "draft",
    agendaData: mergedAgendaData,
    items: routedTopLevelItems,
    generatedAt: new Date().toISOString(),
  });
  res.json(saved);
});

app.post("/api/bishopric/agendas/generate", async (req, res) => {
  const existingDraft = getAll("bishopricAgendas").find(a => a.status === "draft");
  if (existingDraft) {
    return res.status(409).json({ error: "A draft agenda already exists. Send or delete it before creating a new one." });
  }
  const week = req.body.week || getWeekKey();
  const bishopricMembers = getBishopricMembers();
  const pulseResponses = getAll("bishopricPulse").filter(r => r.week === week);
  const goals = getAll("bishopricGoals");
  const inboxItems = getAll("bishopricInbox").filter(i => !i.routed && (i.targetWeek === week || !i.targetWeek));

  // Fetch notes — prefer manual bishopricNotes (most recent, any week), fall back to
  // the most recent OneNote page received via the Make webhook.
  let notesText = "";
  const allNotes = getAll("bishopricNotes").sort((a, b) =>
    new Date(b.updatedAt || b.addedAt || 0) - new Date(a.updatedAt || a.addedAt || 0));
  const latestNote = allNotes[0];
  if (latestNote) {
    if (latestNote.text) notesText = latestNote.text;
    else if (latestNote.url) {
      try {
        const r = await fetch(latestNote.url);
        notesText = htmlToPlainText(await r.text()).slice(0, 3000);
      } catch { notesText = `[Notes URL provided but could not be fetched]`; }
    }
  }
  // Fall back to latest OneNote page from Make webhook if no manual notes set
  if (!notesText) {
    const oneNotePages = getAll("bishopricOneNotePages")
      .sort((a, b) => new Date(b.receivedAt) - new Date(a.receivedAt));
    if (oneNotePages.length > 0) {
      const latestPage = oneNotePages[0];
      notesText = `[From OneNote — "${latestPage.title}" (${latestPage.pageCreatedAt?.slice(0,10)})]

${latestPage.content}`.slice(0, 3000);
      console.log(`[ONENOTE] Using page "${latestPage.title}" for agenda generation`);
    }
  }

  try {
    const agenda = await generateBishopricAgenda({ pulseResponses, goals, weekKey: week, members: bishopricMembers, notesText, inboxItems });

    // Append any manually-routed round-table items for this week
    const routedItems = getAll("bishopricRoutedItems").filter(r => r.week === week);
    if (routedItems.length > 0) {
      const existingItems = agenda.items || [];
      const maxOrder = Math.max(0, ...existingItems.map(i => i.order));
      const closingIdx = existingItems.findIndex(i => i.type === "closing");
      const injected = await Promise.all(routedItems.map(async (r, idx) => ({
        order: maxOrder + idx + 1,
        title: r.summary || await summarizeInboxItem({ body: r.body, fromName: r.fromName }),
        duration: 5, type: "discussion",
        owner: r.fromName,
        notes: r.body,
        fromText: true, collaborationFlag: false,
      })));
      // Insert before closing prayer if it exists, otherwise append
      if (closingIdx !== -1) {
        existingItems.splice(closingIdx, 0, ...injected);
        existingItems.forEach((item, i) => { item.order = i + 1; });
        agenda.items = existingItems;
      } else {
        agenda.items = [...existingItems, ...injected];
      }
      agenda.totalMinutes = (agenda.totalMinutes || 75) + routedItems.length * 5;
    }

    const saved = insert("bishopricAgendas", {
      id: randomUUID(), week, ...agenda,
      agendaData: {
        openingPrayer: agenda.assignments?.openingPrayer || "",
        spiritualThought: agenda.assignments?.spiritualThought || "",
        closingPrayer: agenda.assignments?.closingPrayer || "",
        minutesNotes: notesText || "",
        calendarNotes: "",
        roundTableItems: (getAll("bishopricRoutedItems").filter(r => r.week === week)).map(r => ({
          id: randomUUID(), title: r.body.slice(0, 60), raisedBy: r.fromName, category: "ward-matter", notes: r.body,
        })),
      },
      generatedAt: new Date().toISOString(), status: "draft",
    });
    res.json(saved);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put("/api/bishopric/agendas/:id", (req, res) => {
  const updated = update("bishopricAgendas", req.params.id, { ...req.body, editedAt: new Date().toISOString() });
  if (!updated) return res.status(404).json({ error: "Not found" });
  res.json(updated);
});

app.post("/api/bishopric/agendas/:id/send", async (req, res) => {
  const agenda = getById("bishopricAgendas", req.params.id);
  if (!agenda) return res.status(404).json({ error: "Not found" });

  const a = agenda.assignments || {};
  const agendaData = agenda.agendaData || {};

  // Build section header lines — assignments get names, other sections just the title
  const sections = [];

  // Opening Prayer and Spiritual Thought with names
  if (a.openingPrayer || agendaData.openingPrayer)
    sections.push(`Opening Prayer — ${a.openingPrayer || agendaData.openingPrayer}`);
  if (a.spiritualThought || agendaData.spiritualThought)
    sections.push(`Spiritual Thought — ${a.spiritualThought || agendaData.spiritualThought}`);

  // Middle sections — title only, pulled from items or fixed labels
  const items = agenda.items || [];
  const skipTypes = new Set(["opening", "closing"]);
  const middleItems = items.filter(i => !skipTypes.has(i.type));
  if (middleItems.length > 0) {
    middleItems.forEach(i => sections.push(i.title));
  } else {
    // Fallback fixed sections if no items array
    sections.push("Review Sacrament Meeting Program");
    sections.push("Review Previous Minutes & Unresolved Items");
    sections.push("Discuss Ward Calendar");
    sections.push("Round Table Discussion");
  }

  // Closing Prayer with name
  if (a.closingPrayer || agendaData.closingPrayer)
    sections.push(`Closing Prayer — ${a.closingPrayer || agendaData.closingPrayer}`);

  const msg = [`📋 Bishopric Meeting ${agenda.week}`, ``, ...sections].join("\n");

  try {
    await sendToBishopric(msg);
    update("bishopricAgendas", agenda.id, { status: "sent", sentAt: new Date().toISOString() });
    res.json({ sent: 1, total: 1, results: [{ memberName: "Bishopric Group", success: true, gatewayEmail: "GroupMe" }] });
  } catch (err) {
    console.error(`[GROUPME ERROR] ${err.message}`);
    res.json({ sent: 0, total: 1, results: [{ memberName: "Bishopric Group", success: false, error: err.message, gatewayEmail: "GroupMe" }] });
  }
});

app.delete("/api/bishopric/agendas/:id", (req, res) => {
  remove("bishopricAgendas", req.params.id);
  res.json({ ok: true });
});

// Bishopric notes
app.get("/api/bishopric/notes", (req, res) => {
  const { week } = req.query;
  const all = getAll("bishopricNotes");
  res.json(week ? all.filter(n => n.week === week) : all);
});

app.post("/api/bishopric/notes", (req, res) => {
  const { url, text } = req.body;
  const week = req.body.week || getWeekKey();
  if (!url && !text) return res.status(400).json({ error: "url or text required" });
  const existing = getAll("bishopricNotes").find(n => n.week === week);
  if (existing) return res.json(update("bishopricNotes", existing.id, { url: url || null, text: text || null, updatedAt: new Date().toISOString() }));
  res.json(insert("bishopricNotes", { id: randomUUID(), week, url: url || null, text: text || null, addedAt: new Date().toISOString() }));
});

// ─── WARD COUNCIL ONENOTE WEBHOOK (receives pages from Make) ─────────────────
const WC_ONENOTE_WEBHOOK_SECRET = process.env.WC_ONENOTE_WEBHOOK_SECRET || "placid-rose-wc-onenote-2026";

app.post("/api/wardcouncil/onenote/webhook", (req, res) => {
  const { webhookSecret, title, content, createdAt } = req.body;

  if (webhookSecret !== WC_ONENOTE_WEBHOOK_SECRET) {
    console.warn("[ONENOTE-WC] Rejected webhook — bad secret");
    return res.status(401).json({ error: "Unauthorized" });
  }

  if (!content && !title) {
    return res.status(400).json({ error: "title or content required" });
  }

  // Strip HTML tags OneNote sends, collapse whitespace
  const plainText = htmlToPlainText(content);

  const page = insert("wardCouncilOneNotePages", {
    id: randomUUID(),
    title: title || "Untitled",
    content: plainText,
    receivedAt: new Date().toISOString(),
    pageCreatedAt: createdAt || new Date().toISOString(),
  });

  console.log(`[ONENOTE-WC] Stored page: "${page.title}" (${plainText.length} chars)`);
  res.json({ ok: true, id: page.id });
});

// Returns the most recently received Ward Council OneNote page
app.get("/api/wardcouncil/onenote/latest", (req, res) => {
  const pages = getAll("wardCouncilOneNotePages")
    .sort((a, b) => new Date(b.receivedAt) - new Date(a.receivedAt));
  if (pages.length === 0) return res.json(null);
  res.json(pages[0]);
});

// ─── HTML → PLAIN TEXT HELPER ─────────────────────────────────────────────────
// Converts OneNote HTML to readable plain text, preserving paragraph/list
// structure as newlines and decoding common HTML entities.
// Ward Business ("otherBusiness") used to be stored as a single string; it's
// now a list so multiple items can be tracked. Coerces either shape to an array.
function toBusinessArray(v) {
  if (Array.isArray(v)) return v.filter(x => typeof x === "string");
  if (typeof v === "string" && v.trim()) return [v];
  return [];
}

function htmlToPlainText(html) {
  return (html || "")
    // Block-level tags → newline before stripping
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n• ")
    // Strip remaining tags
    .replace(/<[^>]+>/g, "")
    // Decode HTML entities
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(dec))
    .replace(/&[a-z]+;/gi, " ")
    // Collapse runs of spaces (but preserve newlines)
    .replace(/[ \t]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    // Collapse 3+ newlines to 2
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ─── BISHOPRIC ONENOTE WEBHOOK (receives pages from Make) ────────────────────
const ONENOTE_WEBHOOK_SECRET = process.env.ONENOTE_WEBHOOK_SECRET || "placid-rose-onenote-2026";

// Debug endpoint — shows last 5 webhook attempts regardless of success/failure
app.get("/api/bishopric/onenote/debug", (req, res) => {
  const pages = getAll("bishopricOneNotePages")
    .sort((a, b) => new Date(b.receivedAt) - new Date(a.receivedAt));
  const lastAttempt = getAll("bishopricWebhookLog")
    .sort((a, b) => new Date(b.receivedAt) - new Date(a.receivedAt))
    .slice(0, 5);
  res.json({ storedPages: pages.length, lastAttempts: lastAttempt });
});

app.post("/api/bishopric/onenote/webhook", (req, res) => {
  // Log every attempt before any validation
  insert("bishopricWebhookLog", {
    id: randomUUID(),
    receivedAt: new Date().toISOString(),
    bodyKeys: Object.keys(req.body || {}),
    secretMatch: (req.body?.webhookSecret === ONENOTE_WEBHOOK_SECRET),
    hasContent: !!req.body?.content,
    hasTitle: !!req.body?.title,
    contentLength: (req.body?.content || "").length,
    titleValue: req.body?.title || null,
  });

  const { webhookSecret, title, content, createdAt } = req.body;

  if (webhookSecret !== ONENOTE_WEBHOOK_SECRET) {
    console.warn("[ONENOTE] Rejected webhook — bad secret");
    return res.status(401).json({ error: "Unauthorized" });
  }

  if (!content && !title) {
    return res.status(400).json({ error: "title or content required" });
  }

  const plainText = htmlToPlainText(content);

  const page = insert("bishopricOneNotePages", {
    id: randomUUID(),
    title: title || "Untitled",
    content: plainText,
    receivedAt: new Date().toISOString(),
    pageCreatedAt: createdAt || new Date().toISOString(),
  });

  console.log(`[ONENOTE] Stored page: "${page.title}" (${plainText.length} chars)`);
  res.json({ ok: true, id: page.id });
});

// Returns the most recently received OneNote page
app.get("/api/bishopric/onenote/latest", (req, res) => {
  const pages = getAll("bishopricOneNotePages")
    .sort((a, b) => new Date(b.receivedAt) - new Date(a.receivedAt));
  if (pages.length === 0) return res.json(null);
  res.json(pages[0]);
});

// Bishopric pulse
app.get("/api/bishopric/pulse", (req, res) => {
  const { week } = req.query;
  const all = getAll("bishopricPulse");
  res.json(week ? all.filter(r => r.week === week) : all);
});

// Bishopric inbox (routed SMS items)
app.get("/api/bishopric/inbox", (req, res) => {
  res.json(getAll("bishopricInbox").filter(i => !i.routed));
});

app.post("/api/bishopric/inbox/:id/dismiss", (req, res) => {
  const item = getById("bishopricInbox", req.params.id);
  if (!item) return res.status(404).json({ error: "Not found" });
  update("bishopricInbox", item.id, { routed: true, routedTo: "dismissed", routedAt: new Date().toISOString() });
  res.json({ ok: true });
});

app.post("/api/bishopric/inbox/:id/route", async (req, res) => {
  const { target } = req.body;
  const item = getById("bishopricInbox", req.params.id);
  if (!item) return res.status(404).json({ error: "Not found" });
  update("bishopricInbox", item.id, { routed: true, routedTo: target, routedAt: new Date().toISOString() });

  let summary = null;
  if (target === "bishopric") {
    const week = item.targetWeek || getWeekKey();

    // Interpret/condense the raw GroupMe message into a single agenda-ready
    // line. This is what shows up as the round-table item title and, in
    // turn, as the one-liner in the weekly outbound Bishopric message.
    summary = await summarizeInboxItem({ body: item.body, fromName: item.fromName });

    // Always persist as a round-table item for this week so the agenda
    // generator picks it up even if no agenda exists yet.
    insert("bishopricRoutedItems", {
      id: randomUUID(),
      week,
      body: item.body,
      summary,
      fromName: item.fromName,
      routedAt: new Date().toISOString(),
    });

    // Also append live to any existing agenda for this week
    const agendas = getAll("bishopricAgendas").filter(a => a.week === week);
    if (agendas.length > 0) {
      const agenda = agendas[0];
      const maxOrder = Math.max(0, ...(agenda.items || []).map(i => i.order));
      const items = [...(agenda.items || []), {
        order: maxOrder + 1, title: summary,
        duration: 5, type: "discussion", owner: item.fromName,
        notes: item.body, fromText: true, collaborationFlag: false,
      }];
      update("bishopricAgendas", agenda.id, { items });
    }
  } else if (target === "wardcouncil") {
    const week = getWeekKey();
    const agendas = getAll("agendas").filter(a => a.week === week);
    if (agendas.length > 0) {
      const agenda = agendas[0];
      const maxOrder = Math.max(0, ...(agenda.items || []).map(i => i.order));
      const items = [...(agenda.items || []), { order: maxOrder + 1, title: item.body.slice(0, 60), duration: 5, type: "discussion", owner: item.fromName, notes: item.body, fromText: true, collaborationFlag: false }];
      update("agendas", agenda.id, { items });
    }
  }
  res.json({ ok: true, summary });
});

// ─── SACRAMENT PROGRAM EDITS API ──────────────────────────────────────────────
// Returns GroupMe-sourced edits for a given Sunday (YYYY-MM-DD)
app.get("/api/sacrament/edits/:sundayKey", (req, res) => {
  const record = getAll("sacramentEdits").find(e => e.sundayKey === req.params.sundayKey);
  res.json(record || null);
});

// Manual save from the UI (supplements GroupMe edits)
app.put("/api/sacrament/edits/:sundayKey", (req, res) => {
  try {
    const { sundayKey } = req.params;
    const body = req.body;
    if (!body || typeof body !== "object") {
      return res.status(400).json({ error: "Invalid request body" });
    }
    // Sanitize — strip any non-serializable fields
    const safe = {
      announcements: Array.isArray(body.announcements) ? body.announcements.filter(a => typeof a === "string") : [],
      newMembers: Array.isArray(body.newMembers) ? body.newMembers.filter(a => typeof a === "string") : [],
      releasings: Array.isArray(body.releasings) ? body.releasings.map(r => typeof r === "object" ? r : {}) : [],
      sustainings: Array.isArray(body.sustainings) ? body.sustainings.map(s => typeof s === "object" ? s : {}) : [],
      otherBusiness: toBusinessArray(body.otherBusiness),
      conducting: typeof body.conducting === "string" ? body.conducting : "",
      lastUpdated: new Date().toISOString(),
    };
    const existing = getAll("sacramentEdits").find(e => e.sundayKey === sundayKey);
    if (existing) {
      const updated = update("sacramentEdits", existing.id, safe);
      return res.json(updated);
    } else {
      const inserted = insert("sacramentEdits", { id: randomUUID(), sundayKey, ...safe });
      return res.json(inserted);
    }
  } catch (err) {
    console.error("[SACRAMENT PUT]", err.message, err.stack);
    res.status(500).json({ error: err.message });
  }
});

// ─── CALENDAR API ─────────────────────────────────────────────────────────────
app.get("/api/calendar/debug", async (req, res) => {
  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  const serviceKey = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
  if (!calendarId) return res.json({ error: "GOOGLE_CALENDAR_ID not set" });
  if (!serviceKey) return res.json({ error: "GOOGLE_SERVICE_ACCOUNT_KEY not set" });
  try {
    const key = JSON.parse(serviceKey);
    res.json({ calendarId, serviceAccountEmail: key.client_email, keyType: key.type, ok: true });
  } catch (err) {
    res.json({ error: "Failed to parse GOOGLE_SERVICE_ACCOUNT_KEY: " + err.message });
  }
});

app.get("/api/calendar/events", async (req, res) => {
  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  const serviceKey = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;

  if (!calendarId || !serviceKey) {
    return res.json(getAll("calendarEvents"));
  }

  try {
    const { google } = await import("googleapis");
    const key = JSON.parse(serviceKey);
    const auth = new google.auth.GoogleAuth({ credentials: key, scopes: ["https://www.googleapis.com/auth/calendar"] });
    const calendar = google.calendar({ version: "v3", auth });
    const now = new Date();
    const response = await calendar.events.list({
      calendarId,
      timeMin: new Date(now.getFullYear(), now.getMonth() - 1, 1).toISOString(),
      timeMax: new Date(now.getFullYear(), now.getMonth() + 3, 0).toISOString(),
      singleEvents: true,
      orderBy: "startTime",
      maxResults: 500,
    });
    const events = (response.data.items || []).map(ev => ({
      id: ev.id,
      title: ev.summary || "Untitled",
      start: ev.start?.dateTime || ev.start?.date,
      end: ev.end?.dateTime || ev.end?.date,
      location: ev.location || "",
      description: ev.description || "",
      color: "#C9A84C",
    }));
    res.json(events);
  } catch (err) {
    console.error("[CALENDAR]", err.message);
    res.json({ error: err.message, events: [] });
  }
});

app.post("/api/calendar/events", async (req, res) => {
  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  const serviceKey = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;

  if (!calendarId || !serviceKey) {
    const ev = insert("calendarEvents", { id: randomUUID(), ...req.body, createdAt: new Date().toISOString() });
    return res.json(ev);
  }

  try {
    const { google } = await import("googleapis");
    const key = JSON.parse(serviceKey);
    const auth = new google.auth.GoogleAuth({ credentials: key, scopes: ["https://www.googleapis.com/auth/calendar"] });
    const calendar = google.calendar({ version: "v3", auth });
    const { title, start, end, location, description } = req.body;
    const toISO = (dt) => {
      if (!dt) return undefined;
      if (dt.includes("T") && !dt.includes("Z") && !dt.match(/[+-]\d{2}:\d{2}$/)) {
        return new Date(dt).toISOString();
      }
      return dt;
    };
    const response = await calendar.events.insert({
      calendarId,
      requestBody: {
        summary: title, location, description,
        start: { dateTime: toISO(start), timeZone: "America/Denver" },
        end: { dateTime: toISO(end || start), timeZone: "America/Denver" },
      },
    });
    res.json({ id: response.data.id, title, start, end, location, description });
  } catch (err) {
    console.error("[CALENDAR]", err.message);
    res.status(500).json({ error: err.message });
  }
});

app.put("/api/calendar/events/:id", async (req, res) => {
  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  const serviceKey = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;

  if (!calendarId || !serviceKey) {
    const updated = update("calendarEvents", req.params.id, req.body);
    return res.json(updated);
  }

  try {
    const { google } = await import("googleapis");
    const key = JSON.parse(serviceKey);
    const auth = new google.auth.GoogleAuth({ credentials: key, scopes: ["https://www.googleapis.com/auth/calendar"] });
    const calendar = google.calendar({ version: "v3", auth });
    const { title, start, end, location, description } = req.body;
    // Ensure full ISO datetime — datetime-local inputs omit timezone offset
    const toISO = (dt) => {
      if (!dt) return undefined;
      if (dt.includes("T") && !dt.includes("Z") && !dt.match(/[+-]\d{2}:\d{2}$/)) {
        return new Date(dt).toISOString();
      }
      return dt;
    };
    await calendar.events.update({
      calendarId, eventId: req.params.id,
      requestBody: {
        summary: title, location, description,
        start: { dateTime: toISO(start), timeZone: "America/Denver" },
        end: { dateTime: toISO(end || start), timeZone: "America/Denver" },
      },
    });
    res.json({ id: req.params.id, ...req.body });
  } catch (err) {
    console.error("[CALENDAR]", err.message);
    res.status(500).json({ error: err.message });
  }
});

app.delete("/api/calendar/events/:id", async (req, res) => {
  const calendarId = process.env.GOOGLE_CALENDAR_ID;
  const serviceKey = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;

  if (!calendarId || !serviceKey) {
    remove("calendarEvents", req.params.id);
    return res.json({ ok: true });
  }

  try {
    const { google } = await import("googleapis");
    const key = JSON.parse(serviceKey);
    const auth = new google.auth.GoogleAuth({ credentials: key, scopes: ["https://www.googleapis.com/auth/calendar"] });
    const calendar = google.calendar({ version: "v3", auth });
    await calendar.events.delete({ calendarId, eventId: req.params.id });
    res.json({ ok: true });
  } catch (err) {
    console.error("[CALENDAR]", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── MISSION PLAN API ─────────────────────────────────────────────────────────
app.get("/api/mission-plan", (req, res) => {
  const plans = getAll("missionPlan");
  res.json(plans.length > 0 ? plans[0] : {});
});

app.put("/api/mission-plan", (req, res) => {
  const plans = getAll("missionPlan");
  if (plans.length > 0) {
    const updated = update("missionPlan", plans[0].id, { ...req.body, updatedAt: new Date().toISOString() });
    return res.json(updated);
  }
  const created = insert("missionPlan", { ...req.body, id: randomUUID(), createdAt: new Date().toISOString() });
  res.json(created);
});

app.post("/api/mission-plan/suggest", async (req, res) => {
  const { type, id, plan } = req.body;
  try {
    const suggestions = await suggestMissionActions({ type, id, plan, pulseResponses: getAll("pulseResponses"), goals: getAll("goals") });
    res.json({ suggestions });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── MINUTES API ──────────────────────────────────────────────────────────────
app.get("/api/minutes", (req, res) => {
  const { week } = req.query;
  const all = getAll("minutes");
  res.json(week ? all.filter(m => m.week === week) : all);
});

app.post("/api/minutes", (req, res) => {
  const { week, url, text } = req.body;
  if (!week || (!url && !text)) return res.status(400).json({ error: "week and either url or text required" });
  // Replace any existing entry for this week
  const existing = getAll("minutes").find(m => m.week === week);
  if (existing) {
    const updated = update("minutes", existing.id, { url: url || null, text: text || null, updatedAt: new Date().toISOString() });
    return res.json(updated);
  }
  const entry = insert("minutes", {
    id: randomUUID(),
    week,
    url: url || null,
    text: text || null,
    addedAt: new Date().toISOString(),
  });
  res.json(entry);
});

app.delete("/api/minutes/:id", (req, res) => {
  remove("minutes", req.params.id);
  res.json({ ok: true });
});

// ─── PRAYER LIST (Bishopric) ──────────────────────────────────────────────────
registerPrayerRoutes(app);

// ─── MEMBER CALLINGS (Bishopric) ──────────────────────────────────────────────
registerCallingsRoutes(app);

// ─── DASHBOARD META API ────────────────────────────────────────────────────────
app.get("/api/week", (req, res) => res.json({ week: getWeekKey() }));
app.get("/api/sent-pulses", (req, res) => res.json(getAll("sentPulses")));

// ─── SIMPLE KEY/VALUE CONFIG (e.g. associated OneNote notebook URLs) ─────────
// These used to live only in localStorage, which meant an association made
// on one device/browser (e.g. desktop) simply didn't exist on another (e.g.
// mobile) — there was nothing shared to read. Storing them server-side makes
// them consistent everywhere, the same as every other piece of ward data.
app.get("/api/config/:key", (req, res) => {
  const rec = getAll("appConfig").find(c => c.key === req.params.key);
  res.json({ key: req.params.key, value: rec ? rec.value : null });
});

app.put("/api/config/:key", (req, res) => {
  const { value } = req.body;
  if (typeof value !== "string") return res.status(400).json({ error: "value must be a string" });
  const existing = getAll("appConfig").find(c => c.key === req.params.key);
  const saved = existing
    ? update("appConfig", existing.id, { value, updatedAt: new Date().toISOString() })
    : insert("appConfig", { id: randomUUID(), key: req.params.key, value, updatedAt: new Date().toISOString() });
  res.json(saved);
});

// ─── CRON: Send weekly pulse every Wednesday at 9am ───────────────────────────
cron.schedule("0 9 * * 3", async () => {
  console.log("[CRON] Sending weekly pulse to Ward Council group...");
  try {
    await sendPulse();
    insert("sentPulses", {
      id: randomUUID(), week: getWeekKey(),
      sentAt: new Date().toISOString(), via: "groupme", auto: true,
    });
    console.log("[CRON] Ward Council pulse sent");
  } catch (err) {
    console.error(`[CRON] Pulse failed: ${err.message}`);
  }
}, { timezone: "America/Denver" });

// ─── CRON: Bishopric pulse every Thursday at 9am ──────────────────────────────
cron.schedule("0 9 * * 4", async () => {
  console.log("[CRON] Sending bishopric pulse...");
  try {
    await sendBishopricPulse();
    console.log("[CRON] Bishopric pulse sent");
  } catch (err) {
    console.error(`[CRON] Bishopric pulse failed: ${err.message}`);
  }
}, { timezone: "America/Denver" });

// ─── CRON: Send bishopric agenda every Saturday at 8am ───────────────────────
cron.schedule("0 8 * * 6", async () => {
  console.log("[CRON] Sending bishopric agenda...");
  const week = getWeekKey();
  const agendas = getAll("bishopricAgendas").filter(a => a.week === week && a.status === "draft");
  if (agendas.length === 0) { console.log("[CRON] No draft bishopric agenda for this week"); return; }
  const agenda = agendas[0];
  const a = agenda.assignments || {};
  const itemLines = (agenda.items || []).map(i => `${i.order}. ${i.title} (${i.duration} min) — ${i.owner}`);
  const msg = [
    `📋 Bishopric Meeting ${agenda.week}`,
    ``,
    a.openingPrayer    ? `Opening Prayer: ${a.openingPrayer}`    : null,
    a.spiritualThought ? `Spiritual Thought: ${a.spiritualThought}` : null,
    a.closingPrayer    ? `Closing Prayer: ${a.closingPrayer}`    : null,
    ``,
    ...itemLines,
  ].filter(s => s !== null).join("\n");
  try {
    await sendToBishopric(msg);
    update("bishopricAgendas", agenda.id, { status: "sent", sentAt: new Date().toISOString() });
    console.log("[CRON] Bishopric agenda sent");
  } catch (err) {
    console.error(`[CRON] Bishopric agenda failed: ${err.message}`);
  }
}, { timezone: "America/Denver" });

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => console.log(`Ward Council server running on port ${PORT}`));
