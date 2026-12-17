import { useEffect, useState } from "react";
import { upcomingEvents } from "../lib/upcoming.js";

const DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

// Home: a compact "at a glance" view. Everything shown here comes from the
// same server APIs as the full pages, so it only shows what this person may see.
export default function HomeWorkspace({ api, user, onOpen, callingsOverdue, prayerReminder }) {
  const [events, setEvents] = useState(null);
  const [calendarCount, setCalendarCount] = useState(null);
  const [unavailable, setUnavailable] = useState([]);
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const perms = user.permissions || {};

  useEffect(() => {
    fetch(`${api}/api/calendar/list`).then(r => r.json()).then(l => setCalendarCount(Array.isArray(l) ? l.length : 0)).catch(() => {});
    fetch(`${api}/api/calendar/events?withStatus=1`).then(r => r.json()).then(d => {
      const list = Array.isArray(d) ? d : (d.events || []);
      setUnavailable(Array.isArray(d?.unavailable) ? d.unavailable : []);
      setEvents(upcomingEvents(list));
    }).catch(() => setEvents([]));
    if (perms.approveVerification) {
      fetch(`${api}/api/verification/requests`).then(r => r.json())
        .then(d => setPendingApprovals((d.pending || []).filter(p => !p.self && !p.activeApproval).length)).catch(() => {});
    }
  }, [api, perms.approveVerification]);

  const card = (id, icon, title, sub, locked) => (
    <button className={`quick-card${locked ? " locked" : ""}`} onClick={() => onOpen(id)}>
      <span className="quick-icon">{icon}</span>
      <strong>{title}</strong>
      <small>{locked ? "Not part of your calling" : sub}</small>
      <span className="card-arrow">→</span>
    </button>
  );

  return (
    <div className="scroll home-page">
      <div className="welcome">
        <p className="eyebrow">Welcome back</p>
        <h1>{user.title || user.firstName}</h1>
        {user.calling && <p className="welcome-sub">{user.calling}</p>}
      </div>

      {(pendingApprovals > 0 || callingsOverdue > 0 || prayerReminder) && (
        <section className="home-section">
          <p className="eyebrow">Needs attention</p>
          {pendingApprovals > 0 && (
            <button className="notice-row" onClick={() => onOpen("verification")}>
              <span>◆</span> {pendingApprovals} sign-in verification {pendingApprovals === 1 ? "request is" : "requests are"} waiting for you
            </button>
          )}
          {callingsOverdue > 0 && perms.bishopric && (
            <button className="notice-row" onClick={() => onOpen("member-callings")}>
              <span>●</span> {callingsOverdue} sustained more than 2 weeks ago and not yet set apart
            </button>
          )}
          {prayerReminder && perms.bishopric && (
            <button className="notice-row" onClick={() => onOpen("prayer-list")}>
              <span>✦</span> The Prayer List needs a new member directory upload
            </button>
          )}
        </section>
      )}

      <section className="home-section">
        <div className="section-heading">
          <div><p className="eyebrow">At a glance</p><h2>Your Leadership Workspace</h2></div>
        </div>
        <div className="quick-grid">
          {card("wardcouncil", "◈", "Ward Council", "Pulse, agendas, goals & mission plan", !perms.wardCouncil)}
          {card("bishopric", "◉", "Bishopric", "Agenda, program, prayers & callings", !perms.bishopric)}
          {card("calendar", "◎", "Calendar", calendarCount == null ? "Your calendars" : `${calendarCount} ${calendarCount === 1 ? "calendar" : "calendars"} available`)}
        </div>
      </section>

      <section className="home-section">
        <div className="section-heading">
          <div><p className="eyebrow">Up next</p><h2>Upcoming schedule</h2></div>
          <button className="text-button" onClick={() => onOpen("calendar")}>View calendar →</button>
        </div>
        {unavailable.length > 0 && (
          <div className="welcome-sub">
            Couldn't load {unavailable.map(c => c.name).join(", ")}, so some items may be missing.
            {unavailable.filter(c => c.problem).map(c => (
              <div key={c.key} style={{ marginTop: 6 }}><strong>{c.name}:</strong> {c.problem}</div>
            ))}
            {unavailable.find(c => c.shareWith) && (
              <div style={{ marginTop: 6 }}>
                To fix: in Google Calendar, open each calendar's Settings and sharing, and under "Share with specific people" add{" "}
                <code style={{ userSelect: "all" }}>{unavailable.find(c => c.shareWith).shareWith}</code> with "Make changes to events".
              </div>
            )}
          </div>
        )}
        {events === null ? <span className="spinner" /> : events.length === 0 ? (
          <div className="welcome-sub">Nothing on your calendars yet.</div>
        ) : events.map(({ e, d }) => (
          <button key={`${e.calendarKey}:${e.id}`} className="event-row" onClick={() => onOpen("calendar")}>
            <div className="date-tile" style={{ borderColor: e.color || "var(--gold-dim)" }}>
              <span>{DAYS[d.getDay()]}</span><strong>{String(d.getDate()).padStart(2, "0")}</strong><span>{MONTHS[d.getMonth()]}</span>
            </div>
            <div className="event-copy">
              <strong>{e.title}</strong>
              <span>{typeof e.start === "string" && e.start.includes("T") ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "All day"}{e.location ? ` · ${e.location}` : ""}</span>
            </div>
            <span className="event-chevron">›</span>
          </button>
        ))}
      </section>
    </div>
  );
}

export function Restricted({ area }) {
  return (
    <div className="scroll home-page">
      <div className="welcome">
        <p className="eyebrow">{area}</p>
        <h1>Not available</h1>
        <p className="welcome-sub">This area isn't part of your calling. If you think you should have access, ask the Executive Secretary to update your calling.</p>
      </div>
    </div>
  );
}
