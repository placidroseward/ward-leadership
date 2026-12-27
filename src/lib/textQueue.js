// Which youth-interview texts are still worth sending.
// Only the newest text per person counts, and only while it matches where the
// interview stands: an invite is stale once the interview is confirmed, moved
// or cancelled, and nothing is worth sending after the time has passed.
const KIND_FOR = { proposed: "invite", confirmed: "confirm", cancelled: "cancel" };

export function currentTexts(appts, now = Date.now()) {
  return (appts || []).flatMap(a => {
    if (Date.parse(a.start) < now) return [];
    const newest = new Map((a.outbox || []).map(t => [t.key, t]));
    return [...newest.values()].filter(t => t.kind === KIND_FOR[a.status]).map(t => ({ ...t, appt: a }));
  });
}
