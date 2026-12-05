import { useState, useEffect } from "react";
import PulseManager from "./components/PulseManager.jsx";
import AgendaBuilder from "./components/AgendaBuilder.jsx";
import GoalsTracker from "./components/GoalsTracker.jsx";
import UserProfile from "./components/UserProfile.jsx";
import UserManager from "./components/UserManager.jsx";
import Login from "./components/Login.jsx";
import MissionPlan from "./components/MissionPlan.jsx";
import BishopricAgendaBuilder from "./components/BishopricAgendaBuilder.jsx";
import SacramentProgram from "./components/SacramentProgram.jsx";
import WardCalendar from "./components/WardCalendar.jsx";
import PrayerList from "./components/PrayerList.jsx";
import MemberCallings from "./components/MemberCallings.jsx";

const API = import.meta.env.VITE_API_URL || "";

const BISHOPRIC_ORGS = new Set(["bishopric", "exec_secretary", "ward_clerk"]);
const COUNCIL_ORGS   = new Set(["bishopric", "exec_secretary", "ward_clerk", "relief_society", "elders_quorum", "young_women", "primary", "sunday_school", "ward_mission"]);

// Tab access is determined by orgKey. adminOnly tabs require role=admin.
const TOP_NAV = [
  { id: "wardcouncil", label: "Ward Council",  icon: "◈", councilOnly: true },
  { id: "mission",    label: "Mission Plan",  icon: "✦", councilOnly: true },
  { id: "bishopric",  label: "Bishopric",     icon: "◉", bishopricOnly: true },
  { id: "calendar",   label: "Ward Calendar", icon: "◎" },
  { id: "users",      label: "Users",         icon: "◇", adminOnly: true },
];

const SUBTABS = {
  wardcouncil: [
    { id: "pulse", label: "Weekly Pulse" },
    { id: "agenda", label: "Agenda Builder" },
    { id: "goals", label: "Goals & Collaboration" },
    { id: "wardcouncil-notebook", label: "Notebook" },
  ],
  bishopric: [
    { id: "bishopric-agenda", label: "Agenda Builder" },
    { id: "sacrament-program", label: "Sacrament Program" },
    { id: "prayer-list", label: "Prayer List" },
    { id: "member-callings", label: "Member Callings" },
    { id: "bishopric-notebook", label: "Notebook" },
  ],
};

export default function App() {
  const [topTab, setTopTab] = useState("wardcouncil");
  const [subTab, setSubTab] = useState("pulse");
  const [week, setWeek] = useState(null);
  const [user, setUser] = useState(null);
  // Directory-upload reminder for the prayer-list owner only (see /api/prayer-reminder).
  const [prayerReminder, setPrayerReminder] = useState(null);
  // People sustained 2+ weeks ago and not yet set apart (red dot on Member Callings).
  const [callingsOverdue, setCallingsOverdue] = useState(0);
  const [authChecked, setAuthChecked] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [lightMode, setLightMode] = useState(() => localStorage.getItem("lightMode") === "1");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [oneNoteUrl, setOneNoteUrl] = useState(() => localStorage.getItem("bishopric_onenote_url") || "");
  const [editingOneNote, setEditingOneNote] = useState(false);
  const [oneNoteDraft, setOneNoteDraft] = useState("");
  const [wcOneNoteUrl, setWcOneNoteUrl] = useState(() => localStorage.getItem("wardcouncil_onenote_url") || "");
  const [editingWcOneNote, setEditingWcOneNote] = useState(false);
  const [wcOneNoteDraft, setWcOneNoteDraft] = useState("");

  useEffect(() => {
    const saved = localStorage.getItem("wc_user");
    if (saved) {
      try {
        const u = JSON.parse(saved);
        if (u.stayLoggedIn) {
          setUser(u);
          if (u.lightMode) setLightMode(u.lightMode === true);
        }
      } catch {}
    }
    setAuthChecked(true);
  }, []);

  useEffect(() => {
    if (user) fetch(`${API}/api/week`).then(r => r.json()).then(d => setWeek(d.week)).catch(() => {});
  }, [user]);

  const checkPrayerReminder = () => {
    if (!user) { setPrayerReminder(null); return; }
    fetch(`${API}/api/prayer-reminder`, { headers: { "x-user-id": user.id } })
      .then(r => r.json()).then(d => setPrayerReminder(d && d.show ? d : null)).catch(() => {});
  };
  useEffect(() => { checkPrayerReminder(); }, [user]);

  useEffect(() => {
    if (!user) { setCallingsOverdue(0); return; }
    fetch(`${API}/api/member-callings/alerts`, { headers: { "x-user-id": user.id } })
      .then(r => r.json()).then(d => setCallingsOverdue(d?.overdue || 0)).catch(() => {});
  }, [user]);

  // Sync associated notebook URLs from the server so they're consistent
  // across devices/browsers, not just the one that saved them. If the
  // server has nothing yet but this browser does (from before this was
  // server-backed), push the local value up so it isn't lost.
  useEffect(() => {
    if (!user) return;
    const syncNotebookUrl = (key, setter) => {
      fetch(`${API}/api/config/${key}`).then(r => r.json()).then(data => {
        if (data?.value) {
          setter(data.value);
          localStorage.setItem(key, data.value);
        } else {
          const local = localStorage.getItem(key);
          if (local) {
            setter(local);
            fetch(`${API}/api/config/${key}`, {
              method: "PUT", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ value: local }),
            }).catch(() => {});
          }
        }
      }).catch(() => {});
    };
    syncNotebookUrl("bishopric_onenote_url", setOneNoteUrl);
    syncNotebookUrl("wardcouncil_onenote_url", setWcOneNoteUrl);
  }, [user]);

  // If the currently-selected top tab isn't visible to this user (e.g. a
  // non-council user landed on the "wardcouncil" default), fall back to the
  // first tab they can see. Declared here, above the early returns, to satisfy
  // the rules of hooks.
  useEffect(() => {
    if (!user) return;
    const visible = TOP_NAV.filter(n => {
      if (n.bishopricOnly && !BISHOPRIC_ORGS.has(user.orgKey) && user.role !== "admin") return false;
      if (n.councilOnly   && !COUNCIL_ORGS.has(user.orgKey)   && user.role !== "admin") return false;
      if (n.adminOnly     && user.role !== "admin") return false;
      return true;
    });
    if (!visible.find(n => n.id === topTab) && visible.length > 0) {
      const next = visible[0];
      setTopTab(next.id);
      const subs = SUBTABS[next.id];
      if (subs) setSubTab(subs[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const handleLogin = (u, stay) => {
    const userData = { ...u, stayLoggedIn: stay };
    setUser(userData);
    if (stay) localStorage.setItem("wc_user", JSON.stringify(userData));
    else localStorage.removeItem("wc_user");
  };

  const handleLogout = () => {
    localStorage.removeItem("wc_user");
    setUser(null);
  };

  const handleToggleLightMode = () => {
    const next = !lightMode;
    setLightMode(next);
    localStorage.setItem("lightMode", next ? "1" : "0");
    if (user) {
      fetch(`${API}/api/users/${user.id}`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lightMode: next }),
      }).catch(() => {});
    }
  };

  const handleUpdateUser = (updated) => {
    const merged = { ...updated, stayLoggedIn: user.stayLoggedIn };
    setUser(merged);
    if (merged.stayLoggedIn) localStorage.setItem("wc_user", JSON.stringify(merged));
    if (updated.lightMode !== undefined) setLightMode(updated.lightMode);
  };

  const canSeeBishopric = (u) => {
    if (!u) return false;
    if (u.role === "admin") return true;
    return BISHOPRIC_ORGS.has(u.orgKey);
  };

  const canSeeWardCouncil = (u) => {
    if (!u) return false;
    if (u.role === "admin") return true;
    return COUNCIL_ORGS.has(u.orgKey);
  };

  const handleTopTab = (id) => {
    setTopTab(id);
    const subs = SUBTABS[id];
    if (subs) setSubTab(subs[0].id);
    setMobileMenuOpen(false);
  };

  const lm = lightMode;

  if (!authChecked) return null;
  if (!user) return (
    <>
      <style>{getStyles(false)}</style>
      <Login api={API} onLogin={handleLogin} />
    </>
  );

  const visibleTopNav = TOP_NAV.filter(n => {
    if (n.bishopricOnly && !canSeeBishopric(user)) return false;
    if (n.councilOnly   && !canSeeWardCouncil(user)) return false;
    if (n.adminOnly     && user.role !== "admin")    return false;
    return true;
  });
  const currentSubtabs = SUBTABS[topTab] || [];

  return (
    <>
      <style>{getStyles(lm)}</style>

      {showProfile && (
        <UserProfile
          api={API} user={user}
          onUpdate={handleUpdateUser}
          onClose={() => setShowProfile(false)}
          lightMode={lightMode}
          onToggleLightMode={handleToggleLightMode}
        />
      )}

      <div className="app">
        <header className="header">
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {/* Hamburger — mobile only */}
            <button
              className="btn btn-ghost hamburger-btn"
              onClick={() => setMobileMenuOpen(o => !o)}
              aria-label="Menu"
              style={{ fontSize: 18, padding: "4px 8px" }}
            >
              {mobileMenuOpen ? "✕" : "☰"}
            </button>
            <span className="header-title">
              Placid Rose Leadership
              <span>Executive Dashboard</span>
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <div className="header-week hide-mobile">{week ? `Current: ${week}` : "Loading..."}</div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <button onClick={() => setShowProfile(true)} style={{
                width: 32, height: 32, borderRadius: "50%",
                background: "rgba(255,255,255,0.15)", border: "1px solid rgba(255,232,190,0.4)",
                cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center",
                fontFamily: "var(--font-display)", fontSize: 14, color: "var(--header-title)",
              }} title="My Profile">
                {(user.firstName?.[0] || user.email?.[0] || "?").toUpperCase()}
              </button>
              <button className="btn btn-ghost hide-mobile" style={{ fontSize: 10, padding: "4px 10px" }} onClick={handleLogout}>
                Sign Out
              </button>
            </div>
          </div>
        </header>

        {/* Mobile slide-down menu */}
        {mobileMenuOpen && (
          <div className="mobile-menu">
            <div className="label" style={{ padding: "8px 16px 4px" }}>Navigation</div>
            {visibleTopNav.map(n => (
              <button key={n.id}
                className={`mobile-menu-btn${topTab === n.id ? " active" : ""}`}
                onClick={() => handleTopTab(n.id)}>
                <span>{n.icon}</span> {n.label}
              </button>
            ))}
            <div style={{ borderTop: "1px solid var(--border)", margin: "8px 0" }} />
            {week && <div style={{ padding: "4px 16px 8px", fontSize: 11, color: "var(--text-muted)" }}>Week: {week}</div>}
            {user.role === "admin" && (
              <button className="mobile-menu-btn" onClick={() => { handleTopTab("users"); setMobileMenuOpen(false); }}>
                ◇ User Management
              </button>
            )}
            <button className="mobile-menu-btn" onClick={() => { handleLogout(); setMobileMenuOpen(false); }}>
              ⎋ Sign Out
            </button>
          </div>
        )}

        <>
            {/* Top nav */}
            <nav className="nav">
              {visibleTopNav.map(n => (
                <button key={n.id}
                  className={`nav-btn${topTab === n.id ? " active" : ""}`}
                  onClick={() => handleTopTab(n.id)}>
                  <span className="nav-icon">{n.icon}</span>
                  {n.label}
                  {n.id === "bishopric" && callingsOverdue > 0 && (
                    <span className="alert-dot" title={`${callingsOverdue} not set apart after 2 weeks`}>{callingsOverdue}</span>
                  )}
                </button>
              ))}
            </nav>

            {/* Sub nav */}
            {currentSubtabs.length > 0 && (
              <div className="subnav">
                {currentSubtabs.map(s => (
                  <button key={s.id}
                    className={`subnav-btn${subTab === s.id ? " active" : ""}`}
                    onClick={() => setSubTab(s.id)}>
                    {s.label}
                    {s.id === "member-callings" && callingsOverdue > 0 && (
                      <span className="alert-dot" title={`${callingsOverdue} sustained more than 2 weeks ago and not set apart`}>{callingsOverdue}</span>
                    )}
                  </button>
                ))}
              </div>
            )}

            {prayerReminder && !(topTab === "bishopric" && subTab === "prayer-list") && (
              <div style={{
                display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap",
                padding: "8px 32px", background: "var(--gold-glow)", borderBottom: "1px solid var(--gold-dim)",
                fontSize: 12, color: "var(--text)", flexShrink: 0,
              }}>
                <span>
                  ✦ {prayerReminder.lastUploadAt
                    ? `It's been ${prayerReminder.daysSince} days since the member directory was updated for the Prayer List.`
                    : "The Prayer List needs a member directory upload."}
                </span>
                <button className="btn btn-gold" style={{ padding: "4px 12px", fontSize: 10 }}
                  onClick={() => { setTopTab("bishopric"); setSubTab("prayer-list"); }}>
                  Upload directory
                </button>
              </div>
            )}

            <main className="main">
              {/* Ward Council subtabs */}
              {topTab === "wardcouncil" && subTab === "pulse" && <PulseManager api={API} week={week} />}
              {topTab === "wardcouncil" && subTab === "agenda" && <AgendaBuilder api={API} week={week} />}
              {topTab === "wardcouncil" && subTab === "goals" && <GoalsTracker api={API} />}
              {topTab === "wardcouncil" && subTab === "wardcouncil-notebook" && (
                <div style={{ padding: 32, maxWidth: 640 }}>
                  <div style={{ fontSize: 10, letterSpacing: "0.15em", textTransform: "uppercase", color: "var(--text-muted)", fontFamily: "var(--font-mono)", marginBottom: 16 }}>
                    📓 Ward Council Notebook
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                    {editingWcOneNote ? (
                      <>
                        <input
                          className="input"
                          style={{ maxWidth: 420, fontSize: 13, padding: "8px 12px" }}
                          placeholder="Paste OneNote notebook URL…"
                          value={wcOneNoteDraft}
                          onChange={e => setWcOneNoteDraft(e.target.value)}
                          autoFocus
                        />
                        <button className="btn btn-gold" style={{ fontSize: 12, padding: "6px 14px" }}
                          onClick={() => {
                            const trimmed = wcOneNoteDraft.trim();
                            setWcOneNoteUrl(trimmed);
                            localStorage.setItem("wardcouncil_onenote_url", trimmed);
                            fetch(`${API}/api/config/wardcouncil_onenote_url`, {
                              method: "PUT", headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ value: trimmed }),
                            }).catch(() => {});
                            setEditingWcOneNote(false);
                          }}>Save</button>
                        <button className="btn btn-ghost" style={{ fontSize: 12, padding: "6px 12px" }}
                          onClick={() => setEditingWcOneNote(false)}>Cancel</button>
                      </>
                    ) : wcOneNoteUrl ? (
                      <>
                        <a
                          href={wcOneNoteUrl}
                          target="_blank"
                          rel="noreferrer"
                          style={{
                            display: "inline-flex", alignItems: "center", gap: 6,
                            fontSize: 13, color: "var(--gold)", textDecoration: "none",
                            border: "1px solid var(--gold-dim)", borderRadius: "var(--radius)",
                            padding: "8px 16px", fontFamily: "var(--font-mono)",
                            letterSpacing: "0.08em",
                          }}
                        >
                          ↗ Open Ward Council Notebook
                        </a>
                        <button className="btn btn-ghost" style={{ fontSize: 12, padding: "6px 10px", color: "var(--text-muted)" }}
                          onClick={() => { setWcOneNoteDraft(wcOneNoteUrl); setEditingWcOneNote(true); }}
                          title="Edit notebook URL">✎ Edit</button>
                      </>
                    ) : (
                      <button className="btn btn-outline" style={{ fontSize: 12, padding: "8px 16px" }}
                        onClick={() => { setWcOneNoteDraft(""); setEditingWcOneNote(true); }}>
                        + Associate Notebook
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Mission Plan */}
              {topTab === "mission" && <MissionPlan api={API} />}

              {/* Bishopric subtabs */}
              {topTab === "bishopric" && subTab === "bishopric-agenda" && <BishopricAgendaBuilder api={API} week={week} />}
              {topTab === "bishopric" && subTab === "sacrament-program" && <SacramentProgram api={API} />}
              {topTab === "bishopric" && subTab === "prayer-list" && <PrayerList api={API} user={user} onReminderChange={checkPrayerReminder} />}
              {topTab === "bishopric" && subTab === "member-callings" && <MemberCallings api={API} user={user} onAlertsChange={setCallingsOverdue} />}
              {topTab === "bishopric" && subTab === "bishopric-notebook" && (
                <div style={{ padding: 32, maxWidth: 640 }}>
                  <div style={{ fontSize: 10, letterSpacing: "0.15em", textTransform: "uppercase", color: "var(--text-muted)", fontFamily: "var(--font-mono)", marginBottom: 16 }}>
                    📓 Bishopric Notebook
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                    {editingOneNote ? (
                      <>
                        <input
                          className="input"
                          style={{ maxWidth: 420, fontSize: 13, padding: "8px 12px" }}
                          placeholder="Paste OneNote notebook URL…"
                          value={oneNoteDraft}
                          onChange={e => setOneNoteDraft(e.target.value)}
                          autoFocus
                        />
                        <button className="btn btn-gold" style={{ fontSize: 12, padding: "6px 14px" }}
                          onClick={() => {
                            const trimmed = oneNoteDraft.trim();
                            setOneNoteUrl(trimmed);
                            localStorage.setItem("bishopric_onenote_url", trimmed);
                            fetch(`${API}/api/config/bishopric_onenote_url`, {
                              method: "PUT", headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ value: trimmed }),
                            }).catch(() => {});
                            setEditingOneNote(false);
                          }}>Save</button>
                        <button className="btn btn-ghost" style={{ fontSize: 12, padding: "6px 12px" }}
                          onClick={() => setEditingOneNote(false)}>Cancel</button>
                      </>
                    ) : oneNoteUrl ? (
                      <>
                        <a
                          href={oneNoteUrl}
                          target="_blank"
                          rel="noreferrer"
                          style={{
                            display: "inline-flex", alignItems: "center", gap: 6,
                            fontSize: 13, color: "var(--gold)", textDecoration: "none",
                            border: "1px solid var(--gold-dim)", borderRadius: "var(--radius)",
                            padding: "8px 16px", fontFamily: "var(--font-mono)",
                            letterSpacing: "0.08em",
                          }}
                        >
                          ↗ Open Bishopric Notebook
                        </a>
                        <button className="btn btn-ghost" style={{ fontSize: 12, padding: "6px 10px", color: "var(--text-muted)" }}
                          onClick={() => { setOneNoteDraft(oneNoteUrl); setEditingOneNote(true); }}
                          title="Edit notebook URL">✎ Edit</button>
                      </>
                    ) : (
                      <button className="btn btn-outline" style={{ fontSize: 12, padding: "8px 16px" }}
                        onClick={() => { setOneNoteDraft(""); setEditingOneNote(true); }}>
                        + Associate Notebook
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Ward Calendar */}
              {topTab === "calendar" && <WardCalendar api={API} />}

              {/* Users tab — admin only */}
              {topTab === "users" && user.role === "admin" && (
                <div className="scroll" style={{ flex: 1, padding: 0 }}>
                  <UserManager api={API} currentUser={user} />
                </div>
              )}
            </main>
          </>

        {/* Bottom nav — mobile only */}
        <nav className="bottom-nav">
            {visibleTopNav.map(n => (
              <button key={n.id}
                className={`bottom-nav-btn${topTab === n.id ? " active" : ""}`}
                onClick={() => handleTopTab(n.id)}>
                <span className="bottom-nav-icon">{n.icon}</span>
                <span className="bottom-nav-label">{n.label}</span>
              </button>
            ))}
          </nav>
      </div>
    </>
  );
}

function getStyles(lm) {
  return `
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

    :root {
      --bg: ${lm ? "#EEF4FB" : "#0D1827"};
      --surface: ${lm ? "#FFFFFF" : "#112030"};
      --surface2: ${lm ? "#E6F0FA" : "#0F1C2E"};
      --surface3: ${lm ? "#D8E8F5" : "#0A1520"};
      --border: ${lm ? "#C8DCF0" : "#1E3550"};
      --border2: ${lm ? "#A8C4E0" : "#2A4060"};
      --gold: ${lm ? "#B89A20" : "#F7DD7D"};
      --gold-dim: ${lm ? "#C8AA30" : "#C4A840"};
      --gold-glow: ${lm ? "rgba(184,154,32,0.12)" : "rgba(247,221,125,0.12)"};
      --text: ${lm ? "#1A2940" : "#C8DCF0"};
      --text-dim: ${lm ? "#2E4A6A" : "#8AADD0"};
      --text-muted: ${lm ? "#5A7A9A" : "#3A5F80"};
      --header-bg: ${lm ? "#427AB5" : "#1A2942"};
      --nav-bg: ${lm ? "#3A6BA8" : "#162236"};
      --nav-text-active: ${lm ? "#F7DD7D" : "#F7DD7D"};
      --nav-text-inactive: ${lm ? "rgba(255,232,190,0.65)" : "rgba(166,196,230,0.45)"};
      --header-title: #F7DD7D;
      --header-subtitle: ${lm ? "rgba(255,232,190,0.7)" : "rgba(255,232,190,0.5)"};
      --rs: #7C9E87; --eq: #5B7FA6; --yw: #A07CB5;
      --primary-color: #C97B5A; --ss: #6B9E9E; --wm: #9E7B6B;
      --success: #4A7A5E; --warning: ${lm ? "#B89A20" : "#F7DD7D"}; --danger: #A05A5A;
      --font-display: 'Cormorant Garamond', serif;
      --font-mono: 'JetBrains Mono', monospace;
      --radius: 4px; --radius-lg: 8px;
    }

    html, body, #root { height: 100%; background: var(--bg); color: var(--text); font-family: var(--font-mono); font-size: 13px; line-height: 1.6; -webkit-font-smoothing: antialiased; }

    .app { display: flex; flex-direction: column; height: 100vh; overflow: hidden; }

    .header { display: flex; align-items: center; justify-content: space-between; padding: 0 32px; height: 60px; border-bottom: 1px solid var(--border); background: var(--header-bg); flex-shrink: 0; position: relative; }
    .header::after { content: ''; position: absolute; bottom: 0; left: 0; right: 0; height: 1px; background: linear-gradient(90deg, transparent, var(--gold-dim), transparent); }
    .header-title { font-family: var(--font-display); font-size: 20px; font-weight: 400; letter-spacing: 0.15em; color: var(--header-title); text-transform: uppercase; }
    .header-title span { color: var(--header-subtitle); font-size: 11px; font-family: var(--font-mono); font-weight: 400; letter-spacing: 0.2em; margin-left: 16px; text-transform: uppercase; }
    .header-week { font-size: 11px; color: var(--header-subtitle); letter-spacing: 0.15em; font-weight: 400; }

    .nav { display: flex; gap: 2px; padding: 12px 32px 0; border-bottom: 1px solid var(--border); background: var(--nav-bg); flex-shrink: 0; }
    .nav-btn { display: flex; align-items: center; gap: 8px; padding: 8px 20px; background: none; border: none; border-bottom: 2px solid transparent; color: var(--nav-text-inactive); font-family: var(--font-mono); font-size: 11px; letter-spacing: 0.15em; text-transform: uppercase; cursor: pointer; transition: all 0.15s; margin-bottom: -1px; }
    .nav-btn:hover { color: rgba(255,232,190,0.85); }
    .nav-btn.active { color: var(--nav-text-active); border-bottom-color: var(--nav-text-active); }
    .nav-icon { font-size: 14px; }

    .subnav { display: flex; gap: 2px; padding: 0 32px; border-bottom: 1px solid var(--border); background: var(--surface2); flex-shrink: 0; }
    .subnav-btn { padding: 6px 16px; background: none; border: none; border-bottom: 2px solid transparent; color: var(--text-muted); font-family: var(--font-mono); font-size: 10px; letter-spacing: 0.15em; text-transform: uppercase; cursor: pointer; transition: all 0.15s; margin-bottom: -1px; }
    .subnav-btn:hover { color: var(--text-dim); }
    .subnav-btn.active { color: var(--text-dim); border-bottom-color: var(--gold); }
    .alert-dot { display: inline-flex; align-items: center; justify-content: center; min-width: 16px; height: 16px; padding: 0 4px; margin-left: 6px; border-radius: 8px; background: #D64545; color: #fff; font-size: 9px; font-weight: 600; letter-spacing: 0; vertical-align: middle; }

    .main { flex: 1; overflow: hidden; display: flex; flex-direction: column; }

    .panel { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg); overflow: hidden; }
    .panel-header { padding: 14px 20px; border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; background: var(--surface2); }
    .panel-title { font-family: var(--font-display); font-size: 16px; font-weight: 400; letter-spacing: 0.1em; color: var(--text); }
    .panel-body { padding: 20px; }

    .btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 16px; border-radius: var(--radius); font-family: var(--font-mono); font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase; cursor: pointer; transition: all 0.15s; border: 1px solid transparent; font-weight: 500; }
    .btn-gold { background: var(--gold); color: ${lm ? "#1A2940" : "#1A2942"}; border-color: var(--gold); }
    .btn-gold:hover { filter: brightness(1.1); }
    .btn-outline { background: transparent; color: var(--text-dim); border-color: var(--border2); }
    .btn-outline:hover { border-color: var(--gold-dim); color: var(--gold); }
    .btn-ghost { background: transparent; color: var(--text-muted); border-color: transparent; }
    .btn-ghost:hover { color: var(--text-dim); background: var(--surface3); }
    .btn-danger { background: transparent; color: var(--danger); border-color: var(--danger); }
    .btn-danger:hover { background: rgba(160,90,90,0.1); }
    .btn:disabled { opacity: 0.4; cursor: not-allowed; }

    .badge { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 2px; font-size: 10px; letter-spacing: 0.1em; text-transform: uppercase; font-weight: 500; }

    .input { background: var(--surface3); border: 1px solid var(--border); border-radius: var(--radius); color: var(--text); font-family: var(--font-mono); font-size: 12px; padding: 8px 12px; outline: none; transition: border-color 0.15s; width: 100%; }
    .input:focus { border-color: var(--gold-dim); }
    .input::placeholder { color: var(--text-muted); }
    textarea.input { resize: vertical; min-height: 80px; }
    select.input { cursor: pointer; appearance: none; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M0 0l5 6 5-6z' fill='%236B6760'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-position: right 10px center; padding-right: 28px; }

    .label { font-size: 10px; letter-spacing: 0.15em; text-transform: uppercase; color: var(--text-muted); display: block; margin-bottom: 6px; font-weight: 500; }
    .field { margin-bottom: 16px; }
    .divider { border: none; border-top: 1px solid var(--border); margin: 16px 0; }

    .empty-state { text-align: center; padding: 48px 24px; color: var(--text-muted); }
    .empty-state-icon { font-size: 32px; display: block; margin-bottom: 12px; opacity: 0.4; }
    .empty-state-text { font-size: 12px; letter-spacing: 0.1em; color: var(--text-muted); }

    .tag { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 2px; font-size: 10px; letter-spacing: 0.08em; margin-right: 4px; margin-bottom: 4px; border: 1px solid; opacity: 0.85; }

    .spinner { display: inline-block; width: 12px; height: 12px; border: 2px solid transparent; border-top-color: currentColor; border-radius: 50%; animation: spin 0.6s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }

    .toast { position: fixed; bottom: 24px; right: 24px; background: var(--surface2); border: 1px solid var(--gold-dim); border-radius: var(--radius); padding: 12px 20px; font-size: 12px; color: var(--text); z-index: 1000; animation: slideIn 0.2s ease; }
    @keyframes slideIn { from { transform: translateY(8px); opacity: 0; } to { transform: translateY(0); opacity: 1; } }

    .scroll { overflow-y: auto; }
    .scroll::-webkit-scrollbar { width: 4px; }
    .scroll::-webkit-scrollbar-track { background: transparent; }
    .scroll::-webkit-scrollbar-thumb { background: var(--border2); border-radius: 2px; }

    .two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
    .three-col { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 16px; }

    @media (max-width: 900px) {
      .two-col, .three-col { grid-template-columns: 1fr; }
      .header, .nav, .subnav { padding-left: 16px; padding-right: 16px; }
    }

    /* ── MOBILE STYLES (≤768px) ─────────────────────────────────────────── */
    @media (max-width: 768px) {

      /* Prevent iOS Safari from auto-zooming the page when a form field is
         focused — it only zooms if the field's font-size is under 16px, and
         several fields in the app use smaller sizes for density. Forcing
         16px here (visually only on mobile) avoids the zoom entirely, which
         also avoids the awkward pan-around-to-see-the-field behavior that
         follows it. */
      input.input, textarea.input, select.input { font-size: 16px !important; }

      /* Hamburger shows, desktop nav hides */
      .hamburger-btn { display: inline-flex !important; }
      .nav { display: none !important; }

      /* Header compact */
      .header { padding: 0 12px; height: 52px; }
      .header-title { font-size: 14px; letter-spacing: 0.08em; }
      .header-title span { display: none; }
      .hide-mobile { display: none !important; }

      /* Mobile slide-down menu */
      .mobile-menu {
        position: fixed; top: 52px; left: 0; right: 0; z-index: 200;
        background: var(--nav-bg); border-bottom: 1px solid var(--border);
        box-shadow: 0 8px 24px rgba(0,0,0,0.3);
      }
      .mobile-menu-btn {
        display: flex; align-items: center; gap: 12; width: 100%;
        padding: 14px 20px; background: none; border: none;
        border-bottom: 1px solid rgba(255,255,255,0.08);
        color: var(--nav-text-inactive); font-family: var(--font-mono);
        font-size: 12px; letter-spacing: 0.1em; text-transform: uppercase;
        cursor: pointer; text-align: left;
      }
      .mobile-menu-btn.active { color: var(--nav-text-active); background: rgba(0,0,0,0.15); }
      .mobile-menu-btn:last-child { border-bottom: none; }

      /* Subnav scrolls horizontally */
      .subnav { padding: 0 8px; overflow-x: auto; white-space: nowrap; -webkit-overflow-scrolling: touch; }
      .subnav::-webkit-scrollbar { display: none; }
      .subnav-btn { padding: 8px 12px; font-size: 10px; }

      /* OneNote banner wraps */
      .onenote-banner { flex-wrap: wrap; padding: 8px 12px !important; gap: 8px !important; }
      .onenote-banner input { max-width: 100% !important; }

      /* Main content gets bottom padding for bottom nav */
      .main { padding-bottom: 60px; }

      /* Bottom nav */
      .bottom-nav {
        display: flex !important;
        position: fixed; bottom: 0; left: 0; right: 0; z-index: 100;
        background: var(--nav-bg); border-top: 1px solid var(--border);
        height: 60px;
      }
      .bottom-nav-btn {
        flex: 1; display: flex; flex-direction: column;
        align-items: center; justify-content: center; gap: 3px;
        background: none; border: none; cursor: pointer;
        color: var(--nav-text-inactive); padding: 4px 0;
        font-family: var(--font-mono); transition: color 0.15s;
      }
      .bottom-nav-btn.active { color: var(--nav-text-active); }
      .bottom-nav-icon { font-size: 16px; line-height: 1; }
      .bottom-nav-label { font-size: 9px; letter-spacing: 0.08em; text-transform: uppercase; }

      /* Two/three col grids collapse */
      .two-col, .three-col { grid-template-columns: 1fr !important; }

      /* Sidebar panels become full-width drawers */
      .sidebar-drawer {
        width: 100% !important; height: auto !important;
        border-right: none !important; border-bottom: 1px solid var(--border) !important;
        max-height: 280px;
      }
      .sidebar-drawer-hidden { display: none !important; }

      /* Split layouts stack vertically */
      .split-layout {
        flex-direction: column !important;
        overflow: visible !important;
      }
      .split-layout > * { height: auto !important; }
      .split-right {
        flex: none !important;
        height: auto !important;
        min-height: 400px;
        overflow: visible !important;
      }
      /* Allow the main content area to scroll naturally on mobile */
      .main { overflow-y: auto !important; -webkit-overflow-scrolling: touch; }
      /* Inner scroll divs should not double-scroll on mobile */
      .split-layout .scroll { overflow: visible !important; height: auto !important; }

      /* Back button — mobile only */
      .mobile-back-btn { display: inline-flex !important; }

      /* Pulse grid */
      .pulse-grid { grid-template-columns: 1fr !important; overflow: visible !important; }
      .pulse-grid > * { height: auto !important; min-height: 200px; }

      /* Agenda action bar wraps */
      .agenda-action-bar {
        flex-wrap: wrap; gap: 8px !important;
        padding: 10px 12px !important;
      }
      .agenda-action-bar > div:first-child { width: 100%; }

      /* Panels get tighter padding */
      .panel-body { padding: 12px !important; }
      .scroll { -webkit-overflow-scrolling: touch; }

      /* Toast moves up above bottom nav */
      .toast { bottom: 72px !important; right: 12px !important; left: 12px; text-align: center; }
    }

    /* Desktop: hamburger and bottom nav hidden */
    @media (min-width: 769px) {
      .hamburger-btn { display: none !important; }
      .mobile-menu { display: none !important; }
      .bottom-nav { display: none !important; }
      .mobile-back-btn { display: none !important; }
    }
  `;
}
