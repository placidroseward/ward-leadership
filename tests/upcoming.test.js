import { test } from "node:test";
import assert from "node:assert/strict";
import { upcomingEvents } from "../src/lib/upcoming.js";

const ev = (title, start, end, calendarKey) => ({ id: title + calendarKey, title, start, end, calendarKey });

test("Home upcoming list merges all calendars in time order and drops duplicates", () => {
  const now = new Date("2026-12-06T05:36:00Z"); // Saturday 10:36 PM in Denver
  const list = [
    ev("Ward Council", "2026-12-06T11:30:00-07:00", "2026-12-06T12:30:00-07:00", "ward"),
    ev("Bishopric Meeting", "2026-12-06T07:30:00-07:00", "2026-12-06T08:30:00-07:00", "counselor"),
    ev("Bishopric Meeting", "2026-12-06T07:30:00-07:00", "2026-12-06T08:30:00-07:00", "bishop_appointments"),
    ev("Church", "2026-12-06T09:00:00-07:00", "2026-12-06T11:00:00-07:00", "bishop_appointments"),
    ev("Shane Toponce- Setting Apart", "2026-12-06T11:00:00-07:00", "2026-12-06T11:15:00-07:00", "bishop_appointments"),
    ev("Shane Toponce - Setting Apart", "2026-12-06T11:00:00-07:00", "2026-12-06T11:15:00-07:00", "counselor"),
    ev("Lara Shaw", "2026-12-06T11:15:00-07:00", "2026-12-06T11:30:00-07:00", "bishop_appointments"),
    ev("Earlier today", "2026-12-05T18:00:00-07:00", "2026-12-05T19:00:00-07:00", "ward"),
  ];
  assert.deepEqual(upcomingEvents(list, now).map(x => x.e.title),
    ["Bishopric Meeting", "Church", "Shane Toponce- Setting Apart", "Lara Shaw", "Ward Council"]);
});

test("an all-day event stays listed through its day", () => {
  const now = new Date(2026, 11, 6, 15, 0);
  const out = upcomingEvents([ev("Review", "2026-12-06", "2026-12-07", "counselor")], now);
  assert.equal(out.length, 1);
});
