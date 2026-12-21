// ─── Speaker suggestions: pure logic ─────────────────────────────────────────
// Who to ask to speak on a given Sunday. The usual meeting is a youth speaker
// followed by two adults. No database or Google calls here.
import { ageOn, daysBetween, addDays, buildFamilies, formatDisplayDate } from "./prayerList.js";

// Someone who has never spoken ranks ahead of everyone who has.
const NEVER_DAYS = 100000;
// A husband or wife counts as having waited a quarter longer than they have:
// enough to pair couples who are close in line, not enough to jump the line.
const SPOUSE_BOOST = 1.25;
const RECENT_DAYS = 365;

// Mother's Day is the 2nd Sunday of May; Father's Day the 3rd Sunday of June.
export function parentsDay(sunday) {
  const [, m, d] = sunday.split("-").map(Number);
  if (m === 5 && d >= 8 && d <= 14) return "mothers";
  if (m === 6 && d >= 15 && d <= 21) return "fathers";
  return null;
}

// Youth: turns 12 in that calendar year or is older, and is not yet 18.
export function speakerGroup(m, sunday) {
  if (m.birthDate) {
    if (ageOn(m.birthDate, sunday) >= 18) return "adult";
    return +sunday.slice(0, 4) - +m.birthDate.slice(0, 4) >= 12 ? "youth" : "child";
  }
  if (m.directoryAge == null) return null;
  return m.directoryAge >= 18 ? "adult" : m.directoryAge >= 12 ? "youth" : "child";
}

export const STAKE_CALLING = /\b(stake\s+president|stake\s+presidency|high\s+council(or|lor)?)\b/i;
export const BISHOPRIC_CALLING = /^(bishop|bishopric\s+(first|second)\s+counselor)$/i;

// "Active", "Inactive", "Semi-active", "Moved"... as typed in the speaker tabs.
export function readStatus(text) {
  const s = String(text || "").trim();
  if (!s || /^graduated$/i.test(s)) return null;
  return /^active$/i.test(s) ? "active" : "inactive";
}

export function speakingSummary(m, today) {
  const dates = (m.speakingHistory || []).map(h => h.date).sort();
  const past = dates.filter(d => d <= today);
  const last = past[past.length - 1] || null;
  return { lastSpoke: last, daysSinceSpoke: last ? daysBetween(last, today) : null, speakScheduled: dates.find(d => d > today) || null };
}

// Active or not, and how we know. What someone sets in the app wins, then
// Youth Interviews, then the speaker tabs, then having prayed or spoken lately.
export function activityOf(m, today) {
  if (m.activity) return { value: m.activity, source: "set here" };
  if (m.youthStatus) return { value: m.youthStatus, source: "Youth Interviews" };
  if (m.sheetStatus) return { value: m.sheetStatus, source: "speaker tabs" };
  const since = addDays(today, -RECENT_DAYS);
  if ([...(m.prayerHistory || []), ...(m.speakingHistory || [])].some(h => h.date >= since)) return { value: "active", source: "prayed or spoke in the last year" };
  return { value: null, source: null };
}

// Reasons someone isn't asked to speak, whatever the week.
export function speakingExclusions(m, { today, bishopricIds, stakeIds }) {
  const r = [];
  if (m.unable) r.push("Unable/Unwilling");
  if (m.unableSpeak) r.push("Won't speak");
  if (m.deferredUntil && m.deferredUntil > today) r.push("Deferred");
  if (m.inDirectory === false) r.push("Not in directory");
  if (bishopricIds?.has(m.id)) r.push("Bishopric");
  if (m.stakeCalling || stakeIds?.has(m.id)) r.push("Stake Presidency or High Council");
  if (activityOf(m, today).value === "inactive") r.push("Not active");
  return r;
}

// slots: { 1, 2, 3 } → { raw, open, memberId }
export function suggestSpeakers({ members, sunday, today, slots, highCouncil = false, prayingIds = new Set(), declines = new Set(), bishopricIds, stakeIds }) {
  const day = parentsDay(sunday);
  const familyOf = buildFamilies(members);
  const info = new Map(members.map(m => {
    const s = speakingSummary(m, today);
    return [m.id, { ...s, group: speakerGroup(m, sunday), age: ageOn(m.birthDate, sunday) ?? m.directoryAge ?? null, wait: s.daysSinceSpoke ?? NEVER_DAYS }];
  }));
  const speakingNow = new Set(Object.values(slots).map(s => s.memberId).filter(Boolean));
  const counts = {};
  const ready = [], unknown = [];
  for (const m of members) {
    const i = info.get(m.id);
    if (i.group !== "youth" && i.group !== "adult") continue;
    const why = speakingExclusions(m, { today, bishopricIds, stakeIds });
    if (speakingNow.has(m.id)) why.push("Already speaking this week");
    else if (i.speakScheduled) why.push("Already scheduled to speak");
    if (prayingIds.has(m.id)) why.push("Praying this week");
    if (declines.has(m.id)) why.push("Declined this week");
    if (i.group === "adult" && ((day === "mothers" && m.gender !== "M") || (day === "fathers" && m.gender !== "F"))) {
      why.push(day === "mothers" ? "Mother's Day: men only" : "Father's Day: women only");
    }
    if (why.length) { for (const w of why) counts[w] = (counts[w] || 0) + 1; continue; }
    (activityOf(m, today).value === "active" ? ready : unknown).push(m);
  }

  const byWait = (a, b) => info.get(b.id).wait - info.get(a.id).wait || a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName);
  ready.sort(byWait); unknown.sort(byWait);
  const of = (list, group) => list.filter(m => info.get(m.id).group === group);
  const adults = of(ready, "adult");

  // The directory has no household data, so couples are inferred from family,
  // gender and age. A family label on the list corrects a wrong guess.
  const couple = (a, b) => a.id !== b.id && familyOf.get(a.id) === familyOf.get(b.id)
    && a.gender && b.gender && a.gender !== b.gender
    && info.get(a.id).group === "adult" && info.get(b.id).group === "adult"
    && Math.abs((info.get(a.id).age ?? 0) - (info.get(b.id).age ?? 0)) <= 15;
  // The best second speaker to go with someone.
  const partnerFor = (a, used = new Set()) => adults.filter(b => b.id !== a.id && !used.has(b.id))
    .map(b => ({ b, score: info.get(b.id).wait * (couple(a, b) ? SPOUSE_BOOST : 1) }))
    .sort((x, y) => y.score - x.score)[0]?.b || null;

  const describe = (m) => {
    const i = info.get(m.id);
    return {
      id: m.id, name: m.displayName, fullName: m.fullName, gender: m.gender, age: i.age, phone: m.phone, email: m.email,
      lastSpoke: i.lastSpoke, daysSinceSpoke: i.daysSinceSpoke,
      reason: i.lastSpoke ? `Last spoke ${i.daysSinceSpoke} days ago (${formatDisplayDate(i.lastSpoke)})` : "No talk on record since 2020",
    };
  };

  const openAdults = [2, 3].filter(n => slots[n].open);
  const pairs = [];
  if (!highCouncil && openAdults.length === 2) {
    const used = new Set();   // nobody appears in two options
    for (const a of adults) {
      if (pairs.length >= 3) break;
      if (used.has(a.id)) continue;
      const b = partnerFor(a, used);
      used.add(a.id); if (b) used.add(b.id);
      pairs.push({ reason: b && couple(a, b) ? "Likely husband and wife" : "Next in line", people: [a, b].filter(Boolean).map(describe) });
    }
  } else if (!highCouncil && openAdults.length === 1) {
    const other = members.find(m => m.id === slots[openAdults[0] === 2 ? 3 : 2].memberId);
    const first = other ? partnerFor(other) : adults[0];
    if (first) pairs.push({ reason: other && couple(other, first) ? `Likely married to ${other.fullName}, who is also speaking` : "Next in line", people: [describe(first)] });
  }

  return {
    sunday, day, highCouncil,
    slots: Object.fromEntries(Object.entries(slots).map(([n, s]) => [n, { raw: s.raw, open: s.open }])),
    youth: of(ready, "youth").slice(0, 10).map(describe),
    pairs,
    adults: highCouncil ? [] : adults.slice(0, 15).map(describe),
    unknown: { youth: of(unknown, "youth").slice(0, 10).map(describe), adults: highCouncil ? [] : of(unknown, "adult").slice(0, 10).map(describe) },
    unknownCount: unknown.length,
    counts,
  };
}
