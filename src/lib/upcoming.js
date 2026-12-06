// Picks the next few events for the Home "Upcoming schedule" list.

// All-day events come as "YYYY-MM-DD"; read those as local dates (new Date()
// would treat them as UTC midnight, which is the evening before in Denver).
function parseWhen(raw) {
  if (!raw) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(raw);
  return isNaN(d) ? null : d;
}
const rawOf = (v) => (typeof v === "object" ? (v?.dateTime || v?.date) : v);
export const startOf = (ev) => parseWhen(rawOf(ev.start));
function endOf(ev, start) {
  const end = parseWhen(rawOf(ev.end));
  if (end) return end;
  const allDay = typeof rawOf(ev.start) === "string" && !rawOf(ev.start).includes("T");
  return new Date(start.getTime() + (allDay ? 24 * 3600e3 : 60 * 60e3));
}
// The same meeting is often on more than one calendar (e.g. Bishopric Meeting
// on both the Bishop's and the Counselor calendar); show it once.
const sameEventKey = (e, d) => `${d.getTime()}|${String(e.title || "").toLowerCase().replace(/[^a-z0-9]/g, "")}`;

const UPCOMING_COUNT = 5;

// Everything still ahead (or happening now) across all of this person's
// calendars, in time order, with duplicates merged.
export function upcomingEvents(list, now = new Date()) {
  const seen = new Set();
  return list
    .map(e => ({ e, d: startOf(e) }))
    .filter(x => x.d && endOf(x.e, x.d) > now)
    .sort((a, b) => a.d - b.d)
    .filter(({ e, d }) => {
      const k = sameEventKey(e, d);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, UPCOMING_COUNT);
}
