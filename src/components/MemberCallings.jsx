import { useState, useEffect, useCallback, useMemo, useRef } from "react";

// ─── Helpers ──────────────────────────────────────────────────────────────────
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
function fmtDate(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${d} ${MON[m - 1]} ${y}`;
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
const telHref = (phone) => `tel:${String(phone || "").replace(/[^\d+]/g, "")}`;
const genderLabel = (g) => (g === "M" ? "Male" : g === "F" ? "Female" : "");

// Column definitions. `text` is what the filter and exports see; `type`
// decides how the column sorts and filters.
const WITH_COLS = [
  { key: "name", label: "Name", text: r => r.name },
  { key: "gender", label: "Gender", text: r => genderLabel(r.gender) },
  { key: "age", label: "Age", type: "num", text: r => r.age ?? "" },
  { key: "birthDate", label: "Birth Date", type: "date", text: r => fmtDate(r.birthDate) },
  { key: "phone", label: "Phone Number", text: r => r.phone || "" },
  { key: "organization", label: "Organizations", type: "multi", text: r => r.organization || "" },
  { key: "calling", label: "Calling", text: r => r.calling || "" },
  { key: "daysInCalling", label: "# Days in Calling", type: "num", text: r => r.daysInCalling ?? "" },
  { key: "sustained", label: "Sustained", type: "date", text: r => fmtDate(r.sustained) },
  { key: "setApart", label: "Set Apart", type: "bool", text: r => (r.setApart ? "Yes" : "No") },
];
const WITHOUT_COLS = [
  { key: "name", label: "Name", text: r => r.name },
  { key: "gender", label: "Gender", text: r => genderLabel(r.gender) },
  { key: "age", label: "Age", type: "num", text: r => r.age ?? "" },
  { key: "birthDate", label: "Birth Date", type: "date", text: r => fmtDate(r.birthDate) },
  { key: "phone", label: "Phone Number", text: r => r.phone || "" },
  { key: "openToCall", label: "Open to Being Called", type: "bool", text: r => (r.openToCall ? "Yes" : "No") },
  { key: "preferredCallings", label: "Preferred Callings", text: r => r.preferredCallings || "" },
];

// Number filters understand ">30", "<=14", "10-20"; text filters are "contains".
function passes(col, row, f) {
  if (f === undefined || f === "") return true;
  // Multi-select: an array of the values to show ([] shows nobody).
  if (Array.isArray(f)) return f.includes(col.text(row));
  if (col.type === "bool") return f === "yes" ? !!row[col.key] : !row[col.key];
  if (col.type === "num") {
    const v = row[col.key];
    const s = f.replace(/\s+/g, "");
    let m;
    if ((m = s.match(/^(>=|<=|>|<|=)?(\d+)$/))) {
      if (v === null || v === undefined || v === "") return false;
      const n = +m[2];
      return { ">": v > n, "<": v < n, ">=": v >= n, "<=": v <= n, "=": v === n, undefined: v === n }[m[1]];
    }
    if ((m = s.match(/^(\d+)-(\d+)$/))) return v >= +m[1] && v <= +m[2];
  }
  return String(col.text(row)).toLowerCase().includes(f.toLowerCase());
}

function compare(col, a, b) {
  if (col.type === "num" || col.type === "bool") {
    const x = a[col.key], y = b[col.key];
    const nx = x === null || x === undefined || x === "", ny = y === null || y === undefined || y === "";
    if (nx || ny) return nx === ny ? 0 : nx ? 1 : -1;
    return Number(x) - Number(y);
  }
  if (col.type === "date") {
    const x = a[col.key] || "", y = b[col.key] || "";
    if (!x || !y) return !x === !y ? 0 : !x ? 1 : -1;
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return String(col.text(a)).localeCompare(String(col.text(b)));
}

// ─── Export ───────────────────────────────────────────────────────────────────
async function buildPdf({ title, subtitle, cols, rows }) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: "letter" });
  doc.setFontSize(16);
  doc.text(title, 40, 40);
  doc.setFontSize(9);
  doc.setTextColor(110);
  doc.text(subtitle, 40, 56);
  autoTable(doc, {
    startY: 70,
    head: [cols.map(c => c.label)],
    body: rows.map(r => cols.map(c => String(c.text(r)))),
    styles: { fontSize: 8, cellPadding: 4 },
    headStyles: { fillColor: [26, 41, 66], textColor: [247, 221, 125] },
    alternateRowStyles: { fillColor: [240, 244, 250] },
    didParseCell: (d) => {
      const r = rows[d.row.index];
      if (d.section === "body" && r?.overdue) d.cell.styles.textColor = [160, 50, 50];
    },
    margin: { left: 40, right: 40 },
  });
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    doc.setFontSize(8);
    doc.setTextColor(140);
    doc.text(`For Church use only · Page ${i} of ${pages}`, 40, doc.internal.pageSize.getHeight() - 20);
  }
  return doc;
}

function printTable({ title, subtitle, cols, rows }) {
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
  const html = `<!DOCTYPE html><html><head><title>${esc(title)}</title><style>
    body { font-family: Georgia, serif; margin: 24px; color: #1A2940; }
    h1 { font-size: 20px; margin: 0 0 4px; } .sub { font-size: 11px; color: #667; margin-bottom: 14px; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; font-family: Arial, sans-serif; }
    th { text-align: left; border-bottom: 2px solid #1A2940; padding: 5px 6px; }
    td { border-bottom: 1px solid #ccd; padding: 5px 6px; vertical-align: top; }
    tr.late td { color: #A03232; }
    .foot { margin-top: 12px; font-size: 9px; color: #889; }
    @media print { body { margin: 0; } }
  </style></head><body>
    <h1>${esc(title)}</h1><div class="sub">${esc(subtitle)}</div>
    <table><thead><tr>${cols.map(c => `<th>${esc(c.label)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map(r => `<tr${r.overdue ? ' class="late"' : ""}>${cols.map(c => `<td>${esc(c.text(r))}</td>`).join("")}</tr>`).join("")}</tbody></table>
    <div class="foot">For Church use only</div>
    <script>window.onload = () => { window.print(); }<\/script>
  </body></html>`;
  const w = window.open("", "_blank");
  if (!w) return false;
  w.document.open(); w.document.write(html); w.document.close();
  return true;
}

// ─── Component ────────────────────────────────────────────────────────────────
export default function MemberCallings({ api, user, onAlertsChange }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [section, setSection] = useState("with");
  const [sorts, setSorts] = useState({ with: { key: "daysInCalling", dir: "desc" }, without: { key: "name", dir: "asc" } });
  const [filters, setFilters] = useState({ with: {}, without: {} });
  const [search, setSearch] = useState("");
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  const [upload, setUpload] = useState(null);    // { kind, stage, preview, error, fileName }
  const [emailOpen, setEmailOpen] = useState(false);
  const [busy, setBusy] = useState(null);
  const [toast, setToast] = useState(null);
  const [logOpen, setLogOpen] = useState(false);
  const fileRef = useRef(null);

  const showToast = (msg) => { setToast(msg); setTimeout(() => setToast(null), 3500); };

  const call = useCallback(async (path, opts = {}) => {
    const res = await fetch(`${api}/api/member-callings${path}`, {
      ...opts,
      headers: { "x-user-id": user.id, ...(opts.body && typeof opts.body === "string" ? { "Content-Type": "application/json" } : {}), ...(opts.headers || {}) },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
    return body;
  }, [api, user.id]);

  const apply = useCallback((snap) => { setData(snap); onAlertsChange?.(snap.overdueCount); }, [onAlertsChange]);

  const load = useCallback(async () => {
    try { apply(await call("")); setError(null); } catch (e) { setError(e.message); }
  }, [call, apply]);
  useEffect(() => { load(); }, [load]);

  const cols = section === "with" ? WITH_COLS : WITHOUT_COLS;
  const sort = sorts[section];
  const colFilters = filters[section];

  const rows = useMemo(() => {
    if (!data) return [];
    let list = section === "with" ? data.with : data.without;
    if (section === "with" && onlyOverdue) list = list.filter(r => r.overdue);
    const q = search.trim().toLowerCase();
    if (q) list = list.filter(r => cols.some(c => String(c.text(r)).toLowerCase().includes(q)));
    list = list.filter(r => cols.every(c => passes(c, r, colFilters[c.key])));
    const col = cols.find(c => c.key === sort.key) || cols[0];
    return [...list].sort((a, b) => (sort.dir === "asc" ? 1 : -1) * compare(col, a, b) || a.name.localeCompare(b.name));
  }, [data, section, search, onlyOverdue, colFilters, sort, cols]);

  const total = data ? (section === "with" ? data.with.length : data.without.length) : 0;
  const filtered = rows.length !== total;

  const setSort = (key) => setSorts(s => ({ ...s, [section]: { key, dir: s[section].key === key && s[section].dir === "asc" ? "desc" : "asc" } }));
  const setFilter = (key, v) => setFilters(f => ({ ...f, [section]: { ...f[section], [key]: v } }));
  const clearFilters = () => { setFilters(f => ({ ...f, [section]: {} })); setSearch(""); setOnlyOverdue(false); };

  // ─── Actions ────────────────────────────────────────────────────────────────
  const toggleSetApart = async (row) => {
    setBusy(row.id);
    try { apply(await call(`/with/${row.id}`, { method: "PUT", body: JSON.stringify({ setApart: !row.setApart }) })); }
    catch (e) { showToast(e.message); }
    setBusy(null);
  };
  const saveWithout = async (row, patch) => {
    setBusy(row.id);
    try { apply(await call(`/without/${row.id}`, { method: "PUT", body: JSON.stringify(patch) })); }
    catch (e) { showToast(e.message); }
    setBusy(null);
  };

  const pickFile = () => fileRef.current?.click();
  const onFile = async (file) => {
    if (fileRef.current) fileRef.current.value = "";
    if (!file) return;
    const kind = section;
    setUpload({ kind, stage: "reading", fileName: file.name });
    try {
      const res = await fetch(`${api}/api/member-callings/${kind}/preview`, {
        method: "POST", headers: { "x-user-id": user.id, "Content-Type": "application/pdf" }, body: file,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Couldn't read that PDF");
      setUpload({ kind, stage: "preview", preview: body, fileName: file.name });
    } catch (e) {
      setUpload({ kind, stage: "error", error: e.message, fileName: file.name });
    }
  };
  const commitUpload = async () => {
    const p = upload.preview;
    setUpload(u => ({ ...u, stage: "saving" }));
    try {
      const snap = await call(`/${upload.kind}/commit`, { method: "POST", body: JSON.stringify({ records: p.records, reportDate: p.reportDate }) });
      apply(snap);
      setUpload(null);
      showToast(`Saved ${snap.committed.total} ${upload.kind === "with" ? "callings" : "members"}`);
    } catch (e) {
      setUpload(u => ({ ...u, stage: "preview", error: e.message }));
    }
  };

  const exportInfo = () => {
    const title = section === "with" ? "Members with Callings" : "Members without Callings";
    const bits = [`Placid Rose Ward · ${fmtDate(data.today)}`, `${rows.length} ${rows.length === 1 ? "person" : "people"}`];
    if (filtered) bits.push("filtered");
    if (section === "with" && data.overdueCount) bits.push(`${data.overdueCount} not set apart after ${data.graceDays} days`);
    return { title, subtitle: bits.join(" · "), cols, rows, fileName: `${title.replace(/\s+/g, "-")}-${data.today}.pdf` };
  };
  const exportPdf = async () => {
    setBusy("pdf");
    try { const info = exportInfo(); (await buildPdf(info)).save(info.fileName); }
    catch (e) { showToast(`Couldn't make the PDF: ${e.message}`); }
    setBusy(null);
  };
  const print = () => { if (!printTable(exportInfo())) showToast("Your browser blocked the print window. Allow pop-ups for this site and try again."); };

  // ─── Render ─────────────────────────────────────────────────────────────────
  if (error) return <div className="panel"><div className="panel-body" style={{ color: "var(--danger)" }}>{error}</div></div>;
  if (!data) return <div className="panel"><div className="panel-body"><span className="spinner" /> Loading Member Callings…</div></div>;

  const meta = data.meta[section] || {};
  const pendingCount = data.with.filter(r => !r.setApart).length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <input ref={fileRef} type="file" accept="application/pdf,.pdf" style={{ display: "none" }} onChange={e => onFile(e.target.files[0])} />

      <div className="mc-switch">
        <button className={`mc-switch-btn${section === "with" ? " active" : ""}`} onClick={() => setSection("with")}>
          Members with Callings <span className="mc-count">{data.with.length}</span>
          {data.overdueCount > 0 && <span className="mc-dot" title={`${data.overdueCount} sustained more than ${data.graceDays} days ago and not set apart`}>{data.overdueCount}</span>}
        </button>
        <button className={`mc-switch-btn${section === "without" ? " active" : ""}`} onClick={() => setSection("without")}>
          Members without Callings <span className="mc-count">{data.without.length}</span>
        </button>
      </div>

      {section === "with" && data.overdueCount > 0 && (
        <div className="mc-alert">
          <span><span className="mc-dot static">{data.overdueCount}</span> {data.overdueCount === 1 ? "person was" : "people were"} sustained more than {data.graceDays} days ago and {data.overdueCount === 1 ? "hasn't" : "haven't"} been set apart.</span>
          <button className="btn btn-outline" style={{ padding: "4px 10px", fontSize: 10 }} onClick={() => setOnlyOverdue(v => !v)}>{onlyOverdue ? "Show everyone" : "Show only them"}</button>
        </div>
      )}

      <div className="panel">
        <div className="panel-header" style={{ flexWrap: "wrap", gap: 10 }}>
          <div>
            <div className="panel-title">{section === "with" ? "Members with Callings" : "Members without Callings"}</div>
            <div style={{ fontSize: 11, color: "var(--text-muted)" }}>
              {meta.lastUploadAt
                ? <>{meta.reportDate ? `Report from ${fmtDate(meta.reportDate)} · uploaded` : "Report uploaded"} {ago(meta.lastUploadAt)}{meta.lastUploadBy ? ` by ${meta.lastUploadBy}` : ""}</>
                : "No report uploaded yet"}
              {section === "with" && data.with.length > 0 && <> · {pendingCount} not set apart</>}
            </div>
          </div>
          <div className="mc-toolbar">
            <button className="btn btn-gold" onClick={pickFile}>⇪ Import PDF</button>
            <button className="btn btn-outline" onClick={exportPdf} disabled={!rows.length || busy === "pdf"}>{busy === "pdf" ? <span className="spinner" /> : "⇩"} Export PDF</button>
            <button className="btn btn-outline" onClick={print} disabled={!rows.length}>⎙ Print</button>
            <button className="btn btn-outline" onClick={() => setEmailOpen(true)} disabled={!rows.length}>✉ Email</button>
          </div>
        </div>

        {total === 0 ? (
          <div className="empty-state">
            <div className="empty-state-text" style={{ marginBottom: 16 }}>
              {section === "with"
                ? "Upload the \"Members with Callings\" report PDF from the church website (Leader and Clerk Resources → Reports) to build this list."
                : "Upload the \"Members without Callings\" report PDF from the church website (Leader and Clerk Resources → Reports) to build this list."}
            </div>
            <button className="btn btn-gold" onClick={pickFile}>⇪ Import PDF</button>
          </div>
        ) : (
          <>
            <div className="mc-filterbar">
              <input className="input" style={{ maxWidth: 280 }} placeholder="Search every column…" value={search} onChange={e => setSearch(e.target.value)} />
              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>Showing {rows.length} of {total}</span>
              {(filtered || search) && <button className="btn btn-ghost" style={{ padding: "4px 8px", fontSize: 10 }} onClick={clearFilters}>Clear filters</button>}
            </div>
            <div style={{ overflowX: "auto", maxHeight: "70vh" }}>
              <table className="mc-table">
                <thead>
                  <tr>
                    {cols.map(c => (
                      <th key={c.key} onClick={() => setSort(c.key)} title="Click to sort">
                        {c.label}{sort.key === c.key ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}
                      </th>
                    ))}
                  </tr>
                  <tr className="mc-filters">
                    {cols.map(c => (
                      <th key={c.key}>
                        {c.type === "bool" ? (
                          <select className="input" value={colFilters[c.key] || ""} onChange={e => setFilter(c.key, e.target.value)}>
                            <option value="">All</option><option value="yes">Yes</option><option value="no">No</option>
                          </select>
                        ) : c.type === "multi" ? (
                          <MultiSelectFilter
                            options={[...new Set((section === "with" ? data.with : data.without).map(r => c.text(r)).filter(Boolean))].sort((a, b) => a.localeCompare(b))}
                            value={colFilters[c.key]}
                            onChange={v => setFilter(c.key, v)} />
                        ) : c.key === "gender" ? (
                          <select className="input" value={colFilters[c.key] || ""} onChange={e => setFilter(c.key, e.target.value)}>
                            <option value="">All</option><option value="Male">Male</option><option value="Female">Female</option>
                          </select>
                        ) : (
                          <input className="input" value={colFilters[c.key] || ""} onChange={e => setFilter(c.key, e.target.value)}
                            placeholder={c.type === "num" ? ">30, <14, 10-20" : "Filter"} />
                        )}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map(r => section === "with"
                    ? <WithRow key={r.id} r={r} busy={busy === r.id} onToggle={() => toggleSetApart(r)} graceDays={data.graceDays} />
                    : <WithoutRow key={r.id} r={r} busy={busy === r.id} onSave={(patch) => saveWithout(r, patch)} />)}
                  {!rows.length && <tr><td colSpan={cols.length} style={{ textAlign: "center", color: "var(--text-muted)", padding: 24 }}>Nobody matches these filters.</td></tr>}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {section === "with" && (
        <div className="panel">
          <div className="panel-header" style={{ cursor: "pointer" }} onClick={() => setLogOpen(o => !o)}>
            <div className="panel-title" style={{ fontSize: 14 }}>{logOpen ? "▾" : "▸"} Set apart updates from the Bishopric GroupMe</div>
            <span style={{ fontSize: 11, color: "var(--text-muted)" }}>{data.log.length ? `last ${ago(data.log[0].at)}` : "none yet"}</span>
          </div>
          {logOpen && (
            <div className="panel-body" style={{ fontSize: 12 }}>
              <div style={{ color: "var(--text-muted)", marginBottom: 10 }}>
                When someone posts in the Bishopric GroupMe that a person was set apart (for example "Set apart Jane Doe today"), the app ticks Set Apart for them and replies in the chat to confirm.
              </div>
              {!data.log.length && <div style={{ color: "var(--text-muted)" }}>No set-apart messages yet.</div>}
              {data.log.map(l => (
                <div key={l.id} className="mc-log">
                  <div><b>{l.fromName}</b> <span style={{ color: "var(--text-muted)" }}>· {ago(l.at)}</span></div>
                  <div style={{ fontStyle: "italic", margin: "2px 0" }}>"{l.text}"</div>
                  {l.matched.length > 0 && <div style={{ color: "var(--success)" }}>✓ Ticked: {l.matched.join(", ")}</div>}
                  {l.unmatched.length > 0 && <div style={{ color: "var(--danger)" }}>Not found: {l.unmatched.join(", ")}</div>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {upload && <UploadModal upload={upload} setUpload={setUpload} onCommit={commitUpload} onPick={pickFile} />}
      {emailOpen && <EmailModal info={exportInfo()} onClose={() => setEmailOpen(false)} showToast={showToast} />}
      {toast && <div className="toast">{toast}</div>}

      <style>{`
        .mc-switch { display: flex; gap: 8px; flex-wrap: wrap; }
        .mc-switch-btn { display: inline-flex; align-items: center; gap: 8px; padding: 8px 16px; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); color: var(--text-muted); font-family: var(--font-mono); font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase; cursor: pointer; }
        .mc-switch-btn.active { color: var(--gold); border-color: var(--gold-dim); background: var(--gold-glow); }
        .mc-count { font-size: 10px; color: var(--text-muted); }
        .mc-dot { display: inline-flex; align-items: center; justify-content: center; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; background: #D64545; color: #fff; font-size: 10px; font-weight: 600; letter-spacing: 0; }
        .mc-alert { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 10px 16px; border: 1px solid rgba(214,69,69,0.5); background: rgba(214,69,69,0.08); border-radius: var(--radius); font-size: 12px; }
        .mc-toolbar { display: flex; gap: 6px; flex-wrap: wrap; }
        .mc-toolbar .btn { padding: 6px 12px; font-size: 10px; }
        .mc-filterbar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 12px 16px; border-bottom: 1px solid var(--border); }
        .mc-table { width: 100%; border-collapse: collapse; font-size: 12px; }
        .mc-table th { text-align: left; font-size: 10px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--text-muted); font-weight: 500; padding: 10px 10px 6px; cursor: pointer; white-space: nowrap; user-select: none; background: var(--surface2); position: sticky; top: 0; z-index: 1; }
        .mc-table tr.mc-filters th { cursor: default; padding: 0 6px 8px; top: 33px; border-bottom: 1px solid var(--border); }
        .mc-table tr.mc-filters .input { padding: 4px 6px; font-size: 11px; min-width: 70px; text-transform: none; letter-spacing: 0; }
        .mc-table td { padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: middle; white-space: nowrap; }
        .mc-table tbody tr:hover td { background: var(--surface2); }
        .mc-table tr.mc-late td { background: rgba(214,69,69,0.06); }
        .mc-table input[type=checkbox] { width: 16px; height: 16px; cursor: pointer; accent-color: var(--gold); }
        .mc-link { color: var(--gold); text-decoration: none; }
        .mc-multi-btn { display: flex; align-items: center; justify-content: space-between; gap: 6px; cursor: pointer; text-align: left; white-space: nowrap; max-width: 180px; overflow: hidden; text-overflow: ellipsis; }
        .mc-multi-btn span:first-child { overflow: hidden; text-overflow: ellipsis; }
        .mc-multi-panel { position: fixed; z-index: 950; width: 260px; background: var(--surface); border: 1px solid var(--border2); border-radius: var(--radius); box-shadow: 0 8px 24px rgba(0,0,0,0.35); text-transform: none; letter-spacing: 0; font-weight: 400; }
        .mc-multi-actions { display: flex; justify-content: space-between; padding: 6px; border-bottom: 1px solid var(--border); }
        .mc-multi-actions .btn { padding: 4px 8px; font-size: 10px; }
        .mc-multi-list { max-height: 280px; overflow-y: auto; padding: 4px 0; }
        .mc-multi-opt { display: flex; align-items: center; gap: 8px; padding: 5px 10px; font-size: 12px; color: var(--text); cursor: pointer; }
        .mc-multi-opt:hover { background: var(--surface2); }
        .mc-pref { min-width: 220px; padding: 4px 8px !important; font-size: 11px !important; }
        .mc-log { padding: 8px 0; border-bottom: 1px solid var(--border); }
        .mc-modal-bg { position: fixed; inset: 0; background: rgba(0,0,0,0.55); z-index: 900; display: flex; align-items: center; justify-content: center; padding: 16px; }
        .mc-modal { width: 100%; max-width: 640px; max-height: 88vh; display: flex; flex-direction: column; }
        .mc-modal .panel-body { overflow-y: auto; }
      `}</style>
    </div>
  );
}

// Dropdown of checkboxes. `value` undefined means everything is selected.
function MultiSelectFilter({ options, value, onChange }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const btnRef = useRef(null);
  const panelRef = useRef(null);
  const selected = value === undefined ? options : value;
  const label = value === undefined || selected.length === options.length ? "All"
    : selected.length === 0 ? "None"
    : selected.length === 1 ? selected[0]
    : `${selected.length} selected`;

  useEffect(() => {
    if (!open) return;
    const close = (e) => {
      if (panelRef.current?.contains(e.target) || btnRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    const onScroll = (e) => { if (!panelRef.current?.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [open]);

  const toggleOpen = () => {
    if (!open && btnRef.current) {
      const r = btnRef.current.getBoundingClientRect();
      setPos({ top: r.bottom + 4, left: Math.min(r.left, window.innerWidth - 270) });
    }
    setOpen(o => !o);
  };
  const toggle = (opt) => {
    const next = selected.includes(opt) ? selected.filter(o => o !== opt) : [...selected, opt];
    onChange(next.length === options.length ? undefined : next);
  };

  return (
    <>
      <button ref={btnRef} type="button" className="input mc-multi-btn" onClick={toggleOpen} title={value === undefined ? "All organizations" : selected.join(", ") || "None"}>
        <span>{label}</span><span style={{ fontSize: 8 }}>▼</span>
      </button>
      {open && pos && (
        <div ref={panelRef} className="mc-multi-panel" style={{ top: pos.top, left: pos.left }}>
          <div className="mc-multi-actions">
            <button type="button" className="btn btn-ghost" onClick={() => onChange(undefined)}>Select all</button>
            <button type="button" className="btn btn-ghost" onClick={() => onChange([])}>Select none</button>
          </div>
          <div className="mc-multi-list">
            {options.map(opt => (
              <label key={opt} className="mc-multi-opt">
                <input type="checkbox" checked={selected.includes(opt)} onChange={() => toggle(opt)} />
                <span>{opt}</span>
              </label>
            ))}
            {!options.length && <div style={{ color: "var(--text-muted)", padding: 6 }}>No organizations yet</div>}
          </div>
        </div>
      )}
    </>
  );
}

function WithRow({ r, busy, onToggle, graceDays }) {
  return (
    <tr className={r.overdue ? "mc-late" : ""}>
      <td>{r.overdue && <span className="mc-dot" style={{ width: 8, minWidth: 8, height: 8, padding: 0, marginRight: 6 }} title={`Sustained more than ${graceDays} days ago, not set apart`} />}{r.name}</td>
      <td>{genderLabel(r.gender)}</td>
      <td>{r.age ?? ""}</td>
      <td>{fmtDate(r.birthDate)}</td>
      <td>{r.phone ? <a className="mc-link" href={telHref(r.phone)}>{r.phone}</a> : ""}</td>
      <td>{r.organization}</td>
      <td style={{ whiteSpace: "normal", minWidth: 160 }}>{r.calling}</td>
      <td style={{ color: r.overdue ? "#D64545" : undefined, fontWeight: r.overdue ? 600 : undefined }}>{r.daysInCalling ?? ""}</td>
      <td>{fmtDate(r.sustained)}</td>
      <td title={r.setApart && r.setApartBy ? `Set apart · marked by ${r.setApartBy}${r.setApartSource === "groupme" ? " in GroupMe" : ""}` : ""}>
        <input type="checkbox" checked={!!r.setApart} disabled={busy} onChange={onToggle} aria-label={`Set apart: ${r.name}`} />
        {r.setApartSource === "groupme" && <span style={{ fontSize: 9, color: "var(--text-muted)", marginLeft: 6 }}>GroupMe</span>}
      </td>
    </tr>
  );
}

function WithoutRow({ r, busy, onSave }) {
  const [pref, setPref] = useState(r.preferredCallings || "");
  useEffect(() => { setPref(r.preferredCallings || ""); }, [r.preferredCallings]);
  const commit = () => { if (pref.trim() !== (r.preferredCallings || "")) onSave({ preferredCallings: pref }); };
  return (
    <tr>
      <td>{r.name}</td>
      <td>{genderLabel(r.gender)}</td>
      <td>{r.age ?? ""}</td>
      <td>{fmtDate(r.birthDate)}</td>
      <td>{r.phone ? <a className="mc-link" href={telHref(r.phone)}>{r.phone}</a> : ""}</td>
      <td><input type="checkbox" checked={!!r.openToCall} disabled={busy} onChange={() => onSave({ openToCall: !r.openToCall })} aria-label={`Open to being called: ${r.name}`} /></td>
      <td>
        <input className="input mc-pref" value={pref} placeholder="e.g. Young Women, Relief Society, anything with music"
          onChange={e => setPref(e.target.value)} onBlur={commit}
          onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { setPref(r.preferredCallings || ""); } }} />
      </td>
    </tr>
  );
}

function UploadModal({ upload, setUpload, onCommit, onPick }) {
  const p = upload.preview;
  const label = upload.kind === "with" ? "Members with Callings" : "Members without Callings";
  return (
    <div className="mc-modal-bg" onClick={e => e.target === e.currentTarget && upload.stage !== "saving" && setUpload(null)}>
      <div className="panel mc-modal">
        <div className="panel-header">
          <div className="panel-title">Import {label}</div>
          <button className="btn btn-ghost" onClick={() => setUpload(null)} disabled={upload.stage === "saving"}>✕</button>
        </div>
        <div className="panel-body" style={{ fontSize: 12 }}>
          {upload.stage === "reading" && <div><span className="spinner" /> Reading {upload.fileName}…</div>}
          {upload.stage === "error" && (
            <div>
              <div style={{ color: "var(--danger)", marginBottom: 12 }}>{upload.error}</div>
              <button className="btn btn-outline" onClick={onPick}>Choose another PDF</button>
            </div>
          )}
          {(upload.stage === "preview" || upload.stage === "saving") && p && (
            <>
              <div style={{ marginBottom: 10 }}>
                <b>{p.title || label}</b>{p.reportDate ? `, ${fmtDate(p.reportDate)}` : ""}: read <b>{p.records.length}</b> {upload.kind === "with" ? "callings" : "members"}{p.expectedCount ? ` (the PDF says ${p.expectedCount})` : ""}.
              </div>
              <div style={{ marginBottom: 10, color: "var(--text-dim)" }}>
                {p.summary.added} new · {p.summary.kept} already here{p.summary.removed ? ` · ${p.summary.removed} no longer on the report (will be removed)` : ""}
                {upload.kind === "with" && p.summary.newlySetApart ? ` · ${p.summary.newlySetApart} newly set apart` : ""}
              </div>
              {upload.kind === "with" && <div style={{ marginBottom: 10, color: "var(--text-muted)" }}>Set Apart ticks made in the app are kept, even if the church report hasn't caught up yet.</div>}
              {upload.kind === "without" && <div style={{ marginBottom: 10, color: "var(--text-muted)" }}>Open to Being Called and Preferred Callings are kept for everyone still on the report.</div>}
              {p.warnings.length > 0 && (
                <div style={{ marginBottom: 10, padding: 10, border: "1px solid var(--gold-dim)", borderRadius: 4, background: "var(--gold-glow)" }}>
                  {p.warnings.slice(0, 8).map((w, i) => <div key={i}>⚠ {w}</div>)}
                  {p.warnings.length > 8 && <div>…and {p.warnings.length - 8} more</div>}
                </div>
              )}
              <div className="label">First few rows</div>
              <table className="mc-table" style={{ marginBottom: 12 }}>
                <tbody>
                  {p.sample.map((s, i) => (
                    <tr key={i}>
                      <td>{s.name}</td>
                      {upload.kind === "with"
                        ? <><td style={{ whiteSpace: "normal" }}>{s.calling}{s.organization ? ` · ${s.organization}` : ""}</td><td>{fmtDate(s.sustained)}</td><td>{s.setApart ? "Set apart" : ""}</td></>
                        : <><td>{s.age}</td><td>{s.phone}</td></>}
                    </tr>
                  ))}
                </tbody>
              </table>
              {upload.error && <div style={{ color: "var(--danger)", marginBottom: 8 }}>{upload.error}</div>}
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <button className="btn btn-ghost" onClick={() => setUpload(null)} disabled={upload.stage === "saving"}>Cancel</button>
                <button className="btn btn-gold" onClick={onCommit} disabled={upload.stage === "saving" || !p.records.length}>{upload.stage === "saving" ? <span className="spinner" /> : null} Save</button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// Email: on phones and tablets the share sheet attaches the PDF to a new
// email directly. Elsewhere the PDF downloads and an email opens, ready for
// it to be attached.
function EmailModal({ info, onClose, showToast }) {
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const [working, setWorking] = useState(false);
  const subject = `${info.title} (${info.subtitle.split(" · ")[1] || ""})`;
  const body = `${note ? note + "\n\n" : ""}Attached is the ${info.title} list from the ward leadership site (${info.rows.length} people).\n\nFor Church use only.`;

  const send = async () => {
    setWorking(true);
    try {
      const doc = await buildPdf(info);
      const blob = doc.output("blob");
      const file = new File([blob], info.fileName, { type: "application/pdf" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: subject, text: body });
          onClose();
          return;
        } catch (e) {
          if (e.name === "AbortError") { setWorking(false); return; }
        }
      }
      doc.save(info.fileName);
      window.location.href = `mailto:${encodeURIComponent(to.trim())}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body + `\n\n(Attach ${info.fileName} from your Downloads folder.)`)}`;
      showToast(`Downloaded ${info.fileName}. Attach it to the email that just opened.`);
      onClose();
    } catch (e) {
      showToast(`Couldn't make the PDF: ${e.message}`);
      setWorking(false);
    }
  };

  return (
    <div className="mc-modal-bg" onClick={e => e.target === e.currentTarget && !working && onClose()}>
      <div className="panel mc-modal" style={{ maxWidth: 480 }}>
        <div className="panel-header">
          <div className="panel-title">Email {info.title}</div>
          <button className="btn btn-ghost" onClick={onClose} disabled={working}>✕</button>
        </div>
        <div className="panel-body" style={{ fontSize: 12, display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ color: "var(--text-muted)" }}>
            Sends the {info.rows.length} {info.rows.length === 1 ? "row" : "rows"} you're looking at now as a PDF{info.subtitle.includes("filtered") ? " (with your filters applied)" : ""}.
          </div>
          <div>
            <label className="label">To</label>
            <input className="input" type="email" placeholder="name@example.com" value={to} onChange={e => setTo(e.target.value)} />
          </div>
          <div>
            <label className="label">Note (optional)</label>
            <textarea className="input" rows={3} value={note} onChange={e => setNote(e.target.value)} />
          </div>
          <div style={{ color: "var(--text-muted)", fontSize: 11 }}>
            On a phone or tablet, your share menu opens with the PDF attached: pick Mail or Gmail. On a computer, the PDF downloads and a new email opens; attach the PDF from your Downloads folder.
          </div>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button className="btn btn-ghost" onClick={onClose} disabled={working}>Cancel</button>
            <button className="btn btn-gold" onClick={send} disabled={working}>{working ? <span className="spinner" /> : "✉"} Create email</button>
          </div>
        </div>
      </div>
    </div>
  );
}
