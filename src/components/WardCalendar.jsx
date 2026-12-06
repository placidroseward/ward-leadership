import { useState, useEffect, useCallback, useRef } from "react";

const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const DAYS = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];

const EVENT_COLORS = [
  "#C9A84C", "#5B7FA6", "#7C9E87", "#A07CB5",
  "#C97B5A", "#6B9E9E", "#9E7B6B", "#A05A5A",
];

// Convert whatever date format Google Calendar or our DB returns into
// a datetime-local string (YYYY-MM-DDTHH:MM)
function toLocalInput(val) {
  if (!val) return "";
  // Google Calendar returns { dateTime: "..." } or { date: "..." }
  const raw = typeof val === "object" ? (val.dateTime || val.date || "") : val;
  if (!raw) return "";
  const d = new Date(raw);
  if (isNaN(d.getTime())) return "";
  // Format as YYYY-MM-DDTHH:MM in local time
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Get a plain JS Date from an event's start field (handles Google or local format)
function eventStartDate(ev) {
  if (!ev?.start) return null;
  const raw = typeof ev.start === "object" ? (ev.start.dateTime || ev.start.date || "") : ev.start;
  const d = new Date(raw);
  return isNaN(d.getTime()) ? null : d;
}

function EventModal({ event, calendars, onSave, onDelete, onClose }) {
  const isNew = !event.id;
  const [form, setForm] = useState({
    title: event.title || event.summary || "",
    start: toLocalInput(event.start),
    end: toLocalInput(event.end),
    location: event.location || "",
    description: event.description || "",
    color: event.color || EVENT_COLORS[0],
    calendarKey: event.calendarKey || (calendars.find(c => c.key === "ward") || calendars[0])?.key || "ward",
  });
  const [saving, setSaving] = useState(false);

  const f = (k, v) => setForm(p => ({ ...p, [k]: v }));

  const handleSave = async () => {
    if (!form.title || !form.start) return;
    setSaving(true);
    await onSave(form);
    setSaving(false);
  };

  return (
    <div style={{
      position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 200,
      display: "flex", alignItems: "center", justifyContent: "center",
    }}>
      <div style={{
        background: "var(--surface)", border: "1px solid var(--border)",
        borderRadius: "var(--radius-lg)", width: 460, maxHeight: "90vh",
        overflow: "auto", boxShadow: "0 20px 60px rgba(0,0,0,0.5)",
      }}>
        <div style={{
          padding: "16px 24px", borderBottom: "1px solid var(--border)",
          display: "flex", alignItems: "center", justifyContent: "space-between",
          background: "var(--surface2)",
        }}>
          <span style={{ fontFamily: "var(--font-display)", fontSize: 17, color: "var(--text)" }}>
            {isNew ? "New Event" : "Edit Event"}
          </span>
          <button className="btn btn-ghost" style={{ padding: "4px 10px" }} onClick={onClose}>✕</button>
        </div>
        <div style={{ padding: 24 }}>
          {calendars.length > 1 && (
            <div className="field">
              <label className="label">Calendar</label>
              {isNew ? (
                <select className="input" value={form.calendarKey} onChange={e => f("calendarKey", e.target.value)}>
                  {calendars.map(c => <option key={c.key} value={c.key}>{c.name}</option>)}
                </select>
              ) : (
                <div style={{ fontSize: 12, color: "var(--text-dim)" }}>{(calendars.find(c => c.key === form.calendarKey) || {}).name || "Calendar"}</div>
              )}
            </div>
          )}
          <div className="field">
            <label className="label">Title *</label>
            <input className="input" value={form.title} onChange={e => f("title", e.target.value)} placeholder="Event title" autoFocus />
          </div>
          <div className="two-col" style={{ marginBottom: 16 }}>
            <div>
              <label className="label">Start *</label>
              <input className="input" type="datetime-local" value={form.start} onChange={e => f("start", e.target.value)} />
            </div>
            <div>
              <label className="label">End</label>
              <input className="input" type="datetime-local" value={form.end} onChange={e => f("end", e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label className="label">Location</label>
            <input className="input" value={form.location} onChange={e => f("location", e.target.value)} placeholder="Optional location" />
          </div>
          <div className="field">
            <label className="label">Description</label>
            <textarea className="input" value={form.description} onChange={e => f("description", e.target.value)} placeholder="Optional description" />
          </div>
          <div className="field">
            <label className="label">Color</label>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {EVENT_COLORS.map(c => (
                <button key={c} onClick={() => f("color", c)} style={{
                  width: 24, height: 24, borderRadius: "50%", background: c,
                  border: form.color === c ? "3px solid var(--text)" : "2px solid transparent",
                  cursor: "pointer", transition: "border 0.15s",
                }} />
              ))}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, justifyContent: "space-between", marginTop: 8 }}>
            {!isNew ? (
              <button className="btn btn-ghost" style={{ color: "var(--danger)", fontSize: 11 }}
                onClick={() => onDelete(event.id)}>
                Delete Event
              </button>
            ) : <div />}
            <div style={{ display: "flex", gap: 8 }}>
              <button className="btn btn-outline" onClick={onClose}>Cancel</button>
              <button className="btn btn-gold" onClick={handleSave} disabled={saving || !form.title || !form.start}>
                {saving ? <><span className="spinner" /> Saving...</> : (isNew ? "Create Event" : "Save Changes")}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function CalendarDay({ day, events, isToday, isCurrentMonth, onDayClick, onEventClick, onEventDrop }) {
  const [dragOver, setDragOver] = useState(false);

  const handleDragOver = (e) => {
    e.preventDefault();
    setDragOver(true);
  };
  const handleDragLeave = () => setDragOver(false);
  const handleDrop = (e) => {
    e.preventDefault();
    setDragOver(false);
    const eventId = e.dataTransfer.getData("eventId");
    if (eventId) onEventDrop(eventId, day);
  };

  return (
    <div
      onClick={() => onDayClick(day)}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      style={{
        minHeight: 90, padding: "6px 8px",
        background: dragOver
          ? "var(--gold-glow)"
          : isToday ? "var(--gold-glow)" : isCurrentMonth ? "var(--surface2)" : "var(--surface)",
        border: `1px solid ${dragOver ? "var(--gold)" : isToday ? "var(--gold-dim)" : "var(--border)"}`,
        cursor: "pointer", transition: "background 0.1s, border 0.1s",
        overflow: "hidden",
      }}
    >
      <div style={{
        fontSize: 12, fontWeight: isToday ? 600 : 400,
        color: isToday ? "var(--gold)" : isCurrentMonth ? "var(--text)" : "var(--text-muted)",
        marginBottom: 4,
      }}>{day.getDate()}</div>
      {events.slice(0, 3).map(ev => (
        <div
          key={ev.id}
          draggable
          onDragStart={e => {
            e.stopPropagation();
            e.dataTransfer.setData("eventId", ev.id);
            e.dataTransfer.effectAllowed = "move";
          }}
          onClick={e => { e.stopPropagation(); onEventClick(ev); }}
          style={{
            fontSize: 10, padding: "2px 5px", borderRadius: 2,
            background: (ev.color || EVENT_COLORS[0]) + "30",
            color: ev.color || EVENT_COLORS[0],
            border: `1px solid ${(ev.color || EVENT_COLORS[0]) + "60"}`,
            marginBottom: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
            cursor: "grab",
          }}
        >
          {ev.title || ev.summary}
        </div>
      ))}
      {events.length > 3 && (
        <div style={{ fontSize: 9, color: "var(--text-muted)" }}>+{events.length - 3} more</div>
      )}
    </div>
  );
}

const calQuery = (key) => `?calendar=${encodeURIComponent(key || "ward")}`;

function UpcomingList({ events, calendars, onEventClick }) {
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const upcoming = events
    .map(ev => ({ ev, d: eventStartDate(ev) }))
    .filter(x => x.d && x.d >= now)
    .sort((a, b) => a.d - b.d)
    .slice(0, 60);
  if (upcoming.length === 0) {
    return <div className="empty-state"><span className="empty-state-text">No upcoming events</span></div>;
  }
  return (
    <div style={{ padding: "12px 16px", display: "flex", flexDirection: "column", gap: 8 }}>
      {upcoming.map(({ ev, d }) => (
        <button key={`${ev.calendarKey}:${ev.id}`} className="event-row" onClick={() => onEventClick(ev)}>
          <div className="date-tile" style={{ borderColor: ev.color || "var(--gold-dim)" }}>
            <span>{DAYS[d.getDay()].toUpperCase()}</span>
            <strong>{String(d.getDate()).padStart(2, "0")}</strong>
            <span>{MONTHS[d.getMonth()].slice(0, 3).toUpperCase()}</span>
          </div>
          <div className="event-copy">
            <strong>{ev.title || ev.summary}</strong>
            <span>
              {typeof ev.start === "string" && ev.start.includes("T") ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "All day"}
              {ev.location ? ` · ${ev.location}` : ""}
            </span>
            {calendars.length > 1 && <span style={{ color: ev.color || "var(--text-muted)" }}>{ev.calendarName}</span>}
          </div>
          <span className="event-chevron">›</span>
        </button>
      ))}
    </div>
  );
}

export default function WardCalendar({ api }) {
  const [events, setEvents] = useState([]);
  const [calendars, setCalendars] = useState([]);
  const [selectedCal, setSelectedCal] = useState("");
  const [view, setView] = useState(() => (typeof window !== "undefined" && window.innerWidth <= 768 ? "list" : "month"));
  const [viewDate, setViewDate] = useState(new Date());
  const [modalEvent, setModalEvent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState(null);

  const showToast = (msg) => { setToast(msg); setTimeout(() => setToast(null), 2500); };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [listRes, res] = await Promise.all([
        fetch(`${api}/api/calendar/list`),
        fetch(`${api}/api/calendar/events${selectedCal ? `?calendars=${encodeURIComponent(selectedCal)}` : ""}`),
      ]);
      const list = await listRes.json();
      setCalendars(Array.isArray(list) ? list : []);
      const data = await res.json();
      setEvents(Array.isArray(data) ? data : (data.events || []));
      if (data && data.error) showToast(data.error);
    } catch (e) { setEvents([]); }
    setLoading(false);
  }, [api, selectedCal]);

  useEffect(() => { load(); }, [load]);

  const saveEvent = async (form) => {
    try {
      const method = modalEvent?.id ? "PUT" : "POST";
      const url = modalEvent?.id
        ? `${api}/api/calendar/events/${encodeURIComponent(modalEvent.id)}${calQuery(modalEvent.calendarKey)}`
        : `${api}/api/calendar/events`;
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      showToast(modalEvent?.id ? "Event updated" : "Event created");
      setModalEvent(null);
      load();
    } catch (e) { showToast("Error: " + e.message); }
  };

  const deleteEvent = async (id) => {
    try {
      const res = await fetch(`${api}/api/calendar/events/${encodeURIComponent(id)}${calQuery(modalEvent?.calendarKey)}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (data.error) throw new Error(data.error);
      showToast("Event deleted");
      setModalEvent(null);
      load();
    } catch (e) { showToast("Error deleting event: " + e.message); }
  };

  // Drag-and-drop: move event to a new day, preserving the time
  const handleEventDrop = async (eventId, newDay) => {
    const ev = events.find(e => e.id === eventId);
    if (!ev) return;

    // Parse start using toLocalInput so we get the correct local time string
    const startStr = toLocalInput(ev.start);
    const endStr = toLocalInput(ev.end);
    if (!startStr) return;

    // Extract just the time portion (HH:MM) from the local string
    const startTime = startStr.slice(11); // "HH:MM"
    const endTime = endStr ? endStr.slice(11) : null;

    // Build new start/end using the new day date + original time
    const pad = n => String(n).padStart(2, "0");
    const dayStr = `${newDay.getFullYear()}-${pad(newDay.getMonth()+1)}-${pad(newDay.getDate())}`;
    const newStartStr = `${dayStr}T${startTime}`;
    const newEndStr = endTime ? `${dayStr}T${endTime}` : newStartStr;

    const form = {
      title: ev.title || ev.summary || "",
      start: newStartStr,
      end: newEndStr,
      location: ev.location || "",
      description: ev.description || "",
      color: ev.color || EVENT_COLORS[0],
    };

    try {
      const res = await fetch(`${api}/api/calendar/events/${encodeURIComponent(eventId)}${calQuery(ev.calendarKey)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      showToast("Event moved");
      load();
    } catch (e) { showToast("Error moving event: " + e.message); }
  };

  // Build calendar grid
  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  const firstDay = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0);
  const startPad = firstDay.getDay();
  const days = [];

  for (let i = startPad - 1; i >= 0; i--) days.push(new Date(year, month, -i));
  for (let d = 1; d <= lastDay.getDate(); d++) days.push(new Date(year, month, d));
  const endPad = 42 - days.length;
  for (let i = 1; i <= endPad; i++) days.push(new Date(year, month + 1, i));

  const today = new Date();

  const getEventsForDay = (day) => {
    return events.filter(ev => {
      const d = eventStartDate(ev);
      return d && d.getFullYear() === day.getFullYear()
               && d.getMonth() === day.getMonth()
               && d.getDate() === day.getDate();
    });
  };

  const handleDayClick = (day) => {
    const pad = n => String(n).padStart(2, "0");
    const dateStr = `${day.getFullYear()}-${pad(day.getMonth()+1)}-${pad(day.getDate())}T09:00`;
    setModalEvent({ start: dateStr, end: "", title: "", location: "", description: "", color: EVENT_COLORS[0], calendarKey: selectedCal || undefined });
  };

  const handleEventClick = (ev) => {
    // Normalize to a flat object with datetime-local-friendly strings
    setModalEvent({
      id: ev.id,
      title: ev.title || ev.summary || "",
      start: toLocalInput(ev.start),
      end: toLocalInput(ev.end),
      location: ev.location || "",
      description: ev.description || "",
      color: ev.color || EVENT_COLORS[0],
      calendarKey: ev.calendarKey || "ward",
    });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      {toast && <div className="toast">{toast}</div>}
      {modalEvent !== null && (
        <EventModal
          event={modalEvent}
          calendars={calendars}
          onSave={saveEvent}
          onDelete={deleteEvent}
          onClose={() => setModalEvent(null)}
        />
      )}

      {/* Calendar header */}
      <div className="calendar-toolbar" style={{
        padding: "12px 24px", borderBottom: "1px solid var(--border)",
        display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap",
        background: "var(--surface)", flexShrink: 0,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", width: "100%" }}>
          <label className="label" htmlFor="calendar-filter" style={{ margin: 0 }}>Show</label>
          <select id="calendar-filter" className="input" style={{ maxWidth: 320, flex: 1 }} value={selectedCal} onChange={e => setSelectedCal(e.target.value)}>
            <option value="">All available calendars</option>
            {calendars.map(c => <option key={c.key} value={c.key}>{c.name}</option>)}
          </select>
          <div style={{ display: "flex", gap: 4 }}>
            <button className={`btn ${view === "list" ? "btn-gold" : "btn-outline"}`} style={{ fontSize: 10, padding: "5px 10px" }} onClick={() => setView("list")}>List</button>
            <button className={`btn ${view === "month" ? "btn-gold" : "btn-outline"}`} style={{ fontSize: 10, padding: "5px 10px" }} onClick={() => setView("month")}>Month</button>
          </div>
          <span className="calendar-access-note" style={{ fontSize: 10, color: "var(--text-muted)" }}>
            You can see {calendars.length} {calendars.length === 1 ? "calendar" : "calendars"}.
          </span>
        </div>
        <div style={{ display: view === "month" ? "flex" : "none", alignItems: "center", gap: 12 }}>
          <button className="btn btn-ghost" onClick={() => setViewDate(new Date(year, month - 1, 1))}>‹</button>
          <span style={{ fontFamily: "var(--font-display)", fontSize: 20, color: "var(--text)", minWidth: 200, textAlign: "center" }}>
            {MONTHS[month]} {year}
          </span>
          <button className="btn btn-ghost" onClick={() => setViewDate(new Date(year, month + 1, 1))}>›</button>
          <button className="btn btn-outline" style={{ fontSize: 10 }} onClick={() => setViewDate(new Date())}>Today</button>
        </div>
        <button className="btn btn-gold" onClick={() => setModalEvent({ start: "", end: "", title: "", location: "", description: "", color: EVENT_COLORS[0], calendarKey: selectedCal || undefined })}>
          + New Event
        </button>
      </div>

      {view === "list" ? (
        loading ? (
          <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
            <span className="spinner" style={{ width: 20, height: 20 }} />
          </div>
        ) : (
          <div className="scroll" style={{ flex: 1, overflow: "auto" }}>
            <UpcomingList events={events} calendars={calendars} onEventClick={handleEventClick} />
          </div>
        )
      ) : (<>
      {/* Day headers */}
      <div style={{
        display: "grid", gridTemplateColumns: "repeat(7, 1fr)",
        background: "var(--surface)", borderBottom: "1px solid var(--border)", flexShrink: 0,
      }}>
        {DAYS.map(d => (
          <div key={d} style={{
            padding: "8px", textAlign: "center",
            fontSize: 10, color: "var(--text-muted)", letterSpacing: "0.1em",
            textTransform: "uppercase", fontFamily: "var(--font-mono)",
          }}>{d}</div>
        ))}
      </div>

      {/* Calendar grid */}
      {loading ? (
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
          <span className="spinner" style={{ width: 20, height: 20 }} />
        </div>
      ) : (
        <div className="scroll" style={{ flex: 1, overflow: "auto" }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)" }}>
            {days.map((day, i) => (
              <CalendarDay
                key={i} day={day}
                events={getEventsForDay(day)}
                isToday={day.toDateString() === today.toDateString()}
                isCurrentMonth={day.getMonth() === month}
                onDayClick={handleDayClick}
                onEventClick={handleEventClick}
                onEventDrop={handleEventDrop}
              />
            ))}
          </div>
        </div>
      )}
      </>)}
    </div>
  );
}
