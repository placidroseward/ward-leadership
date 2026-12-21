import Anthropic from "@anthropic-ai/sdk";
import { ORGANIZATIONS } from "../data/council.js";

let client;
function getClient() {
  if (!client) client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return client;
}

// Pick a random member from a list, excluding already-picked ones
function pickRandom(members, exclude = []) {
  const pool = members.filter(m => !exclude.includes(m.id));
  if (pool.length === 0) return members[0];
  return pool[Math.floor(Math.random() * pool.length)];
}

// Build the three fixed opening/closing items with randomly assigned members
function buildFixedItems(members) {
  const assigned = [];

  const spiritualThoughtMember = pickRandom(members, []);
  assigned.push(spiritualThoughtMember.id);

  const openingPrayerMember = pickRandom(members, assigned);
  assigned.push(openingPrayerMember.id);

  const closingPrayerMember = pickRandom(members, assigned);

  return {
    openingPrayer: openingPrayerMember.name,
    spiritualThought: spiritualThoughtMember.name,
    closingPrayer: closingPrayerMember.name,
  };
}

export async function generateAgenda({ pulseResponses, goals, weekKey, members = [], minutesText = "" }) {
  const orgNames = Object.entries(ORGANIZATIONS).filter(([k]) => k !== "asst_exec_secretary").map(([, o]) => o.name).join(", ");

  // Format pulse responses for the prompt
  const responseSummary = pulseResponses.map((r) => `
**${r.memberName} (${r.org})**
- Members needing help: ${r.q1 || "Nothing reported"}
- Needs other orgs could help with: ${r.q2 || "Nothing reported"}
- Wins/Updates: ${r.q3 || "Nothing reported"}
`).join("\n");

  const activeGoals = goals.filter((g) => g.status !== "completed");
  const goalsSummary = activeGoals.length > 0
    ? activeGoals.map((g) => `- ${g.title} (${g.orgs.join(", ")}): ${g.progress}`).join("\n")
    : "No active collaborative goals yet.";

  // Assign fixed roles randomly from the member list
  const memberList = members.length > 0 ? members : [];
  const fixed = memberList.length >= 3
    ? buildFixedItems(memberList)
    : { openingPrayer: "Council Member", spiritualThought: "Council Member", closingPrayer: "Council Member" };

  // Attendance context for the prompt
  const attendanceNote = `
## Attendance Notes:
- The Bishopric (Bishop, First Counselor, Second Counselor) and Executive Secretary attend every meeting.
- Other organizations will have their president present, or a counselor/secretary representing them if the president cannot attend.
- Pre-assigned roles for this meeting:
  - Opening Prayer: ${fixed.openingPrayer}
  - Spiritual Thought: ${fixed.spiritualThought}
  - Closing Prayer: ${fixed.closingPrayer}
`;

  const minutesSection = minutesText
    ? `## Previous Meeting Minutes (provided by Ward Clerk):\n${minutesText}\n\nNote: Include a "Minutes Review" agenda item (3 min) owned by the Ward Clerk to approve the previous minutes.`
    : `## Previous Meeting Minutes:\nNone provided for this week.`;

  const prompt = `You are an assistant helping an Executive Secretary prepare a Ward Council meeting agenda for a congregation of The Church of Jesus Christ of Latter-day Saints.

The Ward Council organizations are: ${orgNames}.

Ward Council meets for ONE HOUR, twice per month. Members are volunteers with limited time. The council should not just "go around the room" — instead, the agenda should prioritize collaborative opportunities, shared concerns, and meaningful discussion.

${attendanceNote}

${minutesSection}

## This Week's Pulse Responses (Week ${weekKey}):
${responseSummary || "No responses received yet."}

## Active Collaborative Goals:
${goalsSummary}

## Your Task:
Generate a structured Ward Council agenda. The first three items and last item are FIXED and must appear exactly as follows — do not change the owners or titles:

Item 1: Opening Prayer (1 min) — owner: "${fixed.openingPrayer}" — type: "opening"
Item 2: Spiritual Thought (3 min) — owner: "${fixed.spiritualThought}" — type: "opening" — notes: "Share a brief scripture or thought relevant to the council's work"
Item 3: Welcome & Agenda Review (2 min) — owner: "Bishop" — type: "opening"

Then add the main agenda body:
- Identify CROSS-ORGANIZATION THEMES where multiple orgs mentioned the same family, need, or opportunity. These are highest priority.
- Brief reports and action items per organization
- Collaboration opportunities
- Updates on active goals

Last item must always be:
Closing Prayer — owner: "${fixed.closingPrayer}" — type: "closing" — duration: 1 min

All items together must fit within 60 minutes total. Use plain language.

At the end add "AI INSIGHTS" with 2-3 observations about patterns across the responses.

Return only valid JSON in this exact shape:
{
  "title": "Ward Council Agenda — Week ${weekKey}",
  "totalMinutes": 60,
  "assignments": {
    "openingPrayer": "${fixed.openingPrayer}",
    "spiritualThought": "${fixed.spiritualThought}",
    "closingPrayer": "${fixed.closingPrayer}"
  },
  "crossOrgThemes": [{ "theme": "...", "orgsInvolved": [...], "summary": "..." }],
  "items": [
    {
      "order": 1,
      "title": "...",
      "duration": 1,
      "type": "opening|discussion|report|action|closing",
      "owner": "...",
      "notes": "...",
      "collaborationFlag": false
    }
  ],
  "insights": ["...", "...", "..."]
}`;

  const response = await getClient().messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 2000,
    messages: [{ role: "user", content: prompt }],
  });

  const text = response.content.map((b) => b.text || "").join("");
  const clean = text.replace(/```json|```/g, "").trim();

  try {
    return JSON.parse(clean);
  } catch {
    return {
      title: `Ward Council Agenda — Week ${weekKey}`,
      totalMinutes: 60,
      assignments: fixed,
      crossOrgThemes: [],
      items: [
        { order: 1, title: "Opening Prayer", duration: 1, type: "opening", owner: fixed.openingPrayer, notes: "", collaborationFlag: false },
        { order: 2, title: "Spiritual Thought", duration: 3, type: "opening", owner: fixed.spiritualThought, notes: "Share a brief scripture or thought", collaborationFlag: false },
        { order: 3, title: "Welcome & Agenda Review", duration: 2, type: "opening", owner: "Bishop", notes: "", collaborationFlag: false },
        { order: 4, title: "Council Discussion", duration: 53, type: "discussion", owner: "Bishop", notes: text, collaborationFlag: false },
        { order: 5, title: "Closing Prayer", duration: 1, type: "closing", owner: fixed.closingPrayer, notes: "", collaborationFlag: false },
      ],
      insights: [],
    };
  }
}

export async function summarizeMemberResponse(raw) {
  const response = await getClient().messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 300,
    messages: [{
      role: "user",
      content: `Summarize this Ward Council pulse response in 1-2 sentences, preserving the key facts. Be concise and factual.\n\nResponse: "${raw}"`,
    }],
  });
  return response.content[0]?.text || raw;
}

// Interprets a raw Bishopric GroupMe message and condenses it into a single
// agenda-ready line (title-cased, no quotes, action-oriented where possible).
// Falls back to a plain truncation if the API call fails so the round-table
// item still gets a title.
export async function summarizeInboxItem({ body, fromName }) {
  const fallback = body.length > 60 ? `${body.slice(0, 57)}...` : body;
  try {
    const response = await getClient().messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 60,
      messages: [{
        role: "user",
        content: `You are helping an Executive Secretary prepare a Bishopric Meeting agenda. A bishopric member sent a GroupMe message that needs to become one short agenda line.

Message from ${fromName}: "${body}"

Write ONE line (under 12 words) that captures what this item is about, suitable for a printed/texted agenda. No quotes, no trailing period, no preamble — just the line itself.`,
      }],
    });
    const text = (response.content[0]?.text || "").trim().replace(/^["']|["']$/g, "");
    return text || fallback;
  } catch {
    return fallback;
  }
}

export async function suggestMissionActions({ type, id, plan, pulseResponses = [], goals = [] }) {
  // Find the item being asked about
  let item = null;
  let context = "";

  if (type === "goal") {
    item = (plan.goals || []).find(g => g.id === id);
    context = `Key Goal: "${item?.title}" — ${item?.description}\nCurrent status: ${item?.status}\nExisting actions: ${(item?.actions || []).map(a => a.text).join(", ") || "none"}`;
  } else if (type === "org") {
    item = (plan.orgs || []).find(o => o.id === id);
    context = `Organization: "${item?.name}"\nObjective: ${item?.objective}\nCurrent status: ${item?.status}\nExisting actions: ${(item?.actions || []).map(a => a.text).join(", ") || "none"}`;
  }

  if (!item) return [];

  const recentPulse = pulseResponses.slice(-15).map(r =>
    `${r.org}: "${r.q1 || ""} ${r.q2 || ""} ${r.q3 || ""}"`
  ).join("\n");

  const activeGoals = goals.filter(g => g.status !== "completed")
    .map(g => g.title).join(", ") || "none";

  const prompt = `You are helping a Ward Council Executive Secretary brainstorm action items for a Ward Mission Plan for a congregation of The Church of Jesus Christ of Latter-day Saints.

## Item to improve:
${context}

## Overall mission plan primary goal:
${plan.primaryGoal || "Bring members and non-members closer to Jesus Christ"}

## Recent pulse responses from council members:
${recentPulse || "No recent responses"}

## Active collaborative goals:
${activeGoals}

## Task:
Suggest 3-4 specific, actionable items that would help move this ${type === "goal" ? "goal" : "organization's plan"} forward. Each suggestion should be:
- Concrete and doable within 1-4 weeks
- Relevant to the LDS ward context
- Different from the existing actions already listed
- Informed by what council members have been reporting

Return only a JSON array of strings, no other text:
["suggestion 1", "suggestion 2", "suggestion 3"]`;

  const response = await getClient().messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 600,
    messages: [{ role: "user", content: prompt }],
  });

  const text = response.content.map(b => b.text || "").join("");
  const clean = text.replace(/```json|```/g, "").trim();
  try { return JSON.parse(clean); } catch { return []; }
}

export async function suggestGoals({ pulseResponses, existingGoals }) {
  const responseSummary = pulseResponses.slice(-20).map((r) =>
    `${r.org}: Q1="${r.q1 || ""}" Q2="${r.q2 || ""}" Q3="${r.q3 || ""}"`
  ).join("\n");

  const response = await getClient().messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 800,
    messages: [{
      role: "user",
      content: `Based on recent Ward Council pulse responses, suggest 2-3 collaborative goals that multiple organizations could work on together.

Recent responses:
${responseSummary}

Existing goals (avoid duplicates):
${existingGoals.map((g) => g.title).join(", ") || "None"}

Return only a valid JSON array:
[{ "title": "...", "description": "...", "orgs": ["org1", "org2"], "why": "why this came up in the data" }]`,
    }],
  });

  const text = response.content[0]?.text || "[]";
  const clean = text.replace(/```json|```/g, "").trim();
  try { return JSON.parse(clean); } catch { return []; }
}

export async function generateBishopricAgenda({ pulseResponses, goals, weekKey, members = [], notesText = "", inboxItems = [] }) {
  // Pool comes pre-filtered from the server (users with role === "bishopric").
  // Pick three distinct members at random; if the pool is too small, leave
  // the remaining slots "Unassigned" rather than assigning the same person twice.
  const POOL = Array.isArray(members) ? members : [];

  function pickUnique(pool, excluded) {
    const avail = pool.filter(m => !excluded.includes(m.id));
    // If pool exhausted, cycle back excluding only the most recent pick
    const candidates = avail.length > 0 ? avail : pool.filter(m => m.id !== excluded[excluded.length - 1]);
    if (candidates.length === 0) return pool[Math.floor(Math.random() * pool.length)] || null;
    return candidates[Math.floor(Math.random() * candidates.length)];
  }
  const excluded = [];
  const opening  = pickUnique(POOL, excluded); if (opening)  excluded.push(opening.id);
  const thought  = pickUnique(POOL, excluded); if (thought)  excluded.push(thought.id);
  const closing  = pickUnique(POOL, excluded); if (closing)  excluded.push(closing.id);

  const fixed = {
    openingPrayer:    opening ? opening.name : "Unassigned",
    spiritualThought: thought ? thought.name : "Unassigned",
    closingPrayer:    closing ? closing.name : "Unassigned",
  };

  const pulseSummary = pulseResponses.map(r => `${r.memberName}: "${r.raw}"`).join("\n") || "No responses yet.";
  const inboxSummary = inboxItems.map(i => `From ${i.fromName}: "${i.body}"`).join("\n") || "No items.";
  const notesSummary = notesText || "No notes provided.";

  const prompt = `You are helping an Executive Secretary prepare a Bishopric Meeting agenda for a congregation of The Church of Jesus Christ of Latter-day Saints.

Bishopric meetings are typically 60-90 minutes and include the Bishop, First Counselor, Second Counselor, Executive Secretary, and Ward Clerk.

## Pre-assigned roles:
- Opening Prayer: ${fixed.openingPrayer}
- Spiritual Thought: ${fixed.spiritualThought}  
- Closing Prayer: ${fixed.closingPrayer}

## Agenda items from SMS (this week):
${inboxSummary}

## Meeting notes:
${notesSummary}

## Member check-in responses:
${pulseSummary}

## Task:
Generate a structured Bishopric Meeting agenda. Standard items include:
- Interviews and personal ministry follow-ups
- Membership matters (new members, ordinances, callings, releases)
- Ward needs and welfare
- Coordination with organizations
- Calendar and upcoming events
- Any specific items from the SMS inbox above

First item must be Opening Prayer (${fixed.openingPrayer}), second Spiritual Thought (${fixed.spiritualThought}), last item Closing Prayer (${fixed.closingPrayer}).

Return only valid JSON:
{
  "title": "Bishopric Meeting — ${weekKey}",
  "totalMinutes": 75,
  "assignments": { "openingPrayer": "${fixed.openingPrayer}", "spiritualThought": "${fixed.spiritualThought}", "closingPrayer": "${fixed.closingPrayer}" },
  "items": [{ "order": 1, "title": "...", "duration": 5, "type": "opening|discussion|report|action|interview|closing", "owner": "...", "notes": "...", "collaborationFlag": false }],
  "insights": ["...", "..."]
}`;

  const response = await getClient().messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 2000,
    messages: [{ role: "user", content: prompt }],
  });

  const text = response.content.map(b => b.text || "").join("");
  const clean = text.replace(/```json|```/g, "").trim();
  try {
    return JSON.parse(clean);
  } catch {
    return {
      title: `Bishopric Meeting — ${weekKey}`,
      totalMinutes: 75,
      assignments: fixed,
      items: [
        { order: 1, title: "Opening Prayer", duration: 1, type: "opening", owner: fixed.openingPrayer, notes: "", collaborationFlag: false },
        { order: 2, title: "Spiritual Thought", duration: 5, type: "opening", owner: fixed.spiritualThought, notes: "", collaborationFlag: false },
        { order: 3, title: "Business", duration: 68, type: "discussion", owner: "Bishop", notes: text, collaborationFlag: false },
        { order: 4, title: "Closing Prayer", duration: 1, type: "closing", owner: fixed.closingPrayer, notes: "", collaborationFlag: false },
      ],
      insights: [],
    };
  }
}

export async function routeSMS({ body, fromName, currentWeek }) {
  const prompt = `You are an AI routing assistant for a church (LDS ward) dashboard. A bishopric member just sent a text message. Determine where this message should be routed.

Message from ${fromName}: "${body}"
Current week: ${currentWeek}

Routing options:
- "sacrament" = an announcement or ward business item for the Sacrament Meeting program (announcements, new members/releasings/sustainings, conducting, speakers). Use this when the message is clearly about what goes IN the printed sacrament program — e.g. "Announcement: youth activity is Saturday" or "please announce the ward campout signup."
- "bishopric" = a discussion topic for the Bishopric Meeting agenda's Round Table section (default when unclear). Explicit phrases like "agenda item:", "add this to the agenda", or "for round table" are strong signals for this.
- "wardcouncil" = add to ward council agenda (only if the message explicitly mentions ward council)

Explicit lead-in phrases (e.g. "Announcement:", "Agenda item:") are strong, reliable signals — trust them over a guess at the message's general subject matter. When the message is genuinely ambiguous and carries no such signal, default to "bishopric".

Also determine the target week if specified (e.g. "in two weeks", "next week", "week after next").

Return only valid JSON:
{ "destination": "sacrament" | "bishopric" | "wardcouncil", "targetWeek": "${currentWeek}" | null, "reasoning": "brief explanation" }`;

  const response = await getClient().messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 200,
    messages: [{ role: "user", content: prompt }],
  });

  const text = response.content[0]?.text || "{}";
  const clean = text.replace(/```json|```/g, "").trim();
  try {
    const parsed = JSON.parse(clean);
    if (!["sacrament", "bishopric", "wardcouncil"].includes(parsed.destination)) {
      return { destination: "bishopric", targetWeek: currentWeek };
    }
    return parsed;
  } catch {
    return { destination: "bishopric", targetWeek: currentWeek };
  }
}

// Parses a GroupMe message intended for the Sacrament Meeting program and
// returns structured edits. Only touches announcements, ward business, new
// members/conducting, and sustainings/releasings/deferrals — never music,
// opening, sacrament, or closing sections.
export async function parseSacramentEdit({ body, fromName }) {
  const prompt = `You are helping an Executive Secretary update a Sacrament Meeting program based on a message from a bishopric member.

Message from ${fromName}: "${body}"

Extract any program changes from this message. You may ONLY update these fields:

- announcements: array of announcement strings to add (or empty array)
- removeAnnouncements: array of announcement strings to remove (or empty array)
- newMembers: array of new member names to add (or empty array)
- otherBusiness: array of Ward Business item strings to add (or empty array). Use this specifically when the message signals "ward business" (e.g. "ward business:", "add to ward business", "this is ward business") or is clearly ward business rather than an announcement, a sustaining, or a releasing.
- conducting: name of who is conducting (or null — only if explicitly changed)
- sustainings: array of objects for people being called and sustained to a calling: { "name": "Full Name", "calling": "the calling, or null if not stated", "title": "Brother" | "Sister" | null }. Trigger on phrases like "accepted the calling", "was called as", "sustain [name]". If a name is mentioned as being sustained but no specific calling is stated, still include them with "calling": null — do not skip them.
- releasings: array of objects for people being released from a calling, same shape as sustainings: { "name": "Full Name", "calling": "the calling, or null if not stated", "title": "Brother" | "Sister" | null }. Trigger on phrases like "was released from", "release [name]", "no longer serving as". If no specific calling is stated, still include them with "calling": null.
- deferrals: array of objects requesting to HOLD OFF on an already-known sustaining or releasing for a number of weeks, e.g. "hold off on Jane's calling for 3 weeks", "don't put John on the program for 2 weeks": { "name": "Full Name", "weeks": <integer>, "type": "sustaining" | "releasing" | null }. Use "type": null when the message doesn't say which. Only extract a deferral when a specific number of weeks is given.

Only set "title" when the message states or clearly implies it (e.g. "Brother Smith", "Sister Jones"); otherwise use null.

A single message can contain more than one kind of update at once (e.g. an announcement AND a sustaining, or a sustaining AND a deferral for that same person). Extract everything present; leave everything else as an empty array or null.

Do NOT extract anything about music, hymns, organist, opening prayer, sacrament, closing prayer, or speakers. Those are read-only.

Return only valid JSON:
{
  "announcements": [],
  "removeAnnouncements": [],
  "newMembers": [],
  "otherBusiness": [],
  "conducting": null,
  "sustainings": [],
  "releasings": [],
  "deferrals": []
}`;

  const response = await getClient().messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 700,
    messages: [{ role: "user", content: prompt }],
  });

  const text = response.content[0]?.text || "{}";
  const clean = text.replace(/```json|```/g, "").trim();
  const empty = { announcements: [], removeAnnouncements: [], newMembers: [], otherBusiness: [], conducting: null, sustainings: [], releasings: [], deferrals: [] };
  try {
    const parsed = JSON.parse(clean);
    return {
      announcements: Array.isArray(parsed.announcements) ? parsed.announcements.filter(a => typeof a === "string") : [],
      removeAnnouncements: Array.isArray(parsed.removeAnnouncements) ? parsed.removeAnnouncements.filter(a => typeof a === "string") : [],
      newMembers: Array.isArray(parsed.newMembers) ? parsed.newMembers.filter(a => typeof a === "string") : [],
      otherBusiness: Array.isArray(parsed.otherBusiness) ? parsed.otherBusiness.filter(a => typeof a === "string") : [],
      conducting: typeof parsed.conducting === "string" ? parsed.conducting : null,
      sustainings: Array.isArray(parsed.sustainings) ? parsed.sustainings.filter(s => s && typeof s.name === "string" && s.name.trim()) : [],
      releasings: Array.isArray(parsed.releasings) ? parsed.releasings.filter(r => r && typeof r.name === "string" && r.name.trim()) : [],
      deferrals: Array.isArray(parsed.deferrals) ? parsed.deferrals.filter(d => d && typeof d.name === "string" && d.name.trim() && Number.isFinite(d.weeks) && d.weeks > 0) : [],
    };
  } catch {
    return empty;
  }
}

// Reads a Bishopric GroupMe message that mentions "set apart" and decides
// whether it reports that someone HAS been set apart (not a plan or a
// reminder). Returns the people named, with the calling when the message says.
export async function parseSetApartMessage({ body, fromName, candidates = [] }) {
  const list = candidates.slice(0, 80).map(c => `- ${c.firstName} ${c.lastName}: ${c.calling}`).join("\n");
  const prompt = `A member of a ward bishopric (The Church of Jesus Christ of Latter-day Saints) posted this in the bishopric group chat:

From ${fromName}: "${body}"

Decide whether the message reports that one or more people HAVE ALREADY BEEN set apart in their callings (e.g. "Set apart Jane Doe today", "Brother Smith was set apart as Sunday School teacher", "Got the Jensens set apart after church"). Plans, requests, reminders and questions ("need to set apart...", "can someone set apart...", "who still needs to be set apart?") do NOT count.

People currently waiting to be set apart (for spelling reference only):
${list || "(none listed)"}

Return only valid JSON:
{ "completed": true | false, "people": [ { "name": "name as written, keeping Brother/Sister if used", "calling": "calling if mentioned, else null" } ] }`;

  const response = await getClient().messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 300,
    messages: [{ role: "user", content: prompt }],
  });
  const text = response.content[0]?.text || "{}";
  const clean = text.replace(/```json|```/g, "").trim();
  const parsed = JSON.parse(clean);
  return {
    completed: parsed.completed === true,
    people: Array.isArray(parsed.people) ? parsed.people.filter(p => p && p.name) : [],
  };
}
