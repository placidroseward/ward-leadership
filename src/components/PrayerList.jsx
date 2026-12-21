import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import SpeakerSuggestions from "./SpeakerSuggestions.jsx";

// ─── Helpers ──────────────────────────────────────────────────────────────────
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
function fmtDate(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${d} ${MON[m - 1]} ${y}`;
}
function fmtShort(iso) {
  if (!iso) return "";
  const [, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${d} ${MON[m - 1]}`;
}
function ago(iso) {
  if (!iso) return "never";
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h} hr ago`;
  return `${Math.floor(h / 24)} days ago`;
}
function localISO(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function upcomingSundays(n = 6) {
  const d = new Date(); d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + ((7 - d.getDay()) % 7));
  return Array.from({ length: n }, (_, i) => { const x = new Date(d); x.setDate(d.getDate() + i * 7); return localISO(x); });
}
const smsHref = (phone) => `sms:${String(phone || "").replace(/[^\d+]/g, "")}`;
const telHref = (phone) => `tel:${String(phone || "").replace(/[^\d+]/g, "")}`;

const COLS = [
  { key: "name", label: "Name" },
  { key: "gender", label: "Gender" },
  { key: "age", label: "Age" },
  { key: "birthDate", label: "Birthdate" },
  { key: "phone", label: "Phone Number" },
  { key: "email", label: "Email" },
  { key: "unable", label: "Unable/Unwilling" },
  { key: "lastPrayed", label: "Last Prayed" },
  { key: "daysSince", label: "Days Since Last Prayed" },
  { key: "lastSpoke", label: "Last Speaking Assignment" },
  { key: "daysSinceSpoke", label: "Days Since Last Spoke" },
  { key: "activity", label: "Active" },
];

const FILTERS = [
  { id: "eligible", label: "Can be asked to pray" },
  { id: "never", label: "Never prayed" },
  { id: "neverSpoke", label: "Never spoken" },
  { id: "dns", label: "Do not select" },
  { id: "unable", label: "Unable/Unwilling" },
  { id: "deferred", label: "Deferred" },
  { id: "inactive", label: "Not active" },
  { id: "noActivity", label: "Activity not set" },
  { id: "all", label: "Everyone in directory" },
  { id: "gone", label: "Not in directory" },
];

// ─── Component ────────────────────────────────────────────────────────────────
export default function PrayerList({ api, user, onReminderChange }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [sundays] = useState(() => upcomingSundays());
  const [sunday, setSunday] = useState(() => upcomingSundays()[0]);
  const [kind, setKind] = useState("pray");
  const [sugg, setSugg] = useState(null);
  const [suggLoading, setSuggLoading] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [busy, setBusy] = useState(null);
  const [toast, setToast] = useState(null);
  const [filter, setFilter] = useState("eligible");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState({ key: "daysSince", dir: "desc" });
  const [expanded, setExpanded] = useState(null);
  const [upload, setUpload] = useState(null);           // { stage, preview, error }
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [unmatchedOpen, setUnmatchedOpen] = useState(false);
  const [deferring, setDeferring] = useState(null);     // { id, name, deferredUntil, deferNote }
  const fileRef = useRef(null);

  const showToast = (msg) => { setToast(msg); setTimeout(() => setToast(null), 3500); };

  const call = useCallback(async (path, opts = {}) => {
    const res = await fetch(`${api}/api/prayer-list${path}`, {
      ...opts,
      headers: { "x-user-id": user.id, ...(opts.body && typeof opts.body === "string" ? { "Content-Type": "application/json" } : {}), ...(opts.headers || {}) },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(body.error || `Request failed (${res.status})`); e.status = res.status; e.body = body; throw e; }
    return body;
  }, [api, user.id]);

  const load = useCallback(async () => {
    try { setData(await call("")); setError(null); } catch (e) { setError(e.message); }
  }, [call]);

  const loadSuggestions = useCallback(async () => {
    setSuggLoading(true);
    try { setSugg(await call(`/suggestions?sunday=${sunday}`)); } catch (e) { setSugg({ error: e.message }); }
    setSuggLoading(false);
  }, [call, sunday]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (data?.members?.length) loadSuggestions(); }, [loadSuggestions, data?.members?.length]);

  const refreshAll = async () => { await load(); await loadSuggestions(); };

  // ─── Actions ────────────────────────────────────────────────────────────────
  const sync = async () => {
    setBusy("sync");
    try { setData(await call("/sync", { method: "POST" })); await loadSuggestions(); showToast("Synced with the sheet"); }
    catch (e) { showToast(e.message); }
    setBusy(null);
  };

  const setUnable = async (id, unable, note) => {
    let unableNote = note;
    if (unable && note === undefined) {
      const n = window.prompt("Optional note (why they can't or won't pray):", "");
      if (n === null) return;
      unableNote = n;
    }
    setBusy(`unable-${id}`);
    try {
      await call(`/members/${id}`, { method: "PATCH", body: JSON.stringify({ unable, ...(unableNote !== undefined ? { unableNote } : {}) }) });
      await refreshAll();
      showToast(unable ? "Marked unable/unwilling. They won't be suggested again." : "Unable/unwilling cleared");
    } catch (e) { showToast(e.message); }
    setBusy(null);
  };

  const decline = async (id) => {
    setBusy(`decline-${id}`);
    try { await call(`/members/${id}/decline`, { method: "POST", body: JSON.stringify({ sunday }) }); await loadSuggestions(); }
    catch (e) { showToast(e.message); }
    setBusy(null);
  };
  const undecline = async (id) => {
    try { await call(`/members/${id}/decline?sunday=${sunday}`, { method: "DELETE" }); await loadSuggestions(); }
    catch (e) { showToast(e.message); }
  };

  const accept = async (id, slot, force = false) => {
    setBusy(`accept-${id}-${slot}`);
    try {
      const r = await call("/accept", { method: "POST", body: JSON.stringify({ sunday, slot, memberId: id, force }) });
      showToast(`Added ${r.wrote} to the sheet (${slot === "opening" ? "Opening Prayer" : "Benediction"}, ${fmtShort(sunday)})`);
      await refreshAll();
    } catch (e) {
      if (e.status === 409 && window.confirm(`${e.message}\n\nReplace it?`)) { setBusy(null); return accept(id, slot, true); }
      showToast(e.message);
    }
    setBusy(null);
  };

  // Anyone not on the list: a visitor, a child under the minimum age…
  const acceptName = async (name, slot) => {
    setBusy(`accept-name-${slot}`);
    try {
      const r = await call("/accept", { method: "POST", body: JSON.stringify({ sunday, slot, name, force: true }) });
      showToast(`Added ${r.wrote} to the sheet (${slot === "opening" ? "Opening Prayer" : "Benediction"}, ${fmtShort(sunday)})`);
      await refreshAll();
    } catch (e) { showToast(e.message); }
    setBusy(null);
  };

  const saveDeferral = async (id, deferredUntil, deferNote) => {
    setBusy(`defer-${id}`);
    try {
      await call(`/members/${id}`, { method: "PATCH", body: JSON.stringify({ deferredUntil, deferNote }) });
      await refreshAll();
      setDeferring(null);
      showToast(deferredUntil ? `Deferred until ${fmtDate(deferredUntil)}. They'll be suggested again after that.` : "Deferral ended. They can be suggested again.");
    } catch (e) { showToast(e.message); }
    setBusy(null);
  };

  const patchMember = async (id, patch, msg) => {
    try { await call(`/members/${id}`, { method: "PATCH", body: JSON.stringify(patch) }); await refreshAll(); if (msg) showToast(msg); }
    catch (e) { showToast(e.message); }
  };

  const linkName = async (name, memberId) => {
    if (!memberId) return;
    setBusy(`link-${name}`);
    try { const d = await call("/unmatched/link", { method: "POST", body: JSON.stringify({ name, memberId }) }); if (d.members) setData(d); await loadSuggestions(); showToast(`"${name}" linked`); }
    catch (e) { showToast(e.message); }
    setBusy(null);
  };
  const ignoreName = async (name) => {
    try { await call("/unmatched/ignore", { method: "POST", body: JSON.stringify({ name }) }); await load(); }
    catch (e) { showToast(e.message); }
  };

  const importLegacy = async () => {
    setBusy("legacy");
    try {
      const r = await call("/import-legacy", { method: "POST", body: JSON.stringify({ tab: "Prayer List" }) });
      await refreshAll();
      showToast(`Imported ${r.flagged} Unable marks${r.notFound.length ? ` (${r.notFound.length} names not in the directory)` : ""}`);
    } catch (e) { showToast(e.message); }
    setBusy(null);
  };

  // ─── Directory upload ───────────────────────────────────────────────────────
  const onFile = async (file) => {
    if (!file) return;
    setUpload({ stage: "reading", fileName: file.name });
    try {
      const res = await fetch(`${api}/api/prayer-list/directory/preview`, {
        method: "POST", headers: { "x-user-id": user.id, "Content-Type": "application/pdf" }, body: file,
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Upload failed");
      setUpload({ stage: "preview", fileName: file.name, preview: body, refreshContacts: true });
    } catch (e) { setUpload({ stage: "error", error: e.message }); }
    if (fileRef.current) fileRef.current.value = "";
  };
  const commitUpload = async () => {
    const p = upload.preview;
    setUpload(u => ({ ...u, stage: "saving" }));
    try {
      const r = await call("/directory/commit", { method: "POST", body: JSON.stringify({ records: p.records, refreshContacts: upload.refreshContacts, reportDate: p.reportDate }) });
      setUpload(null);
      await refreshAll();
      onReminderChange?.();
      showToast(`Directory saved: ${r.added} new, ${r.updated} kept${r.markedNotInDirectory ? `, ${r.markedNotInDirectory} no longer in the ward` : ""}`);
    } catch (e) { setUpload(u => ({ ...u, stage: "preview", error: e.message })); }
  };

  // ─── Table rows ─────────────────────────────────────────────────────────────
  const rows = useMemo(() => {
    if (!data?.members) return [];
    const q = search.trim().toLowerCase();
    let r = data.members.filter(m => {
      if (filter === "gone") { if (m.inDirectory) return false; }
      else if (!m.inDirectory) return false;
      if (filter === "eligible" && m.doNotSelect.length) return false;
      if (filter === "never" && (m.lastPrayed || m.doNotSelect.length)) return false;
      if (filter === "neverSpoke" && (m.lastSpoke || m.activity.value === "inactive")) return false;
      if (filter === "inactive" && m.activity.value !== "inactive") return false;
      if (filter === "noActivity" && m.activity.value) return false;
      if (filter === "dns" && !m.doNotSelect.length) return false;
      if (filter === "unable" && !m.unable) return false;
      if (filter === "deferred" && !m.deferredUntil) return false;
      if (q && !(`${m.name} ${m.fullName} ${m.phone} ${m.email}`.toLowerCase().includes(q))) return false;
      return true;
    });
    const { key, dir } = sort;
    const val = (m) => {
      if (key === "daysSince") return m.lastPrayed ? m.daysSince : Infinity;   // never prayed = longest
      if (key === "lastPrayed") return m.lastPrayed || "";
      if (key === "daysSinceSpoke") return m.lastSpoke ? m.daysSinceSpoke : Infinity;
      if (key === "activity") return m.activity.value || "";
      if (key === "unable") return (m.unable ? 2 : 0) + (m.doNotSelect.length ? 1 : 0);
      if (key === "age") return m.age ?? -1;
      return (m[key] ?? "").toString().toLowerCase();
    };
    r = r.slice().sort((a, b) => {
      const va = val(a), vb = val(b);
      if (va === vb) return a.name.localeCompare(b.name);   // ties stay A→Z
      const c = va < vb ? -1 : 1;
      return dir === "asc" ? c : -c;
    });
    return r;
  }, [data, filter, search, sort]);

  const counts = useMemo(() => {
    const m = data?.members || [];
    const inDir = m.filter(x => x.inDirectory);
    return {
      eligible: inDir.filter(x => !x.doNotSelect.length).length,
      never: inDir.filter(x => !x.lastPrayed && !x.doNotSelect.length).length,
      neverSpoke: inDir.filter(x => !x.lastSpoke && x.activity.value !== "inactive").length,
      inactive: inDir.filter(x => x.activity.value === "inactive").length,
      noActivity: inDir.filter(x => !x.activity.value).length,
      dns: inDir.filter(x => x.doNotSelect.length).length,
      unable: inDir.filter(x => x.unable).length,
      deferred: inDir.filter(x => x.deferredUntil).length,
      all: inDir.length,
      gone: m.length - inDir.length,
    };
  }, [data]);

  const memberOptions = useMemo(() => (data?.members || []).slice().sort((a, b) => a.name.localeCompare(b.name)), [data]);

  // ─── Render ─────────────────────────────────────────────────────────────────
  if (error) return <div className="scroll" style={{ flex: 1, padding: 24 }}><div className="panel"><div className="panel-body" style={{ color: "var(--danger)" }}>{error}</div></div></div>;
  if (!data) return <div style={{ padding: 24, color: "var(--text-muted)" }}><span className="spinner" /> Loading member list…</div>;

  const { sheet, directory } = data;
  const reminderDue = data.isOwner && (!directory.lastUploadAt || (Date.now() - Date.parse(directory.lastUploadAt)) / 86400000 >= data.settings.reminderDays);
  const empty = !data.members.length;

  return (
    <div className="scroll prayer-list" style={{ flex: 1, padding: "20px 24px 80px" }}>
      <input ref={fileRef} type="file" accept="application/pdf,.pdf" style={{ display: "none" }} onChange={e => onFile(e.target.files[0])} />

      {/* Header */}
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 12, flexWrap: "wrap", marginBottom: 16 }}>
        <div>
          <div style={{ fontFamily: "var(--font-display)", fontSize: 24, letterSpacing: "0.08em", color: "var(--text)" }}>Member Assignment List</div>
          <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
            Directory {directory.reportDate ? `from ${fmtDate(directory.reportDate)}` : ""} {directory.lastUploadAt ? `· uploaded ${ago(directory.lastUploadAt)}` : "· not uploaded yet"}
            {sheet.configured && <> · sheet synced {ago(sheet.lastSyncAt)}</>}
          </div>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button className="btn btn-gold" onClick={() => fileRef.current?.click()}>⇪ Upload directory PDF</button>
          {sheet.configured && <button className="btn btn-outline" onClick={sync} disabled={busy === "sync"}>{busy === "sync" ? <span className="spinner" /> : "↻"} Sync sheet</button>}
          <a className="btn btn-outline" href={sheet.url} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}>↗ Sheet</a>
          {data.canEditSettings && <button className="btn btn-ghost" onClick={() => setSettingsOpen(true)} title="Settings">⚙</button>}
        </div>
      </div>

      {/* Banners */}
      {reminderDue && (
        <Banner tone="warning" action={<button className="btn btn-gold" onClick={() => fileRef.current?.click()}>Upload now</button>}>
          {directory.lastUploadAt
            ? <>It's been {Math.floor((Date.now() - Date.parse(directory.lastUploadAt)) / 86400000)} days since the last member directory upload. Download a fresh Member List PDF from the church website and upload it here.</>
            : <>Upload the church Member List PDF to build the Member Assignment List.</>}
        </Banner>
      )}
      {!sheet.configured && (
        <Banner tone="danger">
          Google Sheets isn't connected, so Last Prayed can't be read from the Sacrament Meeting tabs. Add the <code>GOOGLE_SERVICE_ACCOUNT_KEY</code> variable in Railway (the same one the Ward Calendar uses).
        </Banner>
      )}
      {sheet.configured && sheet.lastSyncError && (
        <Banner tone="danger" action={<button className="btn btn-outline" onClick={sync}>Try again</button>}>
          Couldn't sync with the sheet: {sheet.lastSyncError}
          {sheet.serviceAccountEmail && <div style={{ marginTop: 4 }}>Share the sheet with <b>{sheet.serviceAccountEmail}</b> as an Editor.</div>}
        </Banner>
      )}
      {sheet.lastWriteError && !sheet.lastSyncError && (
        <Banner tone="danger">Couldn't write the list back to the "{sheet.tab}" tab: {sheet.lastWriteError}</Banner>
      )}

      {empty ? (
        <div className="panel"><div className="empty-state">
          <span className="empty-state-icon">✦</span>
          <div className="empty-state-text" style={{ marginBottom: 16 }}>No members yet. Upload the Member List PDF from the church website to get started.</div>
          <button className="btn btn-gold" onClick={() => fileRef.current?.click()}>⇪ Upload directory PDF</button>
        </div></div>
      ) : (
        <>
          {counts.unable === 0 && sheet.configured && (
            <Banner tone="info" action={<button className="btn btn-outline" onClick={importLegacy} disabled={busy === "legacy"}>{busy === "legacy" ? <span className="spinner" /> : null} Import</button>}>
              Bring over the Unable marks (x) from your existing <b>Prayer List</b> tab? You only need to do this once.
            </Banner>
          )}

          {/* Suggestions */}
          <div className="panel" style={{ marginBottom: 20 }}>
            <div className="panel-header" style={{ flexWrap: "wrap", gap: 8 }}>
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <div className="panel-title">Suggested</div>
                {[["pray", "Prayers"], ["speak", "Speakers"]].map(([k, label]) => (
                  <button key={k} className={`btn ${kind === k ? "btn-gold" : "btn-outline"}`} aria-pressed={kind === k} style={{ padding: "6px 10px", fontSize: 10 }} onClick={() => setKind(k)}>{label}</button>
                ))}
              </div>
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                {(kind === "speak" ? upcomingSundays(13) : sundays).map(s => (
                  <button key={s} className={`btn ${s === sunday ? "btn-gold" : "btn-ghost"}`} style={{ padding: "4px 10px", fontSize: 10 }} onClick={() => setSunday(s)}>{fmtShort(s)}</button>
                ))}
                <button className="btn btn-ghost" style={{ padding: "4px 8px" }} onClick={() => { loadSuggestions(); setSunday(s => s); }} title="Refresh">↺</button>
              </div>
            </div>
            <div className="panel-body">
              {kind === "speak" ? <SpeakerSuggestions api={api} sunday={sunday} canEdit={!!user.permissions?.bishopricEdit} onChanged={load} />
                : suggLoading && !sugg ? <div style={{ color: "var(--text-muted)" }}><span className="spinner" /> Working it out…</div>
                : sugg?.error ? <div style={{ color: "var(--danger)" }}>{sugg.error}</div>
                : sugg && <Suggestions s={sugg} busy={busy} showMore={showMore} setShowMore={setShowMore}
                    members={memberOptions} onAcceptName={acceptName}
                    onAccept={accept} onDecline={decline} onUnable={(id) => setUnable(id, true)} onUndecline={undecline} sheetConfigured={sheet.configured}
                    onDefer={(p) => setDeferring({ id: p.id, name: p.name })} />}
            </div>
          </div>

          {/* Unmatched names */}
          {data.unmatched.length > 0 && (
            <div className="panel" style={{ marginBottom: 20 }}>
              <div className="panel-header" style={{ cursor: "pointer" }} onClick={() => setUnmatchedOpen(o => !o)}>
                <div className="panel-title">Names in the sheet I couldn't match <span className="badge" style={{ background: "var(--gold-glow)", color: "var(--gold)", marginLeft: 8 }}>{data.unmatched.length}</span></div>
                <span style={{ color: "var(--text-muted)" }}>{unmatchedOpen ? "▾" : "▸"}</span>
              </div>
              {unmatchedOpen && (
                <div className="panel-body">
                  <div style={{ fontSize: 11, color: "var(--text-muted)", marginBottom: 12 }}>
                    These names from the last year don't match anyone in the directory. Link a name to the right person once and it counts from then on, or ignore it if they've moved away or were a visiting speaker.
                  </div>
                  {data.unmatched.map(u => (
                    <UnmatchedRow key={u.key} u={u} members={memberOptions} busy={busy === `link-${u.name}`} onLink={linkName} onIgnore={ignoreName} />
                  ))}
                  {data.unmatchedOlder > 0 && <div style={{ fontSize: 10, color: "var(--text-muted)", marginTop: 8 }}>{data.unmatchedOlder} older unmatched names (more than a year ago) are hidden.</div>}
                </div>
              )}
            </div>
          )}

          {/* Table */}
          <div className="panel">
            <div className="panel-header" style={{ flexWrap: "wrap", gap: 10 }}>
              <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                {FILTERS.map(f => (
                  <button key={f.id} className={`btn ${filter === f.id ? "btn-outline" : "btn-ghost"}`} style={{ padding: "4px 10px", fontSize: 10, ...(filter === f.id ? { color: "var(--gold)", borderColor: "var(--gold-dim)" } : {}) }}
                    onClick={() => setFilter(f.id)}>{f.label} <span style={{ opacity: 0.6, marginLeft: 4 }}>{counts[f.id]}</span></button>
                ))}
              </div>
              <input className="input" placeholder="Search name, phone, email…" value={search} onChange={e => setSearch(e.target.value)} style={{ maxWidth: 260 }} />
            </div>
            <div style={{ overflowX: "auto" }}>
              <table className="pl-table">
                <thead>
                  <tr>
                    {COLS.map(c => (
                      <th key={c.key} onClick={() => setSort(s => ({ key: c.key, dir: s.key === c.key && s.dir === "asc" ? "desc" : "asc" }))}>
                        {c.label}{sort.key === c.key ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map(m => (
                    <MemberRow key={m.id} m={m} open={expanded === m.id} onToggle={() => setExpanded(e => e === m.id ? null : m.id)}
                      onUnable={(v) => setUnable(m.id, v)} busy={busy === `unable-${m.id}`} onPatch={(p, msg) => patchMember(m.id, p, msg)}
                      onDefer={() => setDeferring({ id: m.id, name: m.name, deferredUntil: m.deferredUntil, deferNote: m.deferNote })}
                      onEndDefer={() => saveDeferral(m.id, null, "")} />
                  ))}
                  {!rows.length && <tr><td colSpan={COLS.length} style={{ textAlign: "center", color: "var(--text-muted)", padding: 24 }}>No one matches.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {deferring && <DeferModal d={deferring} busy={busy === `defer-${deferring.id}`} onClose={() => setDeferring(null)} onSave={(until, note) => saveDeferral(deferring.id, until, note)} />}
      {upload && <UploadModal upload={upload} setUpload={setUpload} onCommit={commitUpload} onPick={() => fileRef.current?.click()} />}
      {settingsOpen && <SettingsModal data={data} onClose={() => setSettingsOpen(false)} onSave={async (body) => {
        try { setData(await call("/settings", { method: "PUT", body: JSON.stringify(body) })); setSettingsOpen(false); await loadSuggestions(); onReminderChange?.(); showToast("Settings saved"); }
        catch (e) { showToast(e.message); }
      }} />}
      {toast && <div className="toast">{toast}</div>}

      <style>{`
        .pl-table { width: 100%; border-collapse: collapse; font-size: 12px; }
        .pl-table th { text-align: left; font-size: 10px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--text-muted); font-weight: 500; padding: 10px 12px; border-bottom: 1px solid var(--border); cursor: pointer; white-space: nowrap; user-select: none; background: var(--surface2); position: sticky; top: 0; }
        .pl-table td { padding: 8px 12px; border-bottom: 1px solid var(--border); vertical-align: top; white-space: nowrap; }
        .pl-table tr.pl-row:hover td { background: var(--surface2); }
        .pl-table tr.pl-dns td { opacity: 0.6; }
        .pl-chip { display: inline-block; margin-left: 6px !important; font-size: 9px; letter-spacing: 0.08em; text-transform: uppercase; padding: 1px 6px; border-radius: 2px; margin: 1px 3px 1px 0; border: 1px solid var(--border2); color: var(--text-muted); }
        .pl-chip.red { border-color: rgba(160,90,90,0.5); color: var(--danger); }
        .pl-chip.gold { border-color: var(--gold-dim); color: var(--gold); }
        .pl-person { display: flex; gap: 10px; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; padding: 10px 12px; background: var(--surface2); border: 1px solid var(--border); border-radius: var(--radius); }
        .pl-actions { display: flex; gap: 4px; flex-wrap: wrap; }
        .pl-actions .btn { padding: 4px 8px; font-size: 10px; }
        .pl-link { color: var(--gold); text-decoration: none; }
        .pl-pick-wrap { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin-bottom: 16px; padding-bottom: 14px; border-bottom: 1px solid var(--border); }
        .pl-pick-results { margin-top: 6px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface2); padding: 4px 8px; }
        .pl-pick-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 0; font-size: 12px; }
        .pl-pick-row + .pl-pick-row { border-top: 1px solid var(--border); }
        .pl-modal-bg { position: fixed; inset: 0; background: rgba(0,0,0,0.55); z-index: 900; display: flex; align-items: center; justify-content: center; padding: 16px; }
        .pl-modal { width: 100%; max-width: 640px; max-height: 88vh; display: flex; flex-direction: column; }
        @media (max-width: 768px) { .prayer-list { padding: 12px 12px 90px !important; } }
      `}</style>
    </div>
  );
}

// ─── Pieces ───────────────────────────────────────────────────────────────────
function Banner({ tone, children, action }) {
  const color = tone === "danger" ? "var(--danger)" : tone === "warning" ? "var(--gold)" : "var(--eq)";
  return (
    <div style={{ display: "flex", gap: 12, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", padding: "10px 14px", marginBottom: 14, border: `1px solid ${color}`, borderLeft: `3px solid ${color}`, borderRadius: "var(--radius)", background: "var(--surface)", fontSize: 12 }}>
      <div style={{ flex: 1, minWidth: 220 }}>{children}</div>
      {action}
    </div>
  );
}

function Person({ p, slot, busy, onAccept, onDecline, onUnable, onDefer, sheetConfigured, label }) {
  if (!p) return null;
  return (
    <div className="pl-person">
      <div style={{ minWidth: 200, flex: 1 }}>
        {label && <div className="label" style={{ marginBottom: 2 }}>{label}</div>}
        <div style={{ fontSize: 13, color: "var(--text)", fontWeight: 500 }}>
          {p.name} <span style={{ color: "var(--text-muted)", fontWeight: 400, fontSize: 11 }}>{p.gender}{p.age != null ? ` · ${p.age}` : ""}</span>
        </div>
        <div style={{ fontSize: 11, color: "var(--text-dim)" }}>{p.reason}</div>
        <div style={{ fontSize: 11, marginTop: 2 }}>
          {p.phone ? <><a className="pl-link" href={smsHref(p.phone)}>✉ Text {p.phone}</a> · <a className="pl-link" href={telHref(p.phone)}>Call</a></> : <span style={{ color: "var(--text-muted)" }}>No phone listed{p.email ? <> · <a className="pl-link" href={`mailto:${p.email}`}>{p.email}</a></> : ""}</span>}
        </div>
      </div>
      {onAccept && (
        <div className="pl-actions">
          {sheetConfigured && <button className="btn btn-gold" disabled={!!busy} onClick={() => onAccept(p.id, slot)} title="They said yes: add their name to the sheet">✓ Said yes</button>}
          <button className="btn btn-outline" disabled={!!busy} onClick={() => onDecline(p.id)} title="Skip them for this Sunday only">Decline</button>
          {onDefer && <button className="btn btn-outline" disabled={!!busy} onClick={() => onDefer(p)} title="Skip them for a while (e.g. serving a mission). They come back on their own.">Defer</button>}
          <button className="btn btn-danger" disabled={!!busy} onClick={() => onUnable(p.id)} title="They can't or don't want to pray. Stop suggesting them.">Unable/Unwilling</button>
        </div>
      )}
    </div>
  );
}

function Suggestions({ s, busy, showMore, setShowMore, onAccept, onDecline, onUnable, onUndecline, sheetConfigured, members, onAcceptName, onDefer }) {
  const act = { busy, onAccept, onDecline, onUnable, onDefer, sheetConfigured };
  const bothFilled = s.filled.opening && s.filled.closing;
  const speakerNames = new Set(s.speakers.map(sp => (sp.name || "").toLowerCase()).filter(Boolean));
  return (
    <div>
      {sheetConfigured && (
        <div className="pl-pick-wrap">
          <PickSomeone slot="opening" label="Opening prayer" current={s.filled.opening?.name} members={members} sunday={s.sunday} speakerNames={speakerNames} busy={busy} onAccept={onAccept} onAcceptName={onAcceptName} />
          <PickSomeone slot="closing" label="Benediction" current={s.filled.closing?.name} members={members} sunday={s.sunday} speakerNames={speakerNames} busy={busy} onAccept={onAccept} onAcceptName={onAcceptName} />
        </div>
      )}
      <div style={{ display: "flex", gap: 18, flexWrap: "wrap", fontSize: 11, color: "var(--text-dim)", marginBottom: 14 }}>
        <div><span className="label" style={{ display: "inline", marginRight: 6 }}>Opening</span>{s.filled.opening ? s.filled.opening.name : <i style={{ color: "var(--text-muted)" }}>open</i>}</div>
        <div><span className="label" style={{ display: "inline", marginRight: 6 }}>Benediction</span>{s.filled.closing ? s.filled.closing.name : <i style={{ color: "var(--text-muted)" }}>open</i>}</div>
        <div><span className="label" style={{ display: "inline", marginRight: 6 }}>Speakers</span>
          {s.speakers.length ? s.speakers.map(sp => `#${sp.slot} ${sp.name || sp.raw}`).join(" · ") : <i style={{ color: "var(--text-muted)" }}>{s.meetingFound ? "none listed" : "no row in the sheet yet"}</i>}
        </div>
      </div>

      {bothFilled ? (
        <div style={{ color: "var(--success)", fontSize: 12 }}>✓ Both prayers are filled for this Sunday.</div>
      ) : (
        <>
          {s.pairs.length === 0 && <div style={{ color: "var(--text-muted)" }}>No one left to suggest. Check the filters below or clear some declines.</div>}
          <div style={{ display: "grid", gap: 12 }}>
            {s.pairs.map((pair, i) => (
              <div key={i} style={{ border: "1px solid var(--border)", borderLeft: `3px solid ${pair.tag === "speaker-parents" ? "var(--yw)" : pair.tag === "family" ? "var(--gold-dim)" : "var(--eq)"}`, borderRadius: "var(--radius)", padding: 10 }}>
                <div style={{ fontSize: 10, letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--text-muted)", marginBottom: 8 }}>
                  {i === 0 ? "Best match · " : `Option ${i + 1} · `}{pair.reason}
                </div>
                <div style={{ display: "grid", gap: 8 }}>
                  <Person p={pair.opening} slot="opening" label="Opening prayer" {...act} />
                  <Person p={pair.closing} slot="closing" label="Benediction" {...act} />
                </div>
              </div>
            ))}
          </div>

          <button className="btn btn-ghost" style={{ marginTop: 12 }} onClick={() => setShowMore(v => !v)}>{showMore ? "▾ Hide" : "▸ Show"} more people to ask</button>
          {showMore && (
            <div className="two-col" style={{ marginTop: 8 }}>
              {!s.filled.opening && (
                <div>
                  <div className="label">Opening prayer: next in line</div>
                  <div style={{ display: "grid", gap: 6 }}>{s.openingCandidates.map(p => <Person key={p.id} p={p} slot="opening" {...act} />)}</div>
                </div>
              )}
              {!s.filled.closing && (
                <div>
                  <div className="label">Benediction: next in line (includes youth)</div>
                  <div style={{ display: "grid", gap: 6 }}>{s.closingCandidates.map(p => <Person key={p.id} p={p} slot="closing" {...act} />)}</div>
                </div>
              )}
            </div>
          )}
        </>
      )}

      <div style={{ fontSize: 10, color: "var(--text-muted)", marginTop: 14 }}>
        {s.eligibleCount} people can be asked this week. Not suggested: {Object.entries(s.exclusionCounts).map(([k, v]) => `${k} (${v})`).join(", ") || "none"}.
      </div>
      {s.declined?.length > 0 && (
        <div style={{ fontSize: 11, marginTop: 6, color: "var(--text-dim)" }}>
          Declined for {fmtShort(s.sunday)}: {s.declined.map((d, i) => (
            <span key={d.id}>{i ? ", " : ""}{d.name} <a href="#" className="pl-link" onClick={e => { e.preventDefault(); onUndecline(d.id); }}>undo</a></span>
          ))}
        </div>
      )}
    </div>
  );
}

// "Pick someone yourself": search everyone on the list (warnings shown but
// nobody blocked), or use a typed name for someone who isn't on it.
function PickSomeone({ slot, label, current, members, sunday, speakerNames, busy, onAccept, onAcceptName }) {
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const results = useMemo(() => {
    if (query.length < 2) return [];
    const words = query.split(/\s+/);
    return members.filter(m => {
      const hay = `${m.name} ${m.fullName} ${(m.aliases || []).join(" ")}`.toLowerCase();
      return words.every(w => hay.includes(w));
    }).slice(0, 8);
  }, [members, query]);
  const isBusy = typeof busy === "string" && busy.startsWith("accept");

  const warnings = (m) => {
    const w = [...(m.doNotSelect || [])];
    if (speakerNames.has((m.fullName || "").toLowerCase())) w.push("Speaking this week");
    if (m.scheduled) w.push(m.scheduled.date === sunday ? "Already praying this week" : `Scheduled ${fmtShort(m.scheduled.date)}`);
    if (m.daysSince !== null && m.daysSince !== undefined && m.daysSince < 90) w.push(`Prayed ${m.daysSince} days ago`);
    return w;
  };
  const pick = async (fn) => { await fn(); setQ(""); };

  return (
    <div className="pl-pick">
      <div className="label" style={{ marginBottom: 4 }}>{label}: pick someone yourself</div>
      <input className="input" placeholder="Search a name, or type anyone (visitor, child)…" value={q} onChange={e => setQ(e.target.value)} />
      {query && (
        <div className="pl-pick-results">
          {results.map(m => {
            const w = warnings(m);
            return (
              <div key={m.id} className="pl-pick-row">
                <div style={{ minWidth: 0 }}>
                  <div style={{ color: "var(--text)" }}>{m.name} <span style={{ color: "var(--text-muted)", fontSize: 10 }}>{m.gender}{m.age != null ? ` · ${m.age}` : ""}</span></div>
                  <div style={{ fontSize: 10, color: "var(--text-dim)" }}>
                    {m.lastPrayed ? `Last prayed ${fmtDate(m.lastPrayed)}` : "Has never prayed"}
                    {w.map(x => <span key={x} className="pl-chip red">{x}</span>)}
                  </div>
                </div>
                <button className="btn btn-gold" style={{ padding: "3px 8px", fontSize: 9, flexShrink: 0 }} disabled={isBusy}
                  title={current ? `Replaces ${current}` : "They said yes: add their name to the sheet"}
                  onClick={() => pick(() => onAccept(m.id, slot, !!current))}>✓ Said yes</button>
              </div>
            );
          })}
          {query.length >= 2 && !results.length && <div style={{ fontSize: 11, color: "var(--text-muted)", padding: "4px 2px" }}>No one on the list matches.</div>}
          <div className="pl-pick-row" style={{ borderTop: results.length ? "1px dashed var(--border)" : "none" }}>
            <div style={{ fontSize: 11, color: "var(--text-dim)", minWidth: 0 }}>Use "<b style={{ color: "var(--text)" }}>{q.trim()}</b>" as typed <span style={{ color: "var(--text-muted)" }}>(not on the list)</span></div>
            <button className="btn btn-outline" style={{ padding: "3px 8px", fontSize: 9, flexShrink: 0 }} disabled={isBusy}
              title={current ? `Replaces ${current}` : "Write this name in the sheet"}
              onClick={() => pick(() => onAcceptName(q.trim(), slot))}>✓ Said yes</button>
          </div>
        </div>
      )}
    </div>
  );
}

function MemberRow({ m, open, onToggle, onUnable, busy, onPatch, onDefer, onEndDefer }) {
  const [family, setFamily] = useState(m.familyLabel);
  const [aliases, setAliases] = useState(m.aliases.join(", "));
  const [note, setNote] = useState(m.unableNote);
  useEffect(() => { setFamily(m.familyLabel); setAliases(m.aliases.join(", ")); setNote(m.unableNote); }, [m.familyLabel, m.aliases.join("|"), m.unableNote]);
  const other = m.doNotSelect.filter(r => r !== "Unable/Unwilling" && !r.startsWith("Deferred"));

  return (
    <>
      <tr className={`pl-row${m.doNotSelect.length ? " pl-dns" : ""}`}>
        <td>
          <a href="#" className="pl-link" style={{ color: "var(--text)" }} onClick={e => { e.preventDefault(); onToggle(); }}>{open ? "▾" : "▸"} {m.name}</a>
          {m.annotations.map(a => <span key={a} className="pl-chip">{a}</span>)}
          {m.familySize > 1 && <span className="pl-chip" title="Family group (inferred from last name / shared phone or email)">fam {m.familySize}</span>}
        </td>
        <td>{m.gender}</td>
        <td>{m.age ?? ""}</td>
        <td>{fmtDate(m.birthDate)}</td>
        <td>{m.phone ? <a className="pl-link" href={smsHref(m.phone)}>{m.phone}</a> : ""}</td>
        <td>{m.email ? <a className="pl-link" href={`mailto:${m.email}`}>{m.email}</a> : ""}</td>
        <td style={{ whiteSpace: "normal", minWidth: 160 }}>
          <label style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
            <input type="checkbox" checked={m.unable} disabled={busy} onChange={e => onUnable(e.target.checked)} />
            {m.unable && <span className="pl-chip red">Unable</span>}
          </label>
          {m.deferredUntil && <span className="pl-chip gold" title={m.deferNote || "Deferred"}>Deferred until {fmtDate(m.deferredUntil)}{m.deferNote ? ` · ${m.deferNote}` : ""}</span>}
          {other.map(r => <span key={r} className="pl-chip red">{r}</span>)}
          {m.scheduled && <span className="pl-chip gold">Scheduled {fmtShort(m.scheduled.date)}</span>}
        </td>
        <td>{m.lastPrayed ? fmtDate(m.lastPrayed) : <span style={{ color: "var(--text-muted)" }}>Never</span>}</td>
        <td>{m.daysSince ?? ""}</td>
        <td>{m.lastSpoke ? fmtDate(m.lastSpoke) : <span style={{ color: "var(--text-muted)" }}>Never</span>}{m.speakScheduled && <span className="pl-chip gold">Speaking {fmtShort(m.speakScheduled)}</span>}</td>
        <td>{m.daysSinceSpoke ?? ""}</td>
        <td title={m.activity.source ? `From: ${m.activity.source}` : "Not set"}>
          <select className="input" aria-label={`Is ${m.name} active?`} style={{ padding: "4px 24px 4px 8px", width: "auto" }} value={m.activity.value || ""} onChange={e => onPatch({ activity: e.target.value || null }, "Saved")}>
            <option value="">Not set</option><option value="active">Yes</option><option value="inactive">No</option>
          </select>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={COLS.length} style={{ background: "var(--surface2)", whiteSpace: "normal" }}>
            <div className="three-col" style={{ padding: "6px 0" }}>
              <div>
                <label className="label">Unable/Unwilling note</label>
                <input className="input" value={note} placeholder="e.g. prefers not to pray" onChange={e => setNote(e.target.value)}
                  onBlur={() => note !== m.unableNote && onPatch({ unableNote: note }, "Note saved")} />
              </div>
              <div>
                <label className="label">Family label (to fix grouping)</label>
                <input className="input" value={family} placeholder={`blank = group with other ${m.lastName}s`} onChange={e => setFamily(e.target.value)}
                  onBlur={() => family !== m.familyLabel && onPatch({ familyLabel: family }, "Family updated")} />
                <div style={{ fontSize: 10, color: "var(--text-muted)", marginTop: 4 }}>Give the same label to everyone in one household (e.g. "Smith-Elm St").</div>
              </div>
              <div>
                <label className="label">Also goes by (as typed in the sheet)</label>
                <input className="input" value={aliases} placeholder="e.g. Dave Wells, Bro Wells" onChange={e => setAliases(e.target.value)}
                  onBlur={() => aliases !== m.aliases.join(", ") && onPatch({ aliases: aliases.split(",").map(s => s.trim()).filter(Boolean) }, "Saved, re-matching the sheet")} />
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 11, marginTop: 6 }}>
              <span className="label" style={{ display: "inline", margin: 0 }}>Deferral</span>
              {m.deferredUntil
                ? <><span style={{ color: "var(--text)" }}>Deferred until {fmtDate(m.deferredUntil)}{m.deferNote ? ` (${m.deferNote})` : ""}</span>
                    <button className="btn btn-ghost" style={{ padding: "2px 8px", fontSize: 10 }} onClick={onDefer}>Change</button>
                    <button className="btn btn-outline" style={{ padding: "2px 8px", fontSize: 10 }} onClick={onEndDefer}>End now</button></>
                : <><span style={{ color: "var(--text-muted)" }}>Not deferred</span>
                    <button className="btn btn-outline" style={{ padding: "2px 8px", fontSize: 10 }} onClick={onDefer}>Defer…</button></>}
            </div>
            <div style={{ fontSize: 11, color: "var(--text-dim)", marginTop: 6 }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 16, marginBottom: 6 }}>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 6, minHeight: 36 }}><input type="checkbox" checked={m.unableSpeak} onChange={e => onPatch({ unableSpeak: e.target.checked }, "Saved")} />Won't speak (can still be asked to pray)</label>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 6, minHeight: 36 }}><input type="checkbox" checked={m.stakeCalling} disabled={m.stakeFromReport} onChange={e => onPatch({ stakeCalling: e.target.checked }, "Saved")} />Stake Presidency or High Council{m.stakeFromReport ? " (from Member Callings)" : ""}</label>
              </div>
              <div style={{ marginBottom: 6 }}><span className="label" style={{ display: "inline", marginRight: 6 }}>Talks</span>{m.talks.length ? m.talks.map(fmtDate).join(" · ") : "No talks on record since 2020"}</div>
              <span className="label" style={{ display: "inline", marginRight: 6 }}>Prayers</span>
              {m.history.length ? m.history.map(h => `${fmtDate(h.date)} (${h.role === "opening" ? "opening" : "closing"})`).join(" · ") : "No prayers on record since 2020"}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

// Defer someone for a while: they stay on the list and come back into the
// suggestions on their own once the date passes.
const DEFER_PRESETS = [
  { label: "1 month", months: 1 }, { label: "3 months", months: 3 }, { label: "6 months", months: 6 },
  { label: "1 year", months: 12 }, { label: "18 months", months: 18 }, { label: "2 years", months: 24 },
];
function addMonthsISO(months) {
  const d = new Date(); d.setHours(12, 0, 0, 0);
  d.setMonth(d.getMonth() + months);
  return localISO(d);
}
function DeferModal({ d, busy, onClose, onSave }) {
  const [until, setUntil] = useState(d.deferredUntil || addMonthsISO(3));
  const [note, setNote] = useState(d.deferNote || "");
  const today = localISO();
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(until) && until > today;
  return (
    <div className="pl-modal-bg" onClick={e => e.target === e.currentTarget && !busy && onClose()}>
      <div className="panel pl-modal" style={{ maxWidth: 460 }}>
        <div className="panel-header">
          <div className="panel-title">Defer {d.name}</div>
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>✕</button>
        </div>
        <div className="panel-body" style={{ fontSize: 12, display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ color: "var(--text-muted)" }}>They won't be suggested until this date, then they come back on their own. Nothing else about them changes.</div>
          <div>
            <label className="label">For how long</label>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {DEFER_PRESETS.map(p => {
                const iso = addMonthsISO(p.months);
                return <button key={p.label} className={`btn ${until === iso ? "btn-gold" : "btn-outline"}`} style={{ padding: "4px 10px", fontSize: 10 }} onClick={() => setUntil(iso)}>{p.label}</button>;
              })}
            </div>
          </div>
          <div>
            <label className="label">Or until a date</label>
            <input className="input" type="date" min={today} value={until} onChange={e => setUntil(e.target.value)} style={{ maxWidth: 200 }} />
            {valid && <div style={{ fontSize: 11, color: "var(--text-dim)", marginTop: 4 }}>Back in the suggestions after {fmtDate(until)}.</div>}
          </div>
          <div>
            <label className="label">Reason (optional)</label>
            <input className="input" value={note} maxLength={200} placeholder="e.g. Serving a mission" onChange={e => setNote(e.target.value)} />
          </div>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
            <button className="btn btn-gold" onClick={() => onSave(until, note.trim())} disabled={busy || !valid}>{busy ? <span className="spinner" /> : null} Defer</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function UnmatchedRow({ u, members, busy, onLink, onIgnore }) {
  const [sel, setSel] = useState(u.candidates?.[0] || "");
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", padding: "6px 0", borderBottom: "1px solid var(--border)" }}>
      <div style={{ minWidth: 180, flex: 1 }}>
        <div style={{ color: "var(--text)" }}>"{u.name}"</div>
        <div style={{ fontSize: 10, color: "var(--text-muted)" }}>{u.roles.join(" & ")} prayer · {u.dates.slice(-3).map(fmtShort).join(", ")}{u.dates.length > 3 ? ` (+${u.dates.length - 3})` : ""}</div>
      </div>
      <select className="input" style={{ maxWidth: 260 }} value={sel} onChange={e => setSel(e.target.value)}>
        <option value="">Choose who this is…</option>
        {members.map(m => <option key={m.id} value={m.id}>{m.name}{m.inDirectory ? "" : " (not in directory)"}</option>)}
      </select>
      <button className="btn btn-outline" disabled={!sel || busy} onClick={() => onLink(u.name, sel)}>{busy ? <span className="spinner" /> : "Link"}</button>
      <button className="btn btn-ghost" onClick={() => onIgnore(u.name)} title="Moved away / not in the ward">Ignore</button>
    </div>
  );
}

function UploadModal({ upload, setUpload, onCommit, onPick }) {
  const p = upload.preview;
  return (
    <div className="pl-modal-bg" onClick={e => e.target === e.currentTarget && upload.stage !== "saving" && setUpload(null)}>
      <div className="panel pl-modal">
        <div className="panel-header">
          <div className="panel-title">Member directory upload</div>
          <button className="btn btn-ghost" onClick={() => setUpload(null)} disabled={upload.stage === "saving"}>✕</button>
        </div>
        <div className="panel-body scroll" style={{ overflowY: "auto" }}>
          {upload.stage === "reading" && <div><span className="spinner" /> Reading {upload.fileName}…</div>}
          {upload.stage === "error" && (
            <div>
              <div style={{ color: "var(--danger)", marginBottom: 12 }}>{upload.error}</div>
              <button className="btn btn-outline" onClick={onPick}>Choose another file</button>
            </div>
          )}
          {(upload.stage === "preview" || upload.stage === "saving") && p && (
            <div>
              <div style={{ fontSize: 12, marginBottom: 12 }}>
                <b>{p.unitName || "Member List"}</b>{p.reportDate ? `, ${fmtDate(p.reportDate)}` : ""}: read <b>{p.summary.total}</b> members{p.expectedCount ? ` (the PDF says ${p.expectedCount})` : ""}.
              </div>
              <div className="three-col" style={{ marginBottom: 14 }}>
                <Stat n={p.summary.added} label="New to the list" />
                <Stat n={p.summary.unchanged} label="Already on the list" />
                <Stat n={p.summary.missing} label="No longer in directory" />
              </div>
              {p.warnings.length > 0 && (
                <div style={{ marginBottom: 12 }}>
                  <div className="label">Check these</div>
                  {p.warnings.map((w, i) => <div key={i} style={{ fontSize: 11, color: "var(--gold)" }}>• {w}</div>)}
                </div>
              )}
              {p.annotated.length > 0 && <ListBlock title="Markers removed from names" items={p.annotated.map(a => `${a.name}: ${a.annotations.join(", ")}`)} />}
              {p.added.length > 0 && p.summary.unchanged > 0 && <ListBlock title="New members" items={p.added.map(a => `${a.name}${a.age != null ? ` (${a.age})` : ""}`)} />}
              {p.missing.length > 0 && <ListBlock title="Not in this directory (kept, but won't be suggested)" items={p.missing.map(m => m.name)} />}
              {p.returning.length > 0 && <ListBlock title="Back in the directory" items={p.returning.map(m => m.name)} />}
              <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12, margin: "12px 0" }}>
                <input type="checkbox" checked={upload.refreshContacts} onChange={e => setUpload(u => ({ ...u, refreshContacts: e.target.checked }))} />
                Update phone, email and birthdate for people already on the list (Last Prayed, Unable and family are never changed)
              </label>
              {upload.error && <div style={{ color: "var(--danger)", marginBottom: 8 }}>{upload.error}</div>}
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <button className="btn btn-ghost" onClick={() => setUpload(null)} disabled={upload.stage === "saving"}>Cancel</button>
                <button className="btn btn-gold" onClick={onCommit} disabled={upload.stage === "saving"}>{upload.stage === "saving" ? <span className="spinner" /> : null} Save to prayer list</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Stat({ n, label }) {
  return (
    <div style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: "10px 12px" }}>
      <div style={{ fontFamily: "var(--font-display)", fontSize: 24, color: "var(--gold)" }}>{n}</div>
      <div style={{ fontSize: 10, color: "var(--text-muted)", letterSpacing: "0.1em", textTransform: "uppercase" }}>{label}</div>
    </div>
  );
}

function ListBlock({ title, items }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, 12);
  return (
    <div style={{ marginBottom: 12 }}>
      <div className="label">{title} ({items.length})</div>
      <div style={{ fontSize: 11, color: "var(--text-dim)", lineHeight: 1.7 }}>{shown.join(" · ")}</div>
      {items.length > 12 && <a href="#" className="pl-link" style={{ fontSize: 10 }} onClick={e => { e.preventDefault(); setAll(v => !v); }}>{all ? "show fewer" : `show all ${items.length}`}</a>}
    </div>
  );
}

function SettingsModal({ data, onClose, onSave }) {
  const [f, setF] = useState({ ...data.settings, sheetTab: data.sheet.tab, ownerUserId: data.ownerUserId });
  const set = (k) => (e) => setF(x => ({ ...x, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  return (
    <div className="pl-modal-bg" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="panel pl-modal">
        <div className="panel-header"><div className="panel-title">Member Assignment List settings</div><button className="btn btn-ghost" onClick={onClose}>✕</button></div>
        <div className="panel-body">
          <div className="two-col">
            <div className="field"><label className="label">Youngest age to ask</label><input className="input" type="number" value={f.minAge} onChange={set("minAge")} /></div>
            <div className="field"><label className="label">Kids are under age</label><input className="input" type="number" value={f.adultAge} onChange={set("adultAge")} /></div>
            <div className="field"><label className="label">Directory reminder every (days)</label><input className="input" type="number" value={f.reminderDays} onChange={set("reminderDays")} /></div>
            <div className="field"><label className="label">Reminder goes to</label>
              <select className="input" value={f.ownerUserId || ""} onChange={set("ownerUserId")}>
                {data.users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </div>
          </div>
          <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 12, marginBottom: 16 }}>
            <input type="checkbox" checked={!!f.kidsClosingOnly} onChange={set("kidsClosingOnly")} /> Only suggest kids for the closing prayer
          </label>
          <div className="field">
            <label className="label">Write the list to this tab in the sheet</label>
            <input className="input" value={f.sheetTab} onChange={set("sheetTab")} />
            <div style={{ fontSize: 10, color: "var(--text-muted)", marginTop: 4 }}>
              The app overwrites this whole tab. Use "Prayer List (App)" while you compare; switch to "Prayer List" to replace the old tab and its formulas.
            </div>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
            <button className="btn btn-gold" onClick={() => onSave(f)}>Save</button>
          </div>
        </div>
      </div>
    </div>
  );
}
