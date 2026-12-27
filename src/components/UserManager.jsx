import { useState, useEffect } from "react";

function EditUserModal({ user, api, currentUser, orgs, onSave, onClose }) {
  const [form, setForm] = useState({
    firstName: user.firstName || "",
    lastName: user.lastName || "",
    email: user.email || "",
    calling: user.calling || "",
    phone: user.phone || "",
    role: user.role === "admin" ? "admin" : "user",
    orgKey: user.orgKey || "",
    gender: user.gender || "",
    canApproveVerification: user.canApproveVerification === true,
  });
  // Only saved if it's changed here; otherwise it follows the calling.
  const [inAgenda, setInAgenda] = useState(null);
  const [msg, setMsg] = useState(null);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);

  const f = (key, val) => setForm(p => ({ ...p, [key]: val }));

  const save = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const res = await fetch(`${api}/api/users/${user.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(inAgenda === null ? form : { ...form, bishopricAgenda: inAgenda }),
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      onSave();
      onClose();
    } catch (e) { setMsg("Error: " + e.message); }
    setSaving(false);
  };

  const resetPassword = async () => {
    if (!window.confirm(`Reset password for ${user.firstName}? They'll be signed out everywhere and will need an email code or your verification to set a new one.`)) return;
    setResetting(true);
    try {
      const res = await fetch(`${api}/api/users/${user.id}/reset-password`, {
        method: "POST",
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      setMsg("Password reset and signed out everywhere. They'll use \"First time signing in, or forgot your password?\" to set a new one.");
    } catch (e) { setMsg("Error: " + e.message); }
    setResetting(false);
  };

  const signOutEverywhere = async () => {
    try {
      const res = await fetch(`${api}/api/users/${user.id}/revoke-sessions`, { method: "POST" });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      setMsg(`Signed out of ${data.revoked} session${data.revoked === 1 ? "" : "s"}.`);
    } catch (e) { setMsg("Error: " + e.message); }
  };

  return (
    <div style={{
      position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 300,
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
            Edit — {user.firstName} {user.lastName}
          </span>
          <button className="btn btn-ghost" style={{ padding: "4px 10px" }} onClick={onClose}>✕</button>
        </div>
        <div style={{ padding: 24 }}>
          <div className="two-col" style={{ marginBottom: 14 }}>
            <div>
              <label className="label">First Name</label>
              <input className="input" value={form.firstName} onChange={e => f("firstName", e.target.value)} />
            </div>
            <div>
              <label className="label">Last Name</label>
              <input className="input" value={form.lastName} onChange={e => f("lastName", e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label className="label">Email Address</label>
            <input className="input" type="email" value={form.email} onChange={e => f("email", e.target.value)} />
          </div>
          <div className="field">
            <label className="label">Calling</label>
            <input className="input" value={form.calling} onChange={e => f("calling", e.target.value)} placeholder="e.g. Relief Society President" />
          </div>
          <div className="two-col" style={{ marginBottom: 16 }}>
            <div>
              <label className="label">Phone</label>
              <input className="input" value={form.phone} onChange={e => f("phone", e.target.value)} />
            </div>
            <div>
              <label className="label">Role</label>
              <select className="input" value={form.role} onChange={e => f("role", e.target.value)}
                disabled={user.id === currentUser.id}>
                <option value="user">User</option>
                <option value="admin">Admin</option>
              </select>
            </div>
          </div>
          <div className="field">
            <label className="label">Brother / Sister</label>
            <select className="input" value={form.gender} onChange={e => f("gender", e.target.value)}>
              <option value="">— Not set —</option>
              <option value="brother">Brother</option>
              <option value="sister">Sister</option>
            </select>
            <div style={{ fontSize: 10, color: "var(--text-muted)", marginTop: 4 }}>Used for the title shown in the app (e.g. "Sister Smith").</div>
          </div>
          <div className="field">
            <label className="label">Organization</label>
            <select className="input" value={form.orgKey || ""} onChange={e => f("orgKey", e.target.value)}>
              <option value="">— No organization —</option>
              {orgs.map(o => <option key={o.key} value={o.key}>{o.name}</option>)}
            </select>
            <div style={{ fontSize: 10, color: "var(--text-muted)", marginTop: 4 }}>
              Determines access. Bishopric, Executive Secretary, and Ward Clerk can open Bishopric; every council organization can open Ward Council. Calendars follow the calling.
            </div>
          </div>
          <div style={{ display: "flex", gap: 10, alignItems: "flex-start", marginBottom: 16 }}>
            <input type="checkbox" id="bishopric-agenda" checked={inAgenda ?? user.inBishopricAgenda === true}
              onChange={e => setInAgenda(e.target.checked)}
              style={{ accentColor: "var(--gold)", width: 14, height: 14, marginTop: 2 }} />
            <label htmlFor="bishopric-agenda" style={{ fontSize: 12, color: "var(--text-dim)" }}>
              Include in weekly bishopric meeting agendas (prayers and spiritual thought). Uncheck for anyone who only comes when invited.
            </label>
          </div>
          {form.role === "admin" && form.orgKey !== "exec_secretary" && (
            <div style={{ display: "flex", gap: 10, alignItems: "flex-start", marginBottom: 16 }}>
              <input type="checkbox" id="approver" checked={form.canApproveVerification}
                onChange={e => f("canApproveVerification", e.target.checked)}
                style={{ accentColor: "var(--gold)", width: 14, height: 14, marginTop: 2 }} />
              <label htmlFor="approver" style={{ fontSize: 12, color: "var(--text-dim)" }}>
                Backup sign-in verification approver (the Executive Secretary always is one). Useful so someone can verify the Executive Secretary.
              </label>
            </div>
          )}
          {msg && (
            <div style={{ fontSize: 11, marginBottom: 14, color: msg.startsWith("Error") ? "var(--danger)" : "var(--success)" }}>{msg}</div>
          )}
          <div style={{ display: "flex", gap: 8, justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start" }}>
              <button className="btn btn-ghost" style={{ fontSize: 10, color: "var(--text-muted)" }}
                onClick={resetPassword} disabled={resetting}>
                {resetting ? "Resetting..." : "↺ Reset Password"}
              </button>
              <button className="btn btn-ghost" style={{ fontSize: 10, color: "var(--text-muted)" }} onClick={signOutEverywhere}>
                ⎋ Sign out everywhere
              </button>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button className="btn btn-outline" onClick={onClose}>Cancel</button>
              <button className="btn btn-gold" onClick={save} disabled={saving}>
                {saving ? <><span className="spinner" /> Saving...</> : "Save Changes"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// The block schedule (and Sacrament Meeting's start time with it) changes
// from time to time — e.g. 9:00am this year, 11:00am next — so it's kept
// here as a per-year setting rather than hardcoded. GroupMe updates sent on
// a Sunday are applied to that day's program only until 30 minutes before
// this start time; after that (or on any other day), they're applied to
// the upcoming Sunday instead. See getSacramentMeetingStartTime in
// server.js for how this is resolved.
function SacramentTimeSettings({ api, currentUser }) {
  const [schedule, setSchedule] = useState({});
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [time, setTime] = useState("09:00");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);

  const load = () => {
    fetch(`${api}/api/config/sacramentMeetingSchedule`, {})
      .then(r => r.json())
      .then(data => {
        let parsed = {};
        try { parsed = data.value ? JSON.parse(data.value) : {}; } catch { parsed = {}; }
        setSchedule(parsed && typeof parsed === "object" ? parsed : {});
        setLoading(false);
      })
      .catch(() => setLoading(false));
  };

  useEffect(() => { load(); }, []);

  const persist = async (next) => {
    const res = await fetch(`${api}/api/config/sacramentMeetingSchedule`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ value: JSON.stringify(next) }),
    });
    const data = await res.json();
    if (data.error) throw new Error(data.error);
    setSchedule(next);
  };

  const save = async () => {
    if (!/^\d{4}$/.test(year)) return setMsg("Error: enter a 4-digit year");
    if (!/^\d{1,2}:\d{2}$/.test(time)) return setMsg("Error: enter a start time");
    setSaving(true);
    setMsg(null);
    try {
      await persist({ ...schedule, [year]: time });
      setMsg(`Saved — Sacrament Meeting starts at ${time} for ${year} onward`);
      setTimeout(() => setMsg(null), 4000);
    } catch (e) { setMsg("Error: " + e.message); }
    setSaving(false);
  };

  const removeYear = async (y) => {
    if (!window.confirm(`Remove the ${y} start time? From then on, ${y} will fall back to the most recent earlier year's setting.`)) return;
    const next = { ...schedule };
    delete next[y];
    try { await persist(next); } catch (e) { setMsg("Error: " + e.message); }
  };

  const years = Object.keys(schedule).sort();

  return (
    <div style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: "var(--radius-lg)", padding: 20, marginBottom: 24 }}>
      <div style={{ fontFamily: "var(--font-display)", fontSize: 15, color: "var(--text)", marginBottom: 6 }}>Sacrament Meeting Start Time</div>
      <div style={{ fontSize: 11, color: "var(--text-dim)", marginBottom: 14 }}>
        GroupMe updates sent on a Sunday are applied to that day's Sacrament Program until 30 minutes before this start time; after that (or on the block-schedule's off Sundays, like Stake or General Conference — route those manually), they're applied to the following Sunday instead. Set a new year here whenever the schedule changes; an unconfigured year keeps using the most recent earlier year's time.
      </div>
      {loading ? (
        <div style={{ color: "var(--text-dim)", fontSize: 12 }}>Loading...</div>
      ) : (
        <>
          {years.length > 0 && (
            <div style={{ marginBottom: 14 }}>
              {years.map(y => (
                <div key={y} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12, color: "var(--text)", marginBottom: 6 }}>
                  <span style={{ fontFamily: "var(--font-mono)", color: "var(--gold)", width: 50 }}>{y}</span>
                  <span style={{ fontFamily: "var(--font-mono)" }}>{schedule[y]}</span>
                  <button className="btn btn-ghost" style={{ fontSize: 10, padding: "2px 8px", marginLeft: "auto", color: "var(--danger)" }}
                    onClick={() => removeYear(y)}>
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="two-col" style={{ marginBottom: 12 }}>
            <div>
              <label className="label">Year</label>
              <input className="input" value={year} onChange={e => setYear(e.target.value)} placeholder="2026" />
            </div>
            <div>
              <label className="label">Start Time</label>
              <input className="input" type="time" value={time} onChange={e => setTime(e.target.value)} />
            </div>
          </div>
          {msg && <div style={{ fontSize: 11, color: msg.startsWith("Error") ? "var(--danger)" : "var(--success)", marginBottom: 10 }}>{msg}</div>}
          <button className="btn btn-gold" onClick={save} disabled={saving}>
            {saving ? <><span className="spinner" /> Saving...</> : "Save"}
          </button>
        </>
      )}
    </div>
  );
}

export default function UserManager({ api, currentUser, readOnly = false }) {
  const [users, setUsers] = useState([]);
  const [orgs, setOrgs] = useState([]);
  const [form, setForm] = useState({
    firstName: "", lastName: "", email: "", calling: "",
    phone: "", role: "user", orgKey: "", gender: "",
  });
  const [msg, setMsg] = useState(null);
  const [loading, setLoading] = useState(true);
  const [editingUser, setEditingUser] = useState(null);

  const load = () => {
    fetch(`${api}/api/users`, {})
      .then(r => r.json()).then(data => { setUsers(data); setLoading(false); }).catch(() => setLoading(false));
  };

  useEffect(() => {
    load();
    if (!readOnly) fetch(`${api}/api/orgs`, {})
      .then(r => r.json()).then(data => { if (Array.isArray(data)) setOrgs(data); })
      .catch(() => {});
  }, []);

  const add = async () => {
    if (!form.email || !form.firstName) return setMsg("First name and email are required");
    try {
      const res = await fetch(`${api}/api/users`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error);
      setForm({ firstName: "", lastName: "", email: "", calling: "", phone: "", role: "user", orgKey: "", gender: "" });
      setMsg("User added. They choose \"First time signing in\" and need an email code or your verification.");
      setTimeout(() => setMsg(null), 3000);
      load();
    } catch (e) { setMsg("Error: " + e.message); }
  };

  const remove = async (id) => {
    if (id === currentUser.id) return setMsg("You cannot remove yourself");
    if (!window.confirm("Remove this user? They will no longer be able to log in.")) return;
    await fetch(`${api}/api/users/${id}`, { method: "DELETE" });
    load();
  };

  const f = (key, val) => setForm(p => ({ ...p, [key]: val }));

  return (
    <div style={{ padding: 24, maxWidth: 700 }}>
      {editingUser && (
        <EditUserModal
          user={editingUser} api={api} currentUser={currentUser} orgs={orgs}
          onSave={load} onClose={() => setEditingUser(null)}
        />
      )}
      <div style={{ fontFamily: "var(--font-display)", fontSize: 20, color: "var(--text)", marginBottom: 6 }}>{readOnly ? "Users" : "User Management"}</div>
      <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 24 }}>
        {readOnly ? "View only — an administrator makes changes here." : "Access is decided by the server from each person's organization and calling. Everyone sees the same four tabs; areas outside their calling stay locked."}
      </div>

      {!readOnly && <SecurityPanel api={api} />}

      {!readOnly && <SacramentTimeSettings api={api} currentUser={currentUser} />}
      {/* Add user form */}
      {!readOnly && <div style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: "var(--radius-lg)", padding: 20, marginBottom: 24 }}>
        <div style={{ fontFamily: "var(--font-display)", fontSize: 15, color: "var(--text)", marginBottom: 14 }}>Add New User</div>
        <div className="two-col" style={{ marginBottom: 12 }}>
          <div>
            <label className="label">First Name *</label>
            <input className="input" value={form.firstName} onChange={e => f("firstName", e.target.value)} placeholder="First name" />
          </div>
          <div>
            <label className="label">Last Name</label>
            <input className="input" value={form.lastName} onChange={e => f("lastName", e.target.value)} placeholder="Last name" />
          </div>
        </div>
        <div className="two-col" style={{ marginBottom: 12 }}>
          <div>
            <label className="label">Email Address *</label>
            <input className="input" type="email" value={form.email} onChange={e => f("email", e.target.value)} placeholder="email@example.com" />
          </div>
          <div>
            <label className="label">Calling</label>
            <input className="input" value={form.calling} onChange={e => f("calling", e.target.value)} placeholder="e.g. Relief Society President" />
          </div>
        </div>
        <div className="two-col" style={{ marginBottom: 12 }}>
          <div>
            <label className="label">Phone</label>
            <input className="input" value={form.phone} onChange={e => f("phone", e.target.value)} placeholder="+1xxxxxxxxxx" />
          </div>
          <div>
            <label className="label">Role</label>
            <select className="input" value={form.role} onChange={e => f("role", e.target.value)}>
              <option value="user">User</option>
              <option value="admin">Admin</option>
            </select>
          </div>
        </div>
        <div className="field" style={{ marginBottom: 12 }}>
          <label className="label">Brother / Sister</label>
          <select className="input" value={form.gender} onChange={e => f("gender", e.target.value)}>
            <option value="">— Not set —</option>
            <option value="brother">Brother</option>
            <option value="sister">Sister</option>
          </select>
        </div>
        <div className="field" style={{ marginBottom: 12 }}>
          <label className="label">Organization</label>
          <select className="input" value={form.orgKey || ""} onChange={e => f("orgKey", e.target.value)}>
            <option value="">— No organization —</option>
            {orgs.map(o => <option key={o.key} value={o.key}>{o.name}</option>)}
          </select>
          <div style={{ fontSize: 10, color: "var(--text-muted)", marginTop: 4 }}>
            Bishopric, Executive Secretary, and Ward Clerk orgs can open Bishopric. Assistant Executive Secretary runs Youth Interviews, sees the rest of Bishopric (except the Notebook) and Users read-only, and has no Ward Council. Every council organization can open Ward Council (including Mission Plan).
          </div>
        </div>
        {msg && <div style={{ fontSize: 11, color: msg.startsWith("Error") ? "var(--danger)" : "var(--success)", marginBottom: 10 }}>{msg}</div>}
        <button className="btn btn-gold" onClick={add}>Add User</button>
      </div>}

      {/* Users list */}
      <div style={{ fontFamily: "var(--font-display)", fontSize: 15, color: "var(--text)", marginBottom: 12 }}>
        Current Users ({users.length})
      </div>
      {loading ? (
        <div style={{ color: "var(--text-dim)", fontSize: 12 }}>Loading...</div>
      ) : users.map(u => (
        <div key={u.id} style={{
          background: "var(--surface2)", border: "1px solid var(--border)",
          borderRadius: "var(--radius)", padding: "12px 16px", marginBottom: 8,
          display: "flex", alignItems: "center", gap: 12,
        }}>
          <div style={{
            width: 36, height: 36, borderRadius: "50%",
            background: u.id === currentUser.id ? "var(--gold-dim)" : "var(--surface3)",
            display: "flex", alignItems: "center", justifyContent: "center",
            fontSize: 14, color: u.id === currentUser.id ? "var(--gold)" : "var(--text-muted)",
            flexShrink: 0, fontFamily: "var(--font-display)",
          }}>
            {(u.firstName?.[0] || u.email?.[0] || "?").toUpperCase()}
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13, color: "var(--text)", fontWeight: 500 }}>
              {u.firstName} {u.lastName}
              {u.id === currentUser.id && <span style={{ fontSize: 10, color: "var(--gold)", marginLeft: 8 }}>YOU</span>}
            </div>
            <div style={{ fontSize: 11, color: "var(--text-dim)" }}>{u.email}</div>
            {u.calling && <div style={{ fontSize: 10, color: "var(--text-muted)", marginTop: 2 }}>{u.calling}{u.title ? ` · shown as “${u.title}”` : ""}</div>}
            {!u.hasPassword && <div style={{ fontSize: 10, color: "var(--warning)", marginTop: 2 }}>No password set yet</div>}
            {u.org && (
              <div style={{ fontSize: 10, color: "var(--text-muted)", marginTop: 2 }}>
                <span style={{
                  display: "inline-block", width: 8, height: 8, borderRadius: "50%",
                  background: u.orgColor || "var(--text-muted)", marginRight: 6, verticalAlign: "middle",
                }} />
                <span style={{ verticalAlign: "middle" }}>{u.org}</span>
              </div>
            )}
            {u.phone && (
              <div style={{ fontSize: 10, color: "var(--text-muted)", marginTop: 2, fontFamily: "var(--font-mono)" }}>
                {u.phone}
              </div>
            )}
          </div>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <span style={{
              fontSize: 10, padding: "2px 8px", borderRadius: 2,
              background: u.role === "admin" ? "rgba(201,168,76,0.15)" : "var(--surface3)",
              color: u.role === "admin" ? "var(--gold)" : "var(--text-muted)",
              border: `1px solid ${u.role === "admin" ? "var(--gold-dim)" : "var(--border)"}`,
              letterSpacing: "0.1em",
            }}>
              {u.role || "user"}
            </span>
            {!readOnly && <button className="btn btn-ghost" style={{ fontSize: 10, padding: "3px 8px" }}
              onClick={() => setEditingUser(u)}>
              ✎ Edit
            </button>}
            {!readOnly && u.id !== currentUser.id && (
              <button className="btn btn-ghost" style={{ fontSize: 10, padding: "3px 8px", color: "var(--danger)" }}
                onClick={() => remove(u.id)}>
                Remove
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

// Security status and the audit log (admins only; the server enforces it).
function SecurityPanel({ api }) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState(null);
  const [log, setLog] = useState([]);
  useEffect(() => {
    fetch(`${api}/api/admin/security-status`).then(r => r.json()).then(d => !d.error && setStatus(d)).catch(() => {});
  }, [api]);
  useEffect(() => {
    if (open) fetch(`${api}/api/admin/audit?limit=200`).then(r => r.json()).then(d => Array.isArray(d) && setLog(d)).catch(() => {});
  }, [api, open]);
  if (!status) return null;
  return (
    <div style={{ background: "var(--surface2)", border: "1px solid var(--border)", borderRadius: "var(--radius-lg)", padding: 16, marginBottom: 24 }}>
      <div style={{ fontFamily: "var(--font-display)", fontSize: 15, color: "var(--text)", marginBottom: 8 }}>Security</div>
      <div style={{ fontSize: 11, color: "var(--text-dim)", lineHeight: 1.8 }}>
        Passwords on Argon2id: {status.argon2idPasswordHashes} · still on the old format (upgrade at next sign-in): {status.legacyPasswordHashes} · no password yet: {status.noPasswordYet}<br />
        Email codes: {status.emailCodes ? "on" : "off (people get a code from a verification approver instead)"} · New-device check: {status.deviceVerification ? "on" : "off"}<br />
        Verification approvers: {status.approvers.length ? status.approvers.join(", ") : "none"}
      </div>
      <button className="btn btn-ghost" style={{ fontSize: 10, marginTop: 6 }} onClick={() => setOpen(o => !o)}>
        {open ? "Hide audit log" : "Show audit log"}
      </button>
      {open && (
        <div className="scroll" style={{ maxHeight: 320, marginTop: 8, fontSize: 10, fontFamily: "var(--font-mono)" }}>
          {log.map(e => (
            <div key={e.id} style={{ padding: "5px 0", borderBottom: "1px solid var(--border)", color: e.outcome === "ok" ? "var(--text-dim)" : "var(--danger)" }}>
              {new Date(e.at).toLocaleString()} · {e.actorName || "—"} · {e.action}
              {e.details?.path ? ` ${e.details.method || ""} ${e.details.path}` : ""}
              {e.details?.reason ? ` · “${e.details.reason}”` : ""}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
