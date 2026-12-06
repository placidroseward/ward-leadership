import { useCallback, useEffect, useState } from "react";

const fmt = (iso) => iso ? new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";

// Executive Secretary (or another authorized approver) issues a one-time code
// for someone who can't get the emailed code. The code only completes that
// person's own pending request, on the device that asked, for 30 minutes.
// Every approval is recorded with who, when, for whom and why.
export default function VerificationRequests({ api }) {
  const [data, setData] = useState({ pending: [], recent: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [form, setForm] = useState({}); // id -> { confirmed, method, reason }
  const [issued, setIssued] = useState(null); // { id, code, expiresAt, name }

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`${api}/api/verification/requests`);
      const d = await r.json();
      if (d.error) throw new Error(d.error);
      setData(d); setError(null);
    } catch (e) { setError(e.message); }
    setLoading(false);
  }, [api]);
  useEffect(() => { load(); }, [load]);

  const set = (id, k, v) => setForm(f => ({ ...f, [id]: { ...(f[id] || {}), [k]: v } }));

  const approve = async (p) => {
    const f = form[p.id] || {};
    setError(null);
    try {
      const r = await fetch(`${api}/api/verification/requests/${p.id}/approve`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identityConfirmed: !!f.confirmed, identityMethod: f.method || "", reason: f.reason || "" }),
      });
      const d = await r.json();
      if (d.error) throw new Error(d.error);
      setIssued({ id: d.approvalId, code: d.code, expiresAt: d.expiresAt, name: p.userName });
      setForm(x => ({ ...x, [p.id]: {} }));
      load();
    } catch (e) { setError(e.message); }
  };

  const revoke = async (id) => {
    try {
      const r = await fetch(`${api}/api/verification/approvals/${id}/revoke`, { method: "POST" });
      const d = await r.json();
      if (d.error) throw new Error(d.error);
      if (issued?.id === id) setIssued(null);
      load();
    } catch (e) { setError(e.message); }
  };

  return (
    <div style={{ padding: "20px 24px", maxWidth: 760 }}>
      <div style={{ fontFamily: "var(--font-display)", fontSize: 20, color: "var(--text)", marginBottom: 6 }}>Sign-in Verification</div>
      <div style={{ fontSize: 12, color: "var(--text-dim)", lineHeight: 1.6, marginBottom: 16 }}>
        When someone can't receive an email code (first-time setup, a forgotten password, or a new device), they ask
        here from their own device. <strong>Confirm who they are outside the app</strong> — in person, or by calling
        the number you already have for them (not a number they give you now). Then issue a code and tell it to them
        directly. It works once, only for their account on the device that asked, and expires in 30 minutes.
        It never replaces their password. You can't approve your own request.
      </div>

      {issued && (
        <div className="panel" style={{ borderColor: "var(--gold-dim)", marginBottom: 16 }}>
          <div className="panel-body">
            <div className="label">One-time code for {issued.name}</div>
            <div style={{ fontSize: 28, letterSpacing: "0.3em", color: "var(--gold)", fontFamily: "var(--font-mono)", margin: "6px 0" }}>{issued.code}</div>
            <div style={{ fontSize: 11, color: "var(--text-dim)" }}>Expires {fmt(issued.expiresAt)}. Shown only once — read it to them, don't text or email it.</div>
            <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
              <button className="btn btn-outline" onClick={() => setIssued(null)}>Done</button>
              <button className="btn btn-danger" onClick={() => revoke(issued.id)}>Revoke code</button>
            </div>
          </div>
        </div>
      )}

      {error && <div role="alert" style={{ fontSize: 12, color: "var(--danger)", marginBottom: 12 }}>{error}</div>}

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", margin: "8px 0" }}>
        <div className="label" style={{ margin: 0 }}>Waiting requests</div>
        <button className="btn btn-ghost" style={{ fontSize: 10 }} onClick={load}>↻ Refresh</button>
      </div>
      {loading ? <span className="spinner" /> : data.pending.length === 0 ? (
        <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 20 }}>No one is waiting right now.</div>
      ) : data.pending.map(p => {
        const f = form[p.id] || {};
        return (
          <div key={p.id} className="panel" style={{ marginBottom: 12 }}>
            <div className="panel-body">
              <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                <div>
                  <div style={{ fontSize: 14, color: "var(--text)" }}>{p.userName}</div>
                  <div style={{ fontSize: 11, color: "var(--text-dim)" }}>{p.calling}{p.calling ? " · " : ""}{p.userEmail}</div>
                </div>
                <div style={{ fontSize: 11, color: "var(--text-muted)", textAlign: "right" }}>
                  {p.purpose === "recovery" ? "Set or reset password" : "New device"}<br />Asked {fmt(p.createdAt)}
                </div>
              </div>
              <div style={{ fontSize: 10, color: "var(--text-muted)", margin: "6px 0 10px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>Device: {p.device || "unknown"}</div>
              {p.self ? (
                <div style={{ fontSize: 12, color: "var(--text-dim)" }}>This is your own request. Another approver must verify you.</div>
              ) : p.activeApproval ? (
                <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: 12, color: "var(--text-dim)" }}>
                  Code issued by {p.activeApproval.approverName}, expires {fmt(p.activeApproval.expiresAt)}.
                  <button className="btn btn-danger" style={{ fontSize: 10 }} onClick={() => revoke(p.activeApproval.id)}>Revoke</button>
                </div>
              ) : (
                <>
                  <div style={{ display: "flex", gap: 10, alignItems: "flex-start", marginBottom: 10 }}>
                    <input type="checkbox" id={`c-${p.id}`} checked={!!f.confirmed} onChange={e => set(p.id, "confirmed", e.target.checked)}
                      style={{ accentColor: "var(--gold)", width: 16, height: 16, marginTop: 2 }} />
                    <label htmlFor={`c-${p.id}`} style={{ fontSize: 12, color: "var(--text-dim)" }}>
                      I confirmed this is {p.userName}, outside the app, and that they're the one asking.
                    </label>
                  </div>
                  <div className="two-col" style={{ gap: 10 }}>
                    <div className="field" style={{ marginBottom: 8 }}>
                      <label className="label">How</label>
                      <select className="input" value={f.method || ""} onChange={e => set(p.id, "method", e.target.value)}>
                        <option value="">Choose…</option>
                        <option value="in person">In person</option>
                        <option value="phone call to known number">Phone call to a number on file</option>
                        <option value="video call">Video call</option>
                      </select>
                    </div>
                    <div className="field" style={{ marginBottom: 8 }}>
                      <label className="label">Reason</label>
                      <input className="input" value={f.reason || ""} maxLength={500} onChange={e => set(p.id, "reason", e.target.value)} placeholder="e.g. Not getting the email code" />
                    </div>
                  </div>
                  <button className="btn btn-gold" disabled={!f.confirmed || !f.method || (f.reason || "").trim().length < 5} onClick={() => approve(p)}>
                    Issue one-time code
                  </button>
                </>
              )}
            </div>
          </div>
        );
      })}

      <div className="label" style={{ marginTop: 24 }}>Recent approvals (audit)</div>
      {data.recent.length === 0 ? <div style={{ fontSize: 12, color: "var(--text-muted)" }}>None yet.</div> : (
        <div style={{ fontSize: 11, color: "var(--text-dim)" }}>
          {data.recent.map(a => (
            <div key={a.id} style={{ padding: "8px 0", borderBottom: "1px solid var(--border)", display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
              <span><strong style={{ color: "var(--text)" }}>{a.approverName}</strong> → {a.userName} · {a.identityMethod || "—"} · “{a.reason}”</span>
              <span style={{ color: "var(--text-muted)" }}>
                {fmt(a.createdAt)} · {a.usedAt ? `used ${fmt(a.usedAt)}` : a.revokedAt ? "revoked" : Date.parse(a.expiresAt) < Date.now() ? "expired" : "active"}
                {!a.usedAt && !a.revokedAt && Date.parse(a.expiresAt) > Date.now() && (
                  <button className="btn btn-ghost" style={{ fontSize: 10, color: "var(--danger)" }} onClick={() => revoke(a.id)}>Revoke</button>
                )}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
