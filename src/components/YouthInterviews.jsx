import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { textHref, callHref, isMacComputer, isComputer } from "../lib/phoneLinks.js";
import { currentTexts } from "../lib/textQueue.js";
import { OFFICES, YW_CLASSES, CLASS_LABELS, matchesGroup } from "../lib/youthInterviews.js";

// ─── Helpers ──────────────────────────────────────────────────────────────────
const TZ = "America/Denver";
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const DAYS = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
function fmtDate(iso) {
  if (!iso) return "";
  if (iso.includes("T")) iso = new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${d} ${MON[m - 1]} ${y}`;
}
const fmtMonth = (iso) => { if (!iso) return ""; const [y, m] = iso.split("-").map(Number); return `${MON[m - 1]} ${y}`; };
const fmtWhen = (iso) => new Date(iso).toLocaleString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const todayISO = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const TYPE = { annual: "Annual", semi: "Semi-annual" };
const STATUS_NAMES = { proposed: "Waiting on family", confirmed: "Confirmed", needs_attention: "Needs a new time", declined: "Declined", cancelled: "Cancelled", expired: "No answer", completed: "Held", missed: "Missed" };
const UPDATE_NAMES = { youthEmail: "Youth email", youthPhone: "Youth phone", dadEmail: "Dad email", dadPhone: "Dad phone", momEmail: "Mom email", momPhone: "Mom phone" };

const COLS = [
  { key: "name", label: "Name" }, { key: "age", label: "Age" }, { key: "gender", label: "Gender" }, { key: "statusLabel", label: "Status" },
  { key: "next", label: "Next Interview" },
  { key: "annual", label: "Annual Interview" }, { key: "semi", label: "Semi-annual Interview" },
  { key: "templeStatus", label: "Temple Recommend" }, { key: "templeIssued", label: "TR Issued" }, { key: "templeExpires", label: "TR Expires" },
  { key: "advancement", label: "Class Advancement" },
  { key: "youthPhone", label: "Youth Phone" }, { key: "youthEmail", label: "Youth Email" },
  { key: "dadName", label: "Dad Name" }, { key: "dadPhone", label: "Dad Phone" }, { key: "dadEmail", label: "Dad Email" },
  { key: "momName", label: "Mom Name" }, { key: "momPhone", label: "Mom Phone" }, { key: "momEmail", label: "Mom Email" },
];
// Column groups the person can show or hide (handy on a phone).
const GROUPS = [
  { id: "interviews", label: "Interview history", keys: ["annual", "semi"] },
  { id: "temple", label: "Temple recommend", keys: ["templeStatus", "templeIssued", "templeExpires"] },
  { id: "class", label: "Class advancement", keys: ["advancement"] },
  { id: "youthContact", label: "Youth contact", keys: ["youthPhone", "youthEmail"] },
  { id: "parents", label: "Parents", keys: ["dadName", "dadPhone", "dadEmail", "momName", "momPhone", "momEmail"] },
];
const isPhone = () => typeof window !== "undefined" && window.matchMedia?.("(max-width: 700px)").matches;
function loadGroups() {
  try { const v = JSON.parse(localStorage.getItem("yi-cols") || "null"); if (v && typeof v === "object") return v; } catch { /* storage unavailable */ }
  return isPhone() ? { interviews: true, temple: false, class: true, youthContact: false, parents: false } : Object.fromEntries(GROUPS.map(g => [g.id, true]));
}
const FILTERS = [
  { id: "all", label: "All youth" }, { id: "due", label: "Due soon" }, { id: "overdue", label: "Overdue" },
  { id: "bishop", label: "Inactive / unbaptized" },
  { id: "tr", label: "Recommend expiring" }, { id: "adv", label: "Ready to advance" }, { id: "updated", label: "Info updated" }, { id: "left", label: "Left program" },
];

// ─── Component ────────────────────────────────────────────────────────────────
export default function YouthInterviews({ api, user }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [toast, setToast] = useState(null);
  const [busy, setBusy] = useState(null);
  const [filter, setFilter] = useState("all");
  const [gender, setGender] = useState("");       // "" | "M" | "F"
  const [classKey, setClassKey] = useState("");   // "" | an office or class
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState({ key: "name", dir: "asc" });
  const [editing, setEditing] = useState(null);      // youth row
  const [scheduling, setScheduling] = useState(null); // { youth, appt? }
  const [texting, setTexting] = useState(null); // { apptId? } — the texts window; no apptId = everyone
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [importing, setImporting] = useState(null);
  const [dirUpload, setDirUpload] = useState(null);
  const [groups, setGroups] = useState(loadGroups);
  const [colsOpen, setColsOpen] = useState(false);
  const toggleGroup = (id) => setGroups(g => { const n = { ...g, [id]: !g[id] }; try { localStorage.setItem("yi-cols", JSON.stringify(n)); } catch { /* ignore */ } return n; });
  const hidden = useMemo(() => new Set(GROUPS.filter(g => !groups[g.id]).flatMap(g => g.keys)), [groups]);
  const cols = COLS.filter(c => !hidden.has(c.key));
  const sheetRef = useRef(null);
  const dirRef = useRef(null);
  const tableRef = useRef(null);

  const showToast = (m) => { setToast(m); setTimeout(() => setToast(null), 4000); };
  const call = useCallback(async (path, opts = {}) => {
    const res = await fetch(`${api}/api/youth-interviews${path}`, {
      ...opts, headers: { ...(opts.body && typeof opts.body === "string" ? { "Content-Type": "application/json" } : {}), ...(opts.headers || {}) },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(body.error || `Request failed (${res.status})`); e.status = res.status; e.body = body; throw e; }
    return body;
  }, [api]);
  const post = (path, body) => call(path, { method: "POST", body: JSON.stringify(body || {}) });
  const load = useCallback(async () => { try { setData(await call("")); setError(null); } catch (e) { setError(e.message); } }, [call]);
  useEffect(() => { load(); }, [load]);

  const today = todayISO();
  const dueHorizon = useMemo(() => {
    const d = new Date(today + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + (data?.settings?.dueSoonDays || 30)); return d.toISOString().slice(0, 10);
  }, [today, data?.settings?.dueSoonDays]);

  const youth = data?.youth || [];
  // Gender and class narrow everything above the table: rows, counts and "Schedule all due".
  const narrowed = !!(gender || classKey);
  const group = useMemo(() => (data?.youth || []).filter(y => matchesGroup(y, { gender, classKey })), [data, gender, classKey]);
  const pickGender = (g) => {
    setGender(g);
    if ((g === "M" && YW_CLASSES.includes(classKey)) || (g === "F" && OFFICES.includes(classKey))) setClassKey("");
  };
  const isDue = (y) => !y.leftProgram && !y.next.scheduled && y.next.due <= dueHorizon;
  const matches = useCallback((y, f) => {
    if (f === "left") return y.leftProgram;
    if (y.leftProgram && f !== "all") return false;
    if (f === "due") return isDue(y);
    if (f === "overdue") return y.next.overdue;
    if (f === "bishop") return y.bishopOnly;
    if (f === "tr") return ["expired", "expiring"].includes(y.temple.status);
    if (f === "adv") return !!y.advancement.due;
    if (f === "updated") return y.updatedFields.length > 0;
    return true;
  }, [dueHorizon]); // eslint-disable-line react-hooks/exhaustive-deps

  const appts = useMemo(() => data?.appointments || [], [data]);
  const allTexts = useMemo(() => currentTexts(appts), [appts]);
  const textQueue = allTexts.filter(t => !t.sentAt);
  const liveOf = useMemo(() => new Map(appts.filter(a => ["proposed", "confirmed", "needs_attention"].includes(a.status)).map(a => [a.memberId, a])), [appts]);
  // Last outcome worth showing in the row (declined, no answer, auto-marked held…), last 30 days.
  const recentOf = useMemo(() => {
    const m = new Map();
    for (const a of appts) {
      if (!["declined", "expired", "cancelled", "missed", "completed"].includes(a.status)) continue;
      if (Date.parse(a.start) < Date.now() - 30 * 86400000) continue;
      const cur = m.get(a.memberId);
      if (!cur || a.start > cur.start) m.set(a.memberId, a);
    }
    return m;
  }, [appts]);
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const val = (y) => {
      const k = sort.key;
      if (k === "annual" || k === "semi") return y[k].scheduled?.start || y[k].due || y[k].last || "";
      if (k === "next") return y.leftProgram ? "9999" : (liveOf.get(y.id)?.start || y.next.due || "");
      if (k === "templeStatus") return y.temple.status; if (k === "templeIssued") return y.temple.issued || ""; if (k === "templeExpires") return y.temple.expires || "";
      if (k === "advancement") return y.advancement.label;
      if (k.startsWith("dad") || k.startsWith("mom")) return (y[k.slice(0, 3)][k.slice(3).toLowerCase()] || "").toLowerCase();
      if (k === "age") return y.age ?? -1;
      return String(y[k] ?? "").toLowerCase();
    };
    return group.filter(y => matches(y, filter) && (!q || `${y.name} ${y.fullName} ${y.dad.name} ${y.mom.name}`.toLowerCase().includes(q)))
      .sort((a, b) => { const va = val(a), vb = val(b); if (va === vb) return a.name.localeCompare(b.name); return (va < vb ? -1 : 1) * (sort.dir === "asc" ? 1 : -1); });
  }, [group, filter, search, sort, matches, liveOf]);
  const counts = useMemo(() => Object.fromEntries(FILTERS.map(f => [f.id, group.filter(y => matches(y, f.id)).length])), [group, matches]);

  const dueList = group.filter(isDue);
  const updates = youth.flatMap(y => y.updates.filter(u => !u.entered).map(u => ({ ...u, youth: y })));

  // ─── Actions ────────────────────────────────────────────────────────────────
  const act = async (key, fn, ok) => {
    setBusy(key);
    try { await fn(); if (ok) showToast(ok); await load(); } catch (e) { showToast(e.message); }
    setBusy(null);
  };
  const markText = (t, sent = true) => act(`t-${t.id}`, () => post(`/appointments/${t.appt.id}/texts/${t.id}/sent`, { sent }));
  // Phones fill the message in themselves. On a computer, copy it first in case it has to be pasted.
  const sendText = async (e, t) => {
    if (!isComputer()) { setTimeout(() => markText(t), 400); return; }
    e.preventDefault();
    let copied = true;
    try { await navigator.clipboard.writeText(t.body); } catch { copied = false; }
    window.location.href = textHref(t.phone, t.body);
    if (!copied) return showToast("Couldn't copy the message — use Copy, then paste it into the text");
    showToast(isMacComputer() ? "Message copied — paste it into Messages (⌘V)" : "Message copied — paste it (Ctrl+V) if it isn't filled in");
    setTimeout(() => markText(t), 400);
  };
  // After an action that leaves texts to send, open them right away.
  const thenText = async (r) => {
    await load();
    const a = r?.appointment;
    if (a && currentTexts([a]).some(t => !t.sentAt)) setTexting({ apptId: a.id });
  };
  const proposeAll = () => act("bulk", async () => {
    const r = await post("/propose-due", narrowed ? { ids: dueList.map(y => y.id) } : {});
    const ok = r.results.filter(x => x.ok).length, bad = r.results.filter(x => !x.ok);
    showToast(`Proposed ${ok} interview${ok === 1 ? "" : "s"}${bad.length ? `; ${bad.length} need attention (${bad.map(b => b.name.split(",")[0]).slice(0, 3).join(", ")}${bad.length > 3 ? "…" : ""})` : ""}.`);
    if (ok) { await load(); setTexting({}); }
  });

  const onSheet = async (file) => {
    if (!file) return;
    setImporting({ stage: "reading" });
    try {
      const res = await fetch(`${api}/api/youth-interviews/import/preview`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Couldn't read the file");
      setImporting({ stage: "preview", preview: body });
    } catch (e) { setImporting({ stage: "error", error: e.message }); }
    if (sheetRef.current) sheetRef.current.value = "";
  };
  const onDirectory = async (file) => {
    if (!file) return;
    setDirUpload({ stage: "reading" });
    try {
      const res = await fetch(`${api}/api/prayer-list/directory/preview`, { method: "POST", headers: { "Content-Type": "application/pdf" }, body: file });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Upload failed");
      setDirUpload({ stage: "preview", preview: body });
    } catch (e) { setDirUpload({ stage: "error", error: e.message }); }
    if (dirRef.current) dirRef.current.value = "";
  };
  const commitDirectory = () => act("dir", async () => {
    const p = dirUpload.preview;
    const res = await fetch(`${api}/api/prayer-list/directory/commit`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ records: p.records, refreshContacts: true, reportDate: p.reportDate }) });
    const b = await res.json(); if (!res.ok) throw new Error(b.error || "Save failed");
    setDirUpload(null);
  }, "Directory saved");

  if (error) return <div className="panel"><div className="panel-body" style={{ color: "var(--danger)" }}>{error}</div></div>;
  if (!data) return <div className="panel"><div className="panel-body"><span className="spinner" /> Loading…</div></div>;

  const setup = [];
  if (!data.email.configured) setup.push("Email isn't set up (GMAIL_* variables), so invites can only go by text.");
  if (!data.interviewers.some(u => u.position === "bishop")) setup.push("No one in Users has the calling \"Bishop\" — set it so annual interviews have someone to go to.");
  if (!data.interviewers.some(u => u.position !== "bishop")) setup.push("No counselors in Users (calling \"First Counselor\" / \"Second Counselor\").");
  data.interviewers.filter(u => !u.hasEmail).forEach(u => setup.push(`${u.title} has no email in Users, so they won't get calendar invites.`));
  if (!data.calendars.bishop) setup.push("The Bishop Appointment calendar isn't connected (GOOGLE_CALENDAR_ID_BISHOP_APPOINTMENTS).");
  if (!data.calendars.counselor) setup.push("The Counselor calendar isn't connected (GOOGLE_CALENDAR_ID_COUNSELOR).");

  return (
    <div className="scroll youth-iv">
      <input ref={sheetRef} type="file" accept=".xlsx" hidden onChange={e => onSheet(e.target.files?.[0])} />
      <input ref={dirRef} type="file" accept="application/pdf" hidden onChange={e => onDirectory(e.target.files?.[0])} />

      <div className="yi-top">
        <div className="yi-meta">
          {youth.length} youth · Directory {data.directory.lastUploadAt ? `uploaded ${fmtDate(data.directory.lastUploadAt)}` : "not uploaded yet"}
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button className="btn btn-ghost" onClick={() => dirRef.current?.click()}>⇪ Directory PDF</button>
          <button className="btn btn-ghost" onClick={() => sheetRef.current?.click()}>⇪ Import spreadsheet</button>
          <button className="btn btn-ghost" onClick={() => setSettingsOpen(true)}>⚙ Settings</button>
        </div>
      </div>

      {setup.length > 0 && <div className="yi-banner">{setup.map((s, i) => <div key={i}>• {s}</div>)}</div>}

      {!youth.length && (
        <div className="panel"><div className="panel-body empty-state">
          <span className="empty-state-icon">✦</span>
          <div className="empty-state-text" style={{ marginBottom: 16 }}>No youth yet. Upload the church Member List PDF (the weekly directory), then import your youth spreadsheet to bring over interview dates, recommends and parents.</div>
          <button className="btn btn-gold" onClick={() => dirRef.current?.click()}>⇪ Upload directory PDF</button>
        </div></div>
      )}

      {(textQueue.length > 0 || updates.length > 0) && (
        <div className="yi-strip">
          {textQueue.length > 0 && <button className="btn btn-outline" onClick={() => setTexting({})}>✉ {textQueue.length} text{textQueue.length === 1 ? "" : "s"} to send</button>}
          {updates.length > 0 && <button className="btn btn-ghost" onClick={() => document.getElementById("yi-updates")?.scrollIntoView({ behavior: "smooth" })}>{updates.length} contact update{updates.length === 1 ? "" : "s"} to enter in LCR ↓</button>}
        </div>
      )}

      {/* Table */}
      {youth.length > 0 && (
        <div className="panel yi-tablepanel">
          <div className="yi-toolbar">
            <div className="yi-filters">
              {FILTERS.map(f => (
                <button key={f.id} className={`btn ${filter === f.id ? "btn-outline" : "btn-ghost"} yi-filter`} style={filter === f.id ? { color: "var(--gold)", borderColor: "var(--gold-dim)" } : null} onClick={() => setFilter(f.id)}>
                  {f.label} <span style={{ opacity: 0.6, marginLeft: 4 }}>{counts[f.id]}</span>
                </button>
              ))}
            </div>
            <div className="yi-picks">
              <select className={`input ${gender ? "on" : ""}`} aria-label="Gender" value={gender} onChange={e => pickGender(e.target.value)}>
                <option value="">All genders</option><option value="M">Young men</option><option value="F">Young women</option>
              </select>
              <select className={`input ${classKey ? "on" : ""}`} aria-label="Class advancement" value={classKey} onChange={e => setClassKey(e.target.value)}>
                <option value="">All classes</option>
                {gender !== "F" && <optgroup label="Young men">{OFFICES.map(k => <option key={k} value={k}>{CLASS_LABELS[k]}</option>)}</optgroup>}
                {gender !== "M" && <optgroup label="Young women">{YW_CLASSES.map(k => <option key={k} value={k}>{CLASS_LABELS[k]}</option>)}</optgroup>}
              </select>
              {narrowed && <button className="btn btn-ghost" onClick={() => { setGender(""); setClassKey(""); }}>Clear</button>}
            </div>
            <div className="yi-tools">
              <input className="input yi-search" type="search" placeholder="Search youth or parent…" value={search} onChange={e => setSearch(e.target.value)} />
              <button className={`btn ${colsOpen ? "btn-outline" : "btn-ghost"}`} onClick={() => setColsOpen(o => !o)}>Columns</button>
              {dueList.length > 0 && <button className="btn btn-gold" disabled={busy === "bulk"} title={`${narrowed ? "Youth in this gender/class" : "Everyone"} due in the next ${data.settings.dueSoonDays} days with nothing scheduled`} onClick={() => { if (window.confirm(`Propose the best open time for ${narrowed ? "the" : "all"} ${dueList.length} youth ${narrowed ? "in this gender/class " : ""}due in the next ${data.settings.dueSoonDays} days? Each gets a tentative hold on the calendar, emails go out now, and texts are queued for you to send.`)) proposeAll(); }}>
                {busy === "bulk" ? <span className="spinner" /> : null} {narrowed ? "Schedule these due" : "Schedule all due"} ({dueList.length})
              </button>}
            </div>
            {colsOpen && (
              <div className="yi-cols">
                {GROUPS.map(g => <label key={g.id} className="yi-check"><input type="checkbox" checked={!!groups[g.id]} onChange={() => toggleGroup(g.id)} /> {g.label}</label>)}
              </div>
            )}
            <div className="yi-legend"><span className="yi-sw up" /> Updated by a family — enter in LCR</div>
          </div>
          <div className="yi-scroll" ref={tableRef}>
            <table className="yi-table">
              <thead><tr>
                {cols.map(c => <th key={c.key} onClick={() => setSort(s => ({ key: c.key, dir: s.key === c.key && s.dir === "asc" ? "desc" : "asc" }))}>{c.label}{sort.key === c.key ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}</th>)}
              </tr></thead>
              <tbody>
                {rows.map(y => {
                  const live = liveOf.get(y.id) || null;
                  const recent = recentOf.get(y.id) || null;
                  return <Row key={y.id} y={y} hidden={hidden} live={live} recent={recent} busy={busy} on={{
                    edit: () => setEditing(y),
                    schedule: () => setScheduling({ youth: y }),
                    reschedule: () => setScheduling({ youth: y, appt: live, type: live.type }),
                    confirm: () => act(`cf-${live.id}`, async () => thenText(await post(`/appointments/${live.id}/confirm`)), "Confirmed and invites sent"),
                    cancel: () => { if (window.confirm(`Cancel ${y.firstName}'s ${TYPE[live.type].toLowerCase()} interview on ${fmtWhen(live.start)}?${live.status === "confirmed" ? " The family and interviewer will be told." : ""}`)) act(`x-${live.id}`, async () => thenText(await post(`/appointments/${live.id}/cancel`, {})), "Cancelled"); },
                    missed: () => act(`o-${recent.id}`, () => post(`/appointments/${recent.id}/outcome`, { outcome: "missed" }), "Marked as not held"),
                  }} />;
                })}
                {!rows.length && <tr><td colSpan={cols.length} style={{ textAlign: "center", color: "var(--text-muted)", padding: 24 }}>No one matches.</td></tr>}
              </tbody>
            </table>
          </div>
          <SideScroll target={tableRef} />
        </div>
      )}

      {/* Contact updates report */}
      {updates.length > 0 && (
        <div id="yi-updates" className="panel yi-panel">
          <div className="panel-header"><div className="panel-title">Contact info families updated — enter in church records <span className="badge yi-badge">{updates.length}</span></div></div>
          <div className="panel-body">
            {updates.map(u => (
              <div key={u.id} className="yi-line">
                <div style={{ flex: 1 }}><b>{u.youth.name}</b> <span className="yi-muted">· {UPDATE_NAMES[u.field] || u.field}:</span> <span className="yi-upd">{u.value}</span> {u.previous ? <span className="yi-muted">(was {u.previous})</span> : <span className="yi-muted">(new)</span>} <span className="yi-muted">· {fmtDate(u.at)}</span></div>
                <button className="btn btn-outline" onClick={() => act(`u-${u.id}`, () => post(`/youth/${u.youth.id}/updates/${u.id}/entered`), "Marked as entered")}>Entered in LCR</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {editing && <EditModal y={editing} adults={data.adults} settings={data.settings} busy={busy === "edit"} onClose={() => setEditing(null)}
        onSave={(patch) => act("edit", async () => { await call(`/youth/${editing.id}`, { method: "PATCH", body: JSON.stringify(patch) }); setEditing(null); }, "Saved")} />}
      {scheduling && <ScheduleModal s={scheduling} call={call} post={post} onClose={() => setScheduling(null)} onDone={(msg, r) => { setScheduling(null); showToast(msg); thenText(r); }} />}
      {texting && <TextsModal texts={allTexts} apptId={texting.apptId} busy={busy} onSend={sendText} onMark={markText} showToast={showToast} onAll={() => setTexting({})} onClose={() => setTexting(null)} />}
      {settingsOpen && <SettingsModal settings={data.settings} interviewers={data.interviewers} onClose={() => setSettingsOpen(false)}
        onSave={(b) => act("settings", async () => { await call("/settings", { method: "PUT", body: JSON.stringify(b) }); setSettingsOpen(false); }, "Settings saved")} />}
      {importing && <ImportModal imp={importing} onClose={() => setImporting(null)} onPick={() => sheetRef.current?.click()}
        onCommit={() => act("import", async () => { const r = await post("/import/commit", { rows: importing.preview.rows.filter(r => r.memberId) }); setImporting(null); showToast(`Imported ${r.applied} youth`); })} busy={busy === "import"} />}
      {dirUpload && (
        <Modal title="Ward directory" onClose={() => setDirUpload(null)}>
          {dirUpload.stage === "reading" && <div><span className="spinner" /> Reading the PDF…</div>}
          {dirUpload.stage === "error" && <div style={{ color: "var(--danger)" }}>{dirUpload.error}</div>}
          {dirUpload.stage === "preview" && (() => { const p = dirUpload.preview; return (<>
            <div>{p.summary.total} members read{p.reportDate ? ` (report from ${fmtDate(p.reportDate)})` : ""}: {p.summary.added} new, {p.summary.unchanged} already here{p.summary.missing ? `, ${p.summary.missing} no longer listed` : ""}.</div>
            {p.warnings?.length > 0 && <div className="yi-muted" style={{ marginTop: 8 }}>{p.warnings.slice(0, 5).map((w, i) => <div key={i}>• {w}</div>)}</div>}
            <div className="yi-muted" style={{ marginTop: 8 }}>This is the same directory the Member Assignment List uses; saving updates both.</div>
            <div className="yi-modal-actions"><button className="btn btn-ghost" onClick={() => setDirUpload(null)}>Cancel</button><button className="btn btn-gold" disabled={busy === "dir"} onClick={commitDirectory}>Save directory</button></div>
          </>); })()}
        </Modal>
      )}
      {toast && <div className="toast">{toast}</div>}
      <style>{CSS}</style>
    </div>
  );
}

// A sideways scroll bar for the table that stays at the bottom of the screen,
// so it's reachable without going to the end of the table first.
function SideScroll({ target }) {
  const bar = useRef(null);
  const [size, setSize] = useState({ content: 0, box: 0 });
  useEffect(() => {
    const box = target.current, b = bar.current;
    if (!box || !b) return;
    const measure = () => setSize({ content: box.scrollWidth, box: box.clientWidth });
    const fromBox = () => { if (Math.abs(b.scrollLeft - box.scrollLeft) > 1) b.scrollLeft = box.scrollLeft; };
    const fromBar = () => { if (Math.abs(b.scrollLeft - box.scrollLeft) > 1) box.scrollLeft = b.scrollLeft; };
    const ro = new ResizeObserver(measure);
    ro.observe(box); ro.observe(box.firstElementChild);
    box.addEventListener("scroll", fromBox, { passive: true });
    b.addEventListener("scroll", fromBar, { passive: true });
    measure();
    return () => { ro.disconnect(); box.removeEventListener("scroll", fromBox); b.removeEventListener("scroll", fromBar); };
  }, [target]);
  const needed = size.content > size.box + 1;
  return <div ref={bar} className="yi-side" aria-hidden="true" style={{ width: size.box || undefined, visibility: needed ? "visible" : "hidden", height: needed ? undefined : 0 }}><div style={{ width: size.content, height: 1 }} /></div>;
}

// ─── Table row ────────────────────────────────────────────────────────────────
function InterviewCell({ c }) {
  return (
    <div className="yi-cell">
      {c.scheduled ? <div><span className={`yi-chip ${c.scheduled.status === "confirmed" ? "ok" : "wait"}`}>{c.scheduled.status === "confirmed" ? "✓" : "…"} {fmtWhen(c.scheduled.start)}</span></div>
        : c.due ? <div className={c.overdue ? "yi-over" : "yi-muted"}>{c.overdue ? `Overdue since ${fmtDate(c.due)}` : c.due <= todayISO() ? "Due now" : `Next ${fmtDate(c.due)}`}</div> : null}
      {c.last && <div className="yi-muted">Last {fmtDate(c.last)}</div>}
      {!c.last && !c.scheduled && !c.due && <span className="yi-muted">—</span>}
    </div>
  );
}
const RECENT = {
  declined: (a) => `Declined ${fmtDate(a.start)}${(a.history || []).slice(-1)[0]?.note ? `: “${a.history.slice(-1)[0].note}”` : ""}`,
  expired: (a) => `No answer to ${fmtDate(a.start)} invite`,
  cancelled: (a) => `Cancelled ${fmtDate(a.start)}`,
  missed: (a) => `Missed ${fmtDate(a.start)}`,
  completed: (a) => `Held ${fmtDate(a.start)}${a.autoCompleted ? " (marked automatically)" : ""}`,
};
function NextCell({ y, live, recent, busy, on }) {
  if (y.leftProgram) return <span className="yi-muted">Left program</span>;
  if (live) return (
    <div className="yi-cell">
      <div><b>{TYPE[live.type]}</b> · {fmtWhen(live.start)}</div>
      <div><span className={`yi-chip ${live.status === "confirmed" ? "ok" : live.status === "needs_attention" ? "bad" : "wait"}`} style={{ marginLeft: 0 }}>{STATUS_NAMES[live.status]}</span> <span className="yi-muted">{live.interviewerTitle}</span></div>
      {live.familyNote && <div className="yi-muted yi-note">“{live.familyNote}”</div>}
      {live.calendarError && <div className="yi-over">Calendar: {live.calendarError}</div>}
      <div className="yi-acts">
        {live.status === "proposed" && <button className="btn btn-ghost" disabled={busy === `cf-${live.id}`} onClick={on.confirm}>Confirm</button>}
        <button className="btn btn-ghost" onClick={on.reschedule}>{live.status === "needs_attention" ? "Pick new time" : "Reschedule"}</button>
        <button className="btn btn-ghost" onClick={on.cancel}>Cancel</button>
      </div>
    </div>
  );
  const who = y.bishopOnly || y.next.type === "annual" ? "bishop" : "counselor";
  return (
    <div className="yi-cell">
      <div><b>{TYPE[y.next.type]}</b> <span className="yi-muted">({who})</span></div>
      <div className={y.next.overdue ? "yi-over" : "yi-muted"}>{y.next.never ? "None on record — due now" : y.next.overdue ? `Overdue since ${fmtDate(y.next.due)}` : y.next.due <= todayISO() ? "Due now" : `Due ${fmtDate(y.next.due)}`}</div>
      {recent && <div className="yi-muted yi-note">{RECENT[recent.status](recent)}{recent.status === "completed" && recent.autoCompleted && <> · <button className="yi-link" onClick={on.missed}>didn't happen?</button></>}</div>}
      <div className="yi-acts"><button className="btn btn-outline" onClick={on.schedule}>Schedule</button></div>
    </div>
  );
}
const Phone = ({ n }) => <>{n}<div><a className="yi-link" href={textHref(n)}>Text</a> · <a className="yi-link" href={callHref(n)}>Call</a></div></>;
function Row({ y, hidden, live, recent, busy, on }) {
  const upd = new Set(y.updatedFields);
  const show = (k) => !hidden.has(k);
  const dash = <span className="yi-muted">—</span>;
  const u = (k, f, v) => show(k) && <td className={upd.has(f) ? "yi-updated" : ""}>{v || dash}</td>;
  const trCls = { current: "ok", expiring: "wait", expired: "bad" }[y.temple.status] || "";
  const guess = (p) => p.guessed && <span className="yi-guess" title="Guessed from the directory — tap the name to confirm">?</span>;
  return (
    <tr className={y.leftProgram ? "left" : ""}>
      <td className="yi-namecell"><button className="yi-name" onClick={on.edit}>{y.name}</button>{!y.baptized && <span className="yi-chip">UB</span>}{!y.inDirectory && <span className="yi-chip bad">Not in directory</span>}</td>
      <td>{y.age}</td>
      <td>{y.gender}</td>
      <td>{y.statusLabel}</td>
      <td className="yi-next"><NextCell y={y} live={live} recent={recent} busy={busy} on={on} /></td>
      {show("annual") && <td><InterviewCell c={y.annual} /></td>}
      {show("semi") && <td><InterviewCell c={y.semi} />{y.bishopOnly && <div className="yi-muted">with bishop</div>}</td>}
      {show("templeStatus") && <td><span className={`yi-chip ${trCls}`} style={{ marginLeft: 0 }}>{y.temple.label}</span></td>}
      {show("templeIssued") && <td>{fmtDate(y.temple.issued) || dash}</td>}
      {show("templeExpires") && <td>{fmtMonth(y.temple.expires) || dash}</td>}
      {show("advancement") && <td>{y.advancement.label}{y.advancement.due && <span className="yi-chip wait">To {y.advancement.due}</span>}</td>}
      {u("youthPhone", "youthPhone", y.youthPhone && <Phone n={y.youthPhone} />)}
      {u("youthEmail", "youthEmail", y.youthEmail)}
      {show("dadName") && <td>{y.dad.name || dash}{guess(y.dad)}</td>}
      {u("dadPhone", "dadPhone", y.dad.phone && <Phone n={y.dad.phone} />)}
      {u("dadEmail", "dadEmail", y.dad.email)}
      {show("momName") && <td>{y.mom.name || dash}{guess(y.mom)}</td>}
      {u("momPhone", "momPhone", y.mom.phone && <Phone n={y.mom.phone} />)}
      {u("momEmail", "momEmail", y.mom.email)}
    </tr>
  );
}

// ─── Modals ───────────────────────────────────────────────────────────────────
function Modal({ title, onClose, children, wide }) {
  return (
    <div className="yi-modal-bg" onClick={onClose}>
      <div className="panel yi-modal" style={wide ? { maxWidth: 760 } : null} onClick={e => e.stopPropagation()}>
        <div className="panel-header"><div className="panel-title">{title}</div><button className="btn btn-ghost" onClick={onClose}>✕</button></div>
        <div className="panel-body">{children}</div>
      </div>
    </div>
  );
}
const Field = ({ label, children, hint }) => <label className="field yi-field"><span className="label">{label}</span>{children}{hint && <span className="yi-muted" style={{ fontSize: 10 }}>{hint}</span>}</label>;

// Lists texts to send. Ones handled while it's open stay, so a miss can be redone.
function TextsModal({ texts, apptId, busy, onSend, onMark, onAll, onClose, showToast }) {
  const [handled, setHandled] = useState(() => new Set());
  const touch = (t) => setHandled(s => new Set(s).add(t.id));
  const shown = texts.filter(t => (!apptId || t.appt.id === apptId) && (!t.sentAt || handled.has(t.id)));
  const left = shown.filter(t => !t.sentAt).length;
  const more = apptId ? texts.filter(t => !t.sentAt && t.appt.id !== apptId).length : 0;
  const help = isMacComputer() ? "Click Text: it copies the note and opens Messages to that person. Paste it (⌘V) and send."
    : isComputer() ? "Click Text: it opens your computer's texting app (Phone Link on Windows) and copies the note, so you can paste it (Ctrl+V) if it isn't filled in. If nothing opens, text from your phone instead."
    : "Tap Text: it opens Messages with the note filled in, sent from your own number.";
  return (
    <Modal title={left ? `Texts to send (${left})` : "Texts to send — all done"} onClose={onClose} wide>
      <div className="yi-help">{help}</div>
      {!shown.length && <div className="yi-muted">No texts waiting.</div>}
      {shown.map(t => (
        <div key={t.id} className="yi-line">
          <div className="yi-who">
            <div><b>{t.name}</b> <span className="yi-muted">· {t.key} · {t.kind === "invite" ? "invite" : t.kind === "confirm" ? "confirmation" : "cancellation"} · {t.phone}{t.emailed ? " · also emailed" : ""}</span></div>
            <div className="yi-muted">{t.body}</div>
          </div>
          {t.sentAt ? (<>
            <span className="yi-chip ok">✓ Checked off</span>
            <button className="btn btn-ghost" disabled={busy === `t-${t.id}`} onClick={() => onMark(t, false)}>Undo</button>
          </>) : (<>
            <a className="btn btn-gold" href={textHref(t.phone, t.body)} onClick={e => { touch(t); onSend(e, t); }}>Text</a>
            <button className="btn btn-ghost" onClick={async () => { try { await navigator.clipboard.writeText(t.body); showToast("Copied"); } catch { showToast("Couldn't copy — select the message and copy it"); } }}>Copy</button>
            <button className="btn btn-ghost" disabled={busy === `t-${t.id}`} onClick={() => { touch(t); onMark(t); }}>Skip</button>
          </>)}
        </div>
      ))}
      <div className="yi-modal-actions">
        {more > 0 && <button className="btn btn-ghost" onClick={onAll}>Show {more} more for other families</button>}
        <button className="btn btn-outline" onClick={onClose}>{left ? "Later" : "Done"}</button>
      </div>
    </Modal>
  );
}

function ScheduleModal({ s, call, post, onClose, onDone }) {
  const { youth: y, appt } = s;
  const [type, setType] = useState(s.type || y.next.type);
  const [sug, setSug] = useState(null);
  const [err, setErr] = useState(null);
  const [pick, setPick] = useState(null);            // { interviewerId, start }
  const [custom, setCustom] = useState("");
  const [notify, setNotify] = useState({ youth: true, dad: true, mom: true });
  const [busy, setBusy] = useState(false);
  const [interviewerId, setInterviewerId] = useState(appt?.interviewerUserId || "");

  useEffect(() => {
    let live = true;
    setSug(null); setErr(null);
    post(`/youth/${y.id}/suggest`, { type, ...(interviewerId ? { interviewerId } : {}) })
      .then(r => { if (!live) return; setSug(r); const o = r.options.find(o => o.slots.length); if (o && !appt) setPick({ interviewerId: o.interviewer.id, start: o.slots[0].start }); })
      .catch(e => live && setErr(e.message));
    return () => { live = false; };
  }, [y.id, type, interviewerId]); // eslint-disable-line react-hooks/exhaustive-deps

  const customISO = custom ? new Date(custom).toISOString() : null;   // browser local time; the ward is in one zone
  const chosen = customISO ? { interviewerId: pick?.interviewerId || interviewerId || sug?.options?.[0]?.interviewer.id, start: customISO } : pick;

  const submit = async (force = false) => {
    if (!chosen?.start || !chosen?.interviewerId) return setErr("Pick a time");
    setBusy(true); setErr(null);
    try {
      if (appt) {
        const r = await post(`/appointments/${appt.id}/reschedule`, { start: chosen.start, force });
        onDone(`Moved to ${fmtWhen(chosen.start)}${appt.status === "confirmed" ? " — updated invites sent" : " — new invite sent"}`, r);
      } else {
        const r = await post(`/youth/${y.id}/propose`, { type, interviewerId: chosen.interviewerId, start: chosen.start, notify, force });
        const emails = (r.appointment.emails || []).filter(e => e.ok).length;
        onDone(`Proposed ${fmtWhen(chosen.start)}. ${emails ? `${emails} email${emails > 1 ? "s" : ""} sent. ` : ""}${r.appointment.outbox.length ? "Now send the texts." : ""}`, r);
      }
    } catch (e) {
      if (e.body?.conflict && window.confirm(`${e.message} Book it anyway?`)) { setBusy(false); return submit(true); }
      setErr(e.message);
    }
    setBusy(false);
  };

  const who = [["youth", y.fullName, y.youthPhone, y.youthEmail], ["dad", y.dad.name, y.dad.phone, y.dad.email], ["mom", y.mom.name, y.mom.phone, y.mom.email]].filter(r => r[1] || r[2] || r[3]);
  const unreachable = who.filter(r => !r[2] && !r[3]);

  return (
    <Modal title={`${appt ? "Reschedule" : "Schedule"} — ${y.name}`} onClose={onClose} wide>
      {!appt && (
        <div style={{ display: "flex", gap: 6, marginBottom: 10 }}>
          {["annual", "semi"].map(t => <button key={t} className={`btn ${type === t ? "btn-gold" : "btn-ghost"}`} onClick={() => setType(t)}>{TYPE[t]}{y.next.type === t ? " (due)" : ""}</button>)}
        </div>
      )}
      {sug && <div className="yi-muted" style={{ marginBottom: 10 }}>{sug.rule} {sug.due ? `Due ${fmtDate(sug.due)}.` : ""} Slots are 15 minutes inside office hours, as close to other appointments as possible.</div>}
      {err && <div style={{ color: "var(--danger)", marginBottom: 10 }}>{err}</div>}
      {!sug && !err && <div><span className="spinner" /> Checking calendars…</div>}
      {sug?.options.map(o => (
        <div key={o.interviewer.id} style={{ marginBottom: 12 }}>
          <div className="label" style={{ marginBottom: 6 }}>{o.interviewer.title}</div>
          {o.error && <div style={{ color: "var(--danger)", fontSize: 11 }}>{o.error}</div>}
          {!o.error && !o.slots.length && <div className="yi-muted">No open times in the next few weeks — try a specific time below.</div>}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {o.slots.map(sl => {
              const on = !customISO && pick?.start === sl.start && pick?.interviewerId === o.interviewer.id;
              return <button key={sl.start} className={`btn ${on ? "btn-gold" : "btn-outline"}`} style={{ fontSize: 11 }} onClick={() => { setCustom(""); setPick({ interviewerId: o.interviewer.id, start: sl.start }); }}>
                {sl.label}{sl.nextTo ? " ★" : ""}
              </button>;
            })}
          </div>
        </div>
      ))}
      {sug && (
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
          <Field label="Or a specific time"><input className="input" type="datetime-local" step={900} value={custom} onChange={e => setCustom(e.target.value)} /></Field>
          <Field label="Interviewer">
            <select className="input" value={interviewerId} onChange={e => setInterviewerId(e.target.value)}>
              <option value="">Suggested ({sug.options.map(o => o.interviewer.title).join(" / ")})</option>
              {sug.choices.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
          </Field>
        </div>
      )}
      {!appt && (
        <>
          <div className="label" style={{ marginTop: 14, marginBottom: 6 }}>Let them know</div>
          {who.map(([k, name, phone, email]) => (
            <label key={k} className="yi-check">
              <input type="checkbox" checked={notify[k]} onChange={e => setNotify(n => ({ ...n, [k]: e.target.checked }))} />
              {name || (k === "youth" ? "Youth" : k)} <span className="yi-muted">· {[email && "email", phone && "text"].filter(Boolean).join(" + ") || "no contact info"}</span>
            </label>
          ))}
          {unreachable.length > 0 && <div className="yi-muted" style={{ marginTop: 6 }}>No phone or email for {unreachable.map(r => r[1]).join(", ")} — add one in the youth's details, or they'll only hear about it from someone else.</div>}
          <div className="yi-muted" style={{ marginTop: 6 }}>★ = right next to another appointment. Parents are always included unless you uncheck them.</div>
          <div className="yi-muted" style={{ marginTop: 6 }}>Emails go out when you click Send invite. Texts come up next, for you to send.</div>
        </>
      )}
      <div className="yi-modal-actions">
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn btn-gold" disabled={busy || !chosen?.start} onClick={() => submit(false)}>{busy ? <span className="spinner" /> : null}{appt ? "Move it" : "Send invite"}</button>
      </div>
    </Modal>
  );
}

function ParentEditor({ label, p, adults, gender, onChange }) {
  const mode = p === null ? "guess" : p?.none ? "none" : p?.memberId ? "member" : "manual";
  return (
    <div className="yi-parent">
      <div className="label">{label}</div>
      <select className="input" value={mode} onChange={e => {
        const m = e.target.value;
        onChange(m === "guess" ? null : m === "none" ? { none: true } : m === "member" ? { memberId: adults.find(a => a.gender === gender)?.id || adults[0]?.id } : { name: "", phone: "", email: "" });
      }}>
        <option value="guess">Use the directory's guess</option>
        <option value="member">Pick from the directory</option>
        <option value="manual">Type it in</option>
        <option value="none">None / not in the home</option>
      </select>
      {mode === "member" && (
        <select className="input" value={p.memberId} onChange={e => onChange({ ...p, memberId: e.target.value })}>
          {adults.filter(a => !gender || a.gender === gender || a.id === p.memberId).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      )}
      {mode === "manual" && <input className="input" placeholder="Name" value={p.name || ""} onChange={e => onChange({ ...p, name: e.target.value })} />}
      {(mode === "member" || mode === "manual") && (<>
        <input className="input" placeholder={mode === "member" ? "Phone (blank = directory)" : "Phone"} value={p.phone ?? ""} onChange={e => onChange({ ...p, phone: e.target.value })} />
        <input className="input" placeholder={mode === "member" ? "Email (blank = directory)" : "Email"} value={p.email ?? ""} onChange={e => onChange({ ...p, email: e.target.value })} />
      </>)}
    </div>
  );
}

function EditModal({ y, adults, settings, busy, onClose, onSave }) {
  const parentInit = (p) => (p.guessed ? null : p.none ? { none: true } : p.memberId ? { memberId: p.memberId } : { name: p.name, phone: p.phone, email: p.email });
  const [init] = useState(() => ({
    status: y.status, baptized: y.baptized, recordedOffice: y.recordedOffice || "",
    temple: { has: !!y.temple.has || !!y.temple.expires, issued: y.temple.issued || "", expires: y.temple.expires ? y.temple.expires.slice(0, 7) : "" },
    lastAnnual: y.annual.last || "", lastSemi: y.semi.last || "",
    youthPhone: y.youthPhone || "", youthEmail: y.youthEmail || "",
    dad: parentInit(y.dad), mom: parentInit(y.mom),
    notes: y.notes, leftProgram: y.leftProgram,
  }));
  const [f, setF] = useState(init);
  const set = (k, v) => setF(x => ({ ...x, [k]: v }));
  // Only send what changed, so directory values don't turn into overrides.
  const save = () => {
    const clean = (p) => (p && !p.none ? Object.fromEntries(Object.entries(p).filter(([, v]) => v !== "")) : p);
    const out = {};
    for (const k of Object.keys(f)) {
      if (JSON.stringify(f[k]) === JSON.stringify(init[k])) continue;
      if (k === "temple") out.temple = { has: f.temple.has, issued: f.temple.issued || null, expires: f.temple.expires ? `${f.temple.expires}-01` : null };
      else if (k === "lastAnnual" || k === "lastSemi") out[k] = f[k] || null;
      else if (k === "dad" || k === "mom") out[k] = clean(f[k]);
      else out[k] = f[k];
    }
    if (!Object.keys(out).length) return onClose();
    onSave(out);
  };
  return (
    <Modal title={y.name} onClose={onClose} wide>
      <div className="yi-muted" style={{ marginBottom: 10 }}>Age {y.age} · {y.gender === "M" ? "Young man" : y.gender === "F" ? "Young woman" : ""} · born {fmtDate(y.birthDate)}</div>
      <div className="yi-grid">
        <Field label="Activity">
          <select className="input" value={f.status} onChange={e => set("status", e.target.value)}>
            <option value="active">Active</option><option value="less_active">Less active</option><option value="inactive">Inactive</option>
          </select>
        </Field>
        <Field label="Baptized">
          <select className="input" value={f.baptized ? "y" : "n"} onChange={e => set("baptized", e.target.value === "y")}><option value="y">Yes</option><option value="n">No (UB)</option></select>
        </Field>
        {y.gender === "M" && (
          <Field label="Priesthood office held" hint={y.advancement.due ? `Old enough for ${y.advancement.due}` : null}>
            <select className="input" value={f.recordedOffice} onChange={e => set("recordedOffice", e.target.value)}>
              <option value="">Not recorded / none</option><option value="deacon">Deacon</option><option value="teacher">Teacher</option><option value="priest">Priest</option>
            </select>
          </Field>
        )}
        <Field label="Last annual interview"><input className="input" type="date" value={f.lastAnnual} onChange={e => set("lastAnnual", e.target.value)} /></Field>
        <Field label="Last semi-annual interview"><input className="input" type="date" value={f.lastSemi} onChange={e => set("lastSemi", e.target.value)} /></Field>
      </div>
      <div className="label" style={{ marginTop: 12 }}>Temple recommend</div>
      <div className="yi-grid">
        <Field label="Has one"><select className="input" value={f.temple.has ? "y" : "n"} onChange={e => set("temple", { ...f.temple, has: e.target.value === "y" })}><option value="n">No</option><option value="y">Yes</option></select></Field>
        <Field label="Issued"><input className="input" type="date" value={f.temple.issued} onChange={e => set("temple", { ...f.temple, issued: e.target.value })} /></Field>
        <Field label="Expires (month)" hint={`Blank = issued + ${settings.recommendValidMonths} months`}><input className="input" type="month" value={f.temple.expires} onChange={e => set("temple", { ...f.temple, expires: e.target.value })} /></Field>
      </div>
      <div className="label" style={{ marginTop: 12 }}>Contacts</div>
      <div className="yi-grid">
        <Field label="Youth phone"><input className="input" value={f.youthPhone || ""} onChange={e => set("youthPhone", e.target.value)} /></Field>
        <Field label="Youth email"><input className="input" value={f.youthEmail || ""} onChange={e => set("youthEmail", e.target.value)} /></Field>
      </div>
      <div className="yi-grid">
        <ParentEditor label={`Dad${y.dad.guessed ? ` (guess: ${y.dad.name})` : ""}`} p={f.dad} adults={adults} gender="M" onChange={v => set("dad", v)} />
        <ParentEditor label={`Mom${y.mom.guessed ? ` (guess: ${y.mom.name})` : ""}`} p={f.mom} adults={adults} gender="F" onChange={v => set("mom", v)} />
      </div>
      <Field label="Notes"><textarea className="input" rows={3} value={f.notes} onChange={e => set("notes", e.target.value)} /></Field>
      <label className="yi-check"><input type="checkbox" checked={f.leftProgram} onChange={e => set("leftProgram", e.target.checked)} /> No longer in the youth program (graduated, moved to elders quorum, etc.)</label>
      <div className="yi-modal-actions"><button className="btn btn-ghost" onClick={onClose}>Cancel</button><button className="btn btn-gold" disabled={busy} onClick={save}>{busy ? <span className="spinner" /> : null}Save</button></div>
    </Modal>
  );
}

function HoursEditor({ list, onChange }) {
  return (
    <div>
      {list.map((h, i) => (
        <div key={i} style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 6, flexWrap: "wrap" }}>
          <select className="input" style={{ width: 130 }} value={h.dow} onChange={e => onChange(list.map((x, j) => j === i ? { ...x, dow: +e.target.value } : x))}>{DAYS.map((d, k) => <option key={k} value={k}>{d}</option>)}</select>
          <select className="input" style={{ width: 130 }} value={h.start === "church" ? "church" : "time"} onChange={e => onChange(list.map((x, j) => j === i ? { ...x, start: e.target.value === "church" ? "church" : "18:00" } : x))}>
            <option value="church">after church</option><option value="time">from…</option>
          </select>
          {h.start !== "church" && <input className="input" type="time" style={{ width: 110 }} value={h.start} onChange={e => onChange(list.map((x, j) => j === i ? { ...x, start: e.target.value } : x))} />}
          <span className="yi-muted">until</span>
          <input className="input" type="time" style={{ width: 110 }} value={h.end} onChange={e => onChange(list.map((x, j) => j === i ? { ...x, end: e.target.value } : x))} />
          <button className="btn btn-ghost" onClick={() => onChange(list.filter((_, j) => j !== i))}>✕</button>
        </div>
      ))}
      <button className="btn btn-ghost" onClick={() => onChange([...list, { dow: 0, start: "church", end: "15:30" }])}>+ Add hours</button>
    </div>
  );
}

function SettingsModal({ settings, interviewers, onClose, onSave }) {
  const [s, setS] = useState(() => JSON.parse(JSON.stringify(settings)));
  const counselors = interviewers.filter(u => u.position !== "bishop");
  const CLS = [["deacon", "Deacons"], ["teacher", "Teachers"], ["priest", "Priests"], ["gatherers", "Gatherers of Light"], ["messengers", "Messengers of Hope"], ["builders", "Builders of Faith"]];
  return (
    <Modal title="Youth interview settings" onClose={onClose} wide>
      <div className="label">Bishop's office hours</div>
      <HoursEditor list={s.officeHours.bishop} onChange={v => setS(x => ({ ...x, officeHours: { ...x.officeHours, bishop: v } }))} />
      <div className="label" style={{ marginTop: 12 }}>Counselors' office hours</div>
      <HoursEditor list={s.officeHours.counselor} onChange={v => setS(x => ({ ...x, officeHours: { ...x.officeHours, counselor: v } }))} />
      <div className="yi-grid" style={{ marginTop: 12 }}>
        <Field label="Church usually ends" hint="Used when there's no “Church” event on the calendar that Sunday"><input className="input" type="time" value={s.churchEnds} onChange={e => setS(x => ({ ...x, churchEnds: e.target.value }))} /></Field>
        <Field label="Minimum notice (days)"><input className="input" type="number" min={0} max={30} value={s.minNoticeDays} onChange={e => setS(x => ({ ...x, minNoticeDays: e.target.value }))} /></Field>
        <Field label="Look ahead (weeks)"><input className="input" type="number" min={1} max={26} value={s.searchWeeks} onChange={e => setS(x => ({ ...x, searchWeeks: e.target.value }))} /></Field>
        <Field label="“Due soon” window (days)"><input className="input" type="number" min={7} max={120} value={s.dueSoonDays} onChange={e => setS(x => ({ ...x, dueSoonDays: e.target.value }))} /></Field>
        <Field label="Recommend valid (months)"><input className="input" type="number" min={1} max={60} value={s.recommendValidMonths} onChange={e => setS(x => ({ ...x, recommendValidMonths: e.target.value }))} /></Field>
        <Field label="Where (shown to families)"><input className="input" value={s.location} onChange={e => setS(x => ({ ...x, location: e.target.value }))} /></Field>
      </div>
      <div className="label" style={{ marginTop: 12 }}>Counselor for semi-annual interviews</div>
      <div className="yi-grid">
        {CLS.map(([k, label]) => (
          <Field key={k} label={label}>
            <select className="input" value={s.counselorByClass[k] || ""} onChange={e => setS(x => ({ ...x, counselorByClass: { ...x.counselorByClass, [k]: e.target.value } }))}>
              <option value="">Whoever is open soonest</option>
              {counselors.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
          </Field>
        ))}
      </div>
      <div className="yi-modal-actions"><button className="btn btn-ghost" onClick={onClose}>Cancel</button><button className="btn btn-gold" onClick={() => onSave(s)}>Save</button></div>
    </Modal>
  );
}

function ImportModal({ imp, onClose, onPick, onCommit, busy }) {
  return (
    <Modal title="Import youth spreadsheet" onClose={onClose}>
      {imp.stage === "reading" && <div><span className="spinner" /> Reading…</div>}
      {imp.stage === "error" && <><div style={{ color: "var(--danger)" }}>{imp.error}</div><div className="yi-modal-actions"><button className="btn btn-outline" onClick={onPick}>Pick another file</button></div></>}
      {imp.stage === "preview" && (() => { const p = imp.preview; const r = p.rows.filter(x => x.memberId); return (<>
        <div>Matched <b>{p.matched}</b> of {p.rows.length} rows to the directory.</div>
        <ul className="yi-muted" style={{ marginTop: 8 }}>
          <li>{r.filter(x => x.inactive).length} inactive (yellow), {r.filter(x => x.unbaptized).length} unbaptized (UB)</li>
          <li>{r.filter(x => x.lastAnnual).length} annual and {r.filter(x => x.lastSemi).length} semi-annual dates</li>
          <li>{r.filter(x => x.templeExpires).length} temple recommend expirations</li>
          <li>{r.filter(x => x.dadName || x.momName).length} with parent names</li>
        </ul>
        {p.unmatched.length > 0 && <div className="yi-muted" style={{ marginTop: 8 }}>Not in the directory (skipped): {p.unmatched.join("; ")}</div>}
        <div className="yi-muted" style={{ marginTop: 8 }}>Emails in the sheet are added as the youth's email only where the directory has none — check whose they are. Notes from “App issues” go into each youth's notes.</div>
        <div className="yi-modal-actions"><button className="btn btn-ghost" onClick={onClose}>Cancel</button><button className="btn btn-gold" disabled={busy || !p.matched} onClick={onCommit}>{busy ? <span className="spinner" /> : null}Import {p.matched}</button></div>
      </>); })()}
    </Modal>
  );
}

const CSS = `
  .youth-iv .yi-top { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 14px; }
  .youth-iv .yi-meta { font-size: 11px; color: var(--text-muted); letter-spacing: 0.04em; }
  .youth-iv .yi-banner { border: 1px solid var(--gold-dim); background: var(--gold-glow); color: var(--text); border-radius: var(--radius-lg); padding: 10px 14px; font-size: 12px; margin-bottom: 14px; line-height: 1.6; }
  .youth-iv .yi-panel { margin-bottom: 16px; }
  .youth-iv .yi-badge { background: var(--gold-glow); color: var(--gold); margin-left: 8px; }
  .youth-iv .yi-help { font-size: 11px; color: var(--text-muted); margin-bottom: 10px; }
  .youth-iv .yi-line { display: flex; gap: 8px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--border); font-size: 12px; flex-wrap: wrap; }
  .youth-iv .yi-who { flex: 1 1 0; min-width: 0; overflow-wrap: anywhere; }
  .youth-iv .yi-line:last-child { border-bottom: 0; }
  .youth-iv .yi-muted { color: var(--text-muted); font-size: 11px; }
  .youth-iv .yi-upd { color: var(--gold); font-weight: 600; }
  .youth-iv .yi-over { color: var(--danger); font-size: 11px; font-weight: 600; }
  .youth-iv .yi-chip { display: inline-block; margin-left: 6px; font-size: 9px; letter-spacing: 0.06em; text-transform: uppercase; padding: 1px 6px; border-radius: 2px; border: 1px solid var(--border2); color: var(--text-muted); white-space: nowrap; }
  .youth-iv .yi-chip.ok { border-color: rgba(74,122,94,0.6); color: var(--success); }
  .youth-iv .yi-chip.wait { border-color: var(--gold-dim); color: var(--gold); }
  .youth-iv .yi-chip.bad { border-color: rgba(160,90,90,0.5); color: var(--danger); }
  .youth-iv .yi-cell .yi-chip { margin-left: 0; }
  .youth-iv .yi-guess { margin-left: 4px; font-size: 10px; color: var(--gold); cursor: help; }
  .youth-iv .yi-toolbar { padding: 12px 14px; border-bottom: 1px solid var(--border); display: flex; flex-direction: column; gap: 10px; }
  .youth-iv .yi-filters { display: flex; gap: 4px; flex-wrap: wrap; }
  .youth-iv .yi-filter { padding: 4px 10px; font-size: 10px; white-space: nowrap; }
  .youth-iv .yi-picks { display: flex; gap: 8px; align-items: center; }
  .youth-iv .yi-picks .input { width: auto; min-width: 0; max-width: 200px; }
  .youth-iv .yi-picks .input.on { color: var(--gold); border-color: var(--gold-dim); }
  .youth-iv .yi-tools { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .youth-iv .yi-search { max-width: 260px; }
  .youth-iv .yi-cols { display: flex; gap: 4px 16px; flex-wrap: wrap; }
  .youth-iv .yi-legend { display: flex; gap: 8px; align-items: center; font-size: 10px; color: var(--text-muted); }
  .youth-iv .yi-sw { display: inline-block; width: 12px; height: 12px; border-radius: 2px; border: 1px solid var(--border2); }
  .youth-iv .yi-sw.up { box-shadow: inset 0 0 0 2px var(--gold); }
  .youth-iv tr.left td { color: var(--text-muted); }
  /* The table scrolls inside its own box so the header row can stay put. */
  .youth-iv .yi-scroll { overflow: auto; max-height: calc(100vh - 170px); max-height: calc(100dvh - 170px); -webkit-overflow-scrolling: touch; overscroll-behavior-x: contain; }
  /* At the end of the table, scrolling carries on down the page. */
  .youth-iv .yi-tablepanel { overflow: clip; }
  .youth-iv .yi-scroll::-webkit-scrollbar, .youth-iv .yi-side::-webkit-scrollbar { width: 12px; height: 14px; }
  .youth-iv .yi-scroll::-webkit-scrollbar:horizontal { height: 0; }
  .youth-iv .yi-scroll::-webkit-scrollbar-track, .youth-iv .yi-side::-webkit-scrollbar-track { background: var(--surface3); }
  .youth-iv .yi-scroll::-webkit-scrollbar-thumb, .youth-iv .yi-side::-webkit-scrollbar-thumb { background: var(--text-muted); border: 3px solid var(--surface3); border-radius: 7px; }
  .youth-iv .yi-side { position: sticky; bottom: 0; z-index: 4; overflow-x: auto; overflow-y: hidden; background: var(--surface3); }
  @media (hover: none) and (pointer: coarse) { .youth-iv .yi-side { display: none; } }
  .youth-iv .yi-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 12px; }
  .youth-iv .yi-table th { text-align: left; font-size: 10px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--text-muted); font-weight: 600; padding: 10px; border-bottom: 1px solid var(--border2); cursor: pointer; white-space: nowrap; background: var(--surface3); position: sticky; top: 0; z-index: 2; }
  .youth-iv .yi-table td { padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: top; white-space: nowrap; background: var(--surface); }
  .youth-iv .yi-table tbody tr:nth-child(even) td { background: var(--surface2); }
  .youth-iv .yi-table td.yi-updated { box-shadow: inset 0 0 0 2px var(--gold); }
  .youth-iv .yi-table th:first-child, .youth-iv .yi-table td:first-child { position: sticky; left: 0; box-shadow: 1px 0 0 var(--border2); }
  .youth-iv .yi-table td:first-child { z-index: 1; }
  .youth-iv .yi-table th:first-child { z-index: 3; }
  .youth-iv .yi-next { min-width: 200px; }
  .youth-iv .yi-acts { display: flex; gap: 4px; margin-top: 4px; flex-wrap: wrap; }
  .youth-iv .yi-acts .btn { padding: 4px 10px; font-size: 10px; }
  .youth-iv .yi-note { white-space: normal; max-width: 240px; }
  .youth-iv .yi-link { background: none; border: 0; padding: 0; color: var(--gold); font: inherit; cursor: pointer; text-decoration: underline; }
  .youth-iv .yi-strip { display: flex; gap: 8px; flex-wrap: wrap; margin: 12px 0; }
  .youth-iv .yi-name { background: none; border: 0; padding: 0; color: var(--text); font: inherit; cursor: pointer; text-decoration: underline dotted var(--text-muted); text-underline-offset: 3px; }
  .youth-iv .yi-modal-bg { position: fixed; inset: 0; background: rgba(0,0,0,0.55); display: flex; align-items: flex-start; justify-content: center; padding: 40px 12px; z-index: 200; overflow-y: auto; }
  .youth-iv .yi-modal { width: 100%; max-width: 560px; }
  .youth-iv .yi-modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
  .youth-iv .yi-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 10px; }
  .youth-iv .yi-field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 6px; }
  .youth-iv .yi-parent { display: flex; flex-direction: column; gap: 6px; }
  .youth-iv .yi-check { display: flex; gap: 8px; align-items: center; font-size: 12px; padding: 4px 0; }
  /* ── Phone ── */
  @media (max-width: 700px) {
    .youth-iv .yi-top { margin-bottom: 10px; }
    .youth-iv .yi-top > div:last-child { width: 100%; display: grid !important; grid-template-columns: repeat(3, 1fr); }
    .youth-iv .yi-top .btn { padding: 8px 4px; font-size: 10px; }
    .youth-iv .yi-toolbar { padding: 10px; gap: 8px; }
    .youth-iv .yi-filters { flex-wrap: nowrap; overflow-x: auto; margin: 0 -10px; padding: 0 10px 2px; scrollbar-width: none; }
    .youth-iv .yi-filters::-webkit-scrollbar { display: none; }
    .youth-iv .yi-filter { padding: 7px 12px; font-size: 11px; }
    .youth-iv .yi-picks .input { flex: 1 1 0; max-width: none; font-size: 16px; }
    .youth-iv .yi-tools { display: grid; grid-template-columns: 1fr auto; }
    .youth-iv .yi-search { max-width: none; width: 100%; font-size: 16px; }
    .youth-iv .yi-tools .btn-gold { grid-column: 1 / -1; padding: 10px; }
    .youth-iv .yi-scroll { max-height: calc(100dvh - 150px); }
    .youth-iv .yi-table { font-size: 12px; }
    .youth-iv .yi-table th { padding: 8px 6px; font-size: 9px; }
    .youth-iv .yi-table td { padding: 8px 6px; }
    .youth-iv .yi-namecell { white-space: normal !important; min-width: 96px; max-width: 120px; }
    .youth-iv .yi-name { text-align: left; }
    .youth-iv .yi-next { min-width: 170px; }
    .youth-iv .yi-acts .btn { padding: 7px 10px; font-size: 11px; }
    .youth-iv .yi-line { align-items: stretch; }
    .youth-iv .yi-line > div:first-child { flex-basis: 100%; }
    .youth-iv .yi-line .btn { padding: 9px 12px; flex: 1; text-align: center; }
    .youth-iv .yi-modal-bg { padding: 0; align-items: stretch; }
    .youth-iv .yi-modal { max-width: none !important; min-height: 100dvh; border-radius: 0; border: 0; }
    .youth-iv .yi-modal .panel-header { position: sticky; top: 0; z-index: 2; background: var(--surface); }
    .youth-iv .yi-modal-actions { position: sticky; bottom: 0; background: var(--surface); padding: 10px 0 calc(10px + env(safe-area-inset-bottom)); margin-top: 10px; border-top: 1px solid var(--border); }
    .youth-iv .yi-modal-actions .btn { flex: 1; padding: 12px; }
    .youth-iv .yi-grid { grid-template-columns: 1fr; }
    .youth-iv .yi-modal .input { font-size: 16px; }
    .youth-iv .yi-modal .btn-outline, .youth-iv .yi-modal .btn-gold { padding: 10px 12px; }
  }
`;
