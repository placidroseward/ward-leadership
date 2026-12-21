// Read and write events on the bishopric's calendars for server-side
// features (youth interviews). Uses the same Google service account and
// calendar ids as the Calendar tab; without Google credentials, events live in
// the local database exactly as the Calendar tab keeps them.
import { randomUUID } from "crypto";
import { getAll, insert, update, remove, getById } from "./storage.js";
import { CALENDARS } from "../../security/permissions.js";

const googleOn = () => !!process.env.GOOGLE_SERVICE_ACCOUNT_KEY && !!process.env.GOOGLE_CALENDAR_ID;
const calId = (key) => process.env[CALENDARS.find(c => c.key === key)?.env || ""] || "";
export const calendarAvailable = (key) => !googleOn() || !!calId(key);

let client = null;
async function google() {
  if (client) return client;
  const { google: g } = await import("googleapis");
  const auth = new g.auth.GoogleAuth({ credentials: JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_KEY), scopes: ["https://www.googleapis.com/auth/calendar"] });
  client = g.calendar({ version: "v3", auth });
  return client;
}

function normalize(e) {
  const allDay = !!e.allDay || /^\d{4}-\d{2}-\d{2}$/.test(e.start || "");
  return {
    id: e.id, title: e.title || "", allDay,
    startMs: allDay ? Date.parse(e.start + "T00:00:00Z") : Date.parse(e.start),
    endMs: allDay ? Date.parse((e.end || e.start) + "T00:00:00Z") : Date.parse(e.end || e.start),
    startDate: allDay ? e.start : null, endDate: allDay ? (e.end || null) : null,
    interviewerUserId: e.interviewerUserId || null, youthApptId: e.youthApptId || null,
  };
}

export async function listEvents(key, fromMs, toMs) {
  if (!googleOn()) {
    return getAll("calendarEvents").filter(e => (e.calendarKey || "ward") === key).map(normalize)
      .filter(e => e.endMs >= fromMs && e.startMs <= toMs);
  }
  if (!calId(key)) return [];
  const cal = await google();
  const r = await cal.events.list({
    calendarId: calId(key), timeMin: new Date(fromMs).toISOString(), timeMax: new Date(toMs).toISOString(),
    singleEvents: true, orderBy: "startTime", maxResults: 500,
  });
  return (r.data.items || []).filter(ev => ev.status !== "cancelled" && ev.transparency !== "transparent").map(ev => normalize({
    id: ev.id, title: ev.summary,
    start: ev.start?.dateTime || ev.start?.date, end: ev.end?.dateTime || ev.end?.date,
    interviewerUserId: ev.extendedProperties?.private?.interviewerUserId,
    youthApptId: ev.extendedProperties?.private?.youthApptId,
  }));
}

function googleBody(ev) {
  return {
    summary: ev.title, description: ev.description || "", location: ev.location || "",
    start: { dateTime: new Date(ev.startMs).toISOString(), timeZone: "America/Denver" },
    end: { dateTime: new Date(ev.endMs).toISOString(), timeZone: "America/Denver" },
    extendedProperties: { private: { interviewerUserId: ev.interviewerUserId || "", youthApptId: ev.youthApptId || "" } },
  };
}

export async function createEvent(key, ev) {
  if (!googleOn()) {
    const saved = insert("calendarEvents", {
      id: randomUUID(), calendarKey: key, title: ev.title, description: ev.description || "", location: ev.location || "",
      start: new Date(ev.startMs).toISOString(), end: new Date(ev.endMs).toISOString(),
      interviewerUserId: ev.interviewerUserId || null, youthApptId: ev.youthApptId || null,
      createdAt: new Date().toISOString(), createdBy: "youth-interviews",
    });
    return saved.id;
  }
  const cal = await google();
  const r = await cal.events.insert({ calendarId: calId(key), requestBody: googleBody(ev) });
  return r.data.id;
}

export async function updateEvent(key, id, ev) {
  if (!id) return createEvent(key, ev);
  if (!googleOn()) {
    if (!getById("calendarEvents", id)) return createEvent(key, ev);
    update("calendarEvents", id, {
      title: ev.title, description: ev.description || "", location: ev.location || "",
      start: new Date(ev.startMs).toISOString(), end: new Date(ev.endMs).toISOString(),
    });
    return id;
  }
  const cal = await google();
  try {
    await cal.events.update({ calendarId: calId(key), eventId: id, requestBody: googleBody(ev) });
    return id;
  } catch (err) {
    if ((err.code || err.response?.status) === 404 || (err.code || err.response?.status) === 410) return createEvent(key, ev);
    throw err;
  }
}

export async function deleteEvent(key, id) {
  if (!id) return;
  if (!googleOn()) { remove("calendarEvents", id); return; }
  const cal = await google();
  try { await cal.events.delete({ calendarId: calId(key), eventId: id }); }
  catch (err) { if (![404, 410].includes(err.code || err.response?.status)) throw err; }
}
