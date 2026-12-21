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
import YouthInterviews from "./components/YouthInterviews.jsx";
import HomeWorkspace, { Restricted } from "./components/HomeWorkspace.jsx";
import VerificationRequests from "./components/VerificationRequests.jsx";

const API = import.meta.env.VITE_API_URL || "";

// Everyone gets the same four tabs. Tabs are navigation only: the server
// decides what each person can read or change, and areas outside someone's
// calling show a short "not available" note.
const TOP_NAV = [
  { id: "home",        label: "Home",         icon: "⌂" },
  { id: "wardcouncil", label: "Ward Council", icon: "◈" },
  { id: "bishopric",   label: "Bishopric",    icon: "◉" },
  { id: "calendar",    label: "Calendar",     icon: "◎" },
];
const ADMIN_NAV = { id: "users", label: "Users", icon: "◇" };

const SUBTABS = {
  wardcouncil: [
    { id: "pulse", label: "Weekly Pulse" },
    { id: "agenda", label: "Agenda Builder" },
    { id: "goals", label: "Goals & Collaboration" },
    { id: "mission", label: "Mission Plan" },
    { id: "wardcouncil-notebook", label: "Notebook" },
  ],
  bishopric: [
    { id: "bishopric-agenda", label: "Agenda Builder" },
    { id: "sacrament-program", label: "Sacrament Program" },
    { id: "prayer-list", label: "Member Assignment List" },
    { id: "member-callings", label: "Member Callings" },
    { id: "youth-interviews", label: "Youth Interviews" },
    { id: "bishopric-notebook", label: "Notebook" },
  ],
};

// The Assistant Executive Secretary starts on Youth Interviews and doesn't
// get the Bishopric Notebook.
function subtabsFor(top, perms) {
  let subs = SUBTABS[top] || [];
  if (top === "bishopric") {
    if (!perms.bishopricNotebook) subs = subs.filter(s => s.id !== "bishopric-notebook");
    if (perms.assistantExec) subs = [...subs.filter(s => s.id === "youth-interviews"), ...subs.filter(s => s.id !== "youth-interviews")];
  }
  return subs;
}

export default function App() {
  const [topTab, setTopTab] = useState("home");
  const [subTab, setSubTab] = useState("pulse");
  const [usersPanel, setUsersPanel] = useState("users"); // users | verification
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

  // The server session (an HttpOnly cookie) is the only proof of sign-in.
  useEffect(() => {
    localStorage.removeItem("wc_user"); // left over from the old browser-only sign-in
    fetch(`${API}/api/auth/me`).then(async r => {
      if (r.ok) {
        const d = await r.json();
        setUser(d.user);
        if (d.user?.lightMode !== undefined) setLightMode(d.user.lightMode === true);
      }
    }).catch(() => {}).finally(() => setAuthChecked(true));
    const onSignedOut = () => setUser(null);
    window.addEventListener("wc:signed-out", onSignedOut);
    return () => window.removeEventListener("wc:signed-out", onSignedOut);
  }, []);

  useEffect(() => {
    if (user) fetch(`${API}/api/week`).then(r => r.json()).then(d => setWeek(d.week)).catch(() => {});
  }, [user]);

  const checkPrayerReminder = () => {
    if (!user || !user.permissions?.bishopric) { setPrayerReminder(null); return; }
    fetch(`${API}/api/prayer-reminder`)
      .then(r => r.json()).then(d => setPrayerReminder(d && d.show ? d : null)).catch(() => {});
  };
  useEffect(() => { checkPrayerReminder(); }, [user]);

  useEffect(() => {
    if (!user || !user.permissions?.bishopric) { setCallingsOverdue(0); return; }
    fetch(`${API}/api/member-callings/alerts`)
      .then(r => r.json()).then(d => setCallingsOverdue(d?.overdue || 0)).catch(() => {});
  }, [user]);

  // Sync associated notebook URLs from the server so they're consistent
  // across devices/browsers, not just the one that saved them. If the
  // server has nothing yet but this browser does (from before this was
  // server-backed), push the local value up so it isn't lost.
  useEffect(() => {
    if (!user) return;
    const syncNotebookUrl = (key, setter, allowed) => {
      if (!allowed) return;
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
    syncNotebookUrl("bishopric_onenote_url", setOneNoteUrl, user.permissions?.bishopricNotebook);
    syncNotebookUrl("wardcouncil_onenote_url", setWcOneNoteUrl, user.permissions?.wardCouncil);
  }, [user]);

  const handleLogin = (u) => {
    setUser(u);
    setTopTab("home");
    if (u?.lightMode !== undefined) setLightMode(u.lightMode === true);
  };

  const handleLogout = async () => {
    try { await fetch(`${API}/api/auth/logout`, { method: "POST" }); } catch {}
    setUser(null);
    setShowProfile(false);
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
    setUser(updated);
    if (updated.lightMode !== undefined) setLightMode(updated.lightMode);
  };

  const handleTopTab = (id) => {
    setTopTab(id);
    const subs = subtabsFor(id, user?.permissions || {});
    if (subs.length) setSubTab(subs[0].id);
    setMobileMenuOpen(false);
  };

  // Shortcuts from the Home page.
  const openFromHome = (target) => {
    if (target === "member-callings" || target === "prayer-list") { setTopTab("bishopric"); setSubTab(target); return; }
    if (target === "verification") { setTopTab("users"); setUsersPanel("verification"); return; }
    handleTopTab(target);
  };

  const lm = lightMode;

  if (!authChecked) return null;
  if (!user) return (
    <>
      <style>{getStyles(false)}</style>
      <Login api={API} onLogin={handleLogin} />
    </>
  );

  const perms = user.permissions || {};
  const isApprover = !!perms.approveVerification;
  const showUsersTab = perms.admin || isApprover || perms.viewUsers;
  // The Assistant Executive Secretary has no Ward Council, so don't show it.
  const topNav = perms.assistantExec ? TOP_NAV.filter(n => n.id !== "wardcouncil") : TOP_NAV;
  const desktopNav = showUsersTab ? [...topNav, ADMIN_NAV] : topNav;
  const sectionAllowed = (topTab !== "wardcouncil" || perms.wardCouncil) && (topTab !== "bishopric" || perms.bishopric);
  const currentSubtabs = sectionAllowed ? subtabsFor(topTab, perms) : [];
  const bishopricViewOnly = topTab === "bishopric" && perms.bishopric && !perms.bishopricEdit && subTab !== "youth-interviews";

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
          onSignOut={handleLogout}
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
              Placid Rose Ward
              <span>Leadership</span>
            </span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <div className="header-week hide-mobile">{week ? `Current: ${week}` : "Loading..."}</div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="header-user-title">{user.title}</span>
              <button onClick={() => setShowProfile(true)} style={{
                width: 32, height: 32, borderRadius: "50%",
                background: "rgba(255,255,255,0.15)", border: "1px solid rgba(255,232,190,0.4)",
                cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center",
                fontFamily: "var(--font-display)", fontSize: 14, color: "var(--header-title)",
              }} title="My Profile">
                {((user.firstName?.[0] || user.email?.[0] || "?") + (user.lastName?.[0] || "")).toUpperCase()}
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
            <button className="mobile-menu-btn" onClick={() => { setShowProfile(true); setMobileMenuOpen(false); }}>
              ◌ My Profile
            </button>
            {week && <div style={{ padding: "4px 16px 8px", fontSize: 11, color: "var(--text-muted)" }}>Week: {week}</div>}
            {(perms.admin || perms.viewUsers) && (
              <button className="mobile-menu-btn" onClick={() => { handleTopTab("users"); setUsersPanel("users"); setMobileMenuOpen(false); }}>
                ◇ {perms.admin ? "User Management" : "Users"}
              </button>
            )}
            {isApprover && (
              <button className="mobile-menu-btn" onClick={() => { handleTopTab("users"); setUsersPanel("verification"); setMobileMenuOpen(false); }}>
                ◆ Sign-in Verification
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
              {desktopNav.map(n => (
                <button key={n.id}
                  className={`nav-btn${topTab === n.id ? " active" : ""}`}
                  onClick={() => handleTopTab(n.id)}>
                  <span className="nav-icon">{n.icon}</span>
                  {n.label}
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

            {prayerReminder && topTab === "bishopric" && subTab !== "prayer-list" && (
              <div style={{
                display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap",
                padding: "8px 32px", background: "var(--gold-glow)", borderBottom: "1px solid var(--gold-dim)",
                fontSize: 12, color: "var(--text)", flexShrink: 0,
              }}>
                <span>
                  ✦ {prayerReminder.lastUploadAt
                    ? `It's been ${prayerReminder.daysSince} days since the member directory was updated for the Member Assignment List.`
                    : "The Member Assignment List needs a member directory upload."}
                </span>
                <button className="btn btn-gold" style={{ padding: "4px 12px", fontSize: 10 }}
                  onClick={() => { setTopTab("bishopric"); setSubTab("prayer-list"); }}>
                  Upload directory
                </button>
              </div>
            )}

            <main className="main">
              {topTab === "home" && (
                <HomeWorkspace api={API} user={user} onOpen={openFromHome}
                  callingsOverdue={callingsOverdue} prayerReminder={prayerReminder} />
              )}
              {topTab === "wardcouncil" && !perms.wardCouncil && <Restricted area="Ward Council" />}
              {topTab === "bishopric" && !perms.bishopric && <Restricted area="Bishopric" />}
              {sectionAllowed && <>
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
              {topTab === "wardcouncil" && subTab === "mission" && <MissionPlan api={API} />}

              {/* Bishopric subtabs */}
              {bishopricViewOnly && (
                <div style={{ margin: "12px 16px 0", padding: "8px 12px", border: "1px solid var(--border2)", borderRadius: "var(--radius)", fontSize: 11, color: "var(--text-muted)" }}>
                  View only — your calling can see this page but changes won't be saved.
                </div>
              )}
              {topTab === "bishopric" && subTab === "bishopric-agenda" && <BishopricAgendaBuilder api={API} week={week} />}
              {topTab === "bishopric" && subTab === "sacrament-program" && <SacramentProgram api={API} user={user} />}
              {topTab === "bishopric" && subTab === "prayer-list" && <PrayerList api={API} user={user} onReminderChange={checkPrayerReminder} />}
              {topTab === "bishopric" && subTab === "member-callings" && <MemberCallings api={API} user={user} onAlertsChange={setCallingsOverdue} />}
              {topTab === "bishopric" && subTab === "youth-interviews" && <YouthInterviews api={API} user={user} />}
              {topTab === "bishopric" && subTab === "bishopric-notebook" && perms.bishopricNotebook && (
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

              {/* Calendar */}
              {topTab === "calendar" && <WardCalendar api={API} />}

              {/* Users tab — admins and verification approvers */}
              {topTab === "users" && showUsersTab && (
                <div className="scroll" style={{ flex: 1, padding: 0 }}>
                  <div className="subnav" style={{ position: "sticky", top: 0, zIndex: 2 }}>
                    {(perms.admin || perms.viewUsers) && (
                      <button className={`subnav-btn${usersPanel === "users" ? " active" : ""}`} onClick={() => setUsersPanel("users")}>Users</button>
                    )}
                    {isApprover && (
                      <button className={`subnav-btn${usersPanel === "verification" ? " active" : ""}`} onClick={() => setUsersPanel("verification")}>Sign-in Verification</button>
                    )}
                  </div>
                  {usersPanel === "verification" && isApprover
                    ? <VerificationRequests api={API} />
                    : (perms.admin || perms.viewUsers) && <UserManager api={API} currentUser={user} readOnly={!perms.admin} />}
                </div>
              )}
              </>}
            </main>
          </>

        {/* Bottom nav — mobile only */}
        <nav className="bottom-nav">
            {topNav.map(n => (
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

    .app { display: flex; flex-direction: column; height: 100vh; height: 100dvh; overflow: hidden; }

    /* Sign-in */
    .login-wrap { min-height: 100vh; min-height: 100dvh; display: flex; align-items: center; justify-content: center; background: var(--bg); padding: 16px; overflow-y: auto; }
    .login-card { width: 100%; max-width: 400px; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg); overflow: hidden; box-shadow: 0 20px 60px rgba(0,0,0,0.5); }

    /* Home workspace */
    .home-page { flex: 1; padding: 28px 32px 40px; max-width: 760px; width: 100%; margin: 0 auto; }
    .eyebrow { font-size: 9px; font-weight: 600; letter-spacing: 0.18em; text-transform: uppercase; color: var(--text-muted); margin-bottom: 6px; }
    .welcome { padding: 4px 2px 18px; }
    .welcome h1 { font-family: var(--font-display); font-weight: 500; font-size: 30px; letter-spacing: 0.02em; color: var(--gold); line-height: 1.15; }
    .welcome-sub { color: var(--text-dim); font-size: 12px; margin-top: 6px; line-height: 1.6; }
    .home-section { margin-top: 20px; }
    .section-heading { display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; margin-bottom: 12px; }
    .section-heading h2 { font-family: var(--font-display); font-weight: 500; font-size: 19px; color: var(--text); letter-spacing: 0.03em; }
    .quick-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
    .quick-card { position: relative; min-height: 112px; text-align: left; padding: 14px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); color: var(--text); display: flex; flex-direction: column; align-items: flex-start; cursor: pointer; font-family: var(--font-mono); transition: border-color 0.15s; }
    .quick-card:hover { border-color: var(--gold-dim); }
    .quick-card.locked { opacity: 0.55; }
    .quick-icon { width: 28px; height: 28px; display: grid; place-items: center; border-radius: 8px; background: var(--gold-glow); color: var(--gold); margin-bottom: 10px; font-size: 15px; }
    .quick-card strong { font-size: 12px; font-weight: 500; letter-spacing: 0.04em; }
    .quick-card small { color: var(--text-muted); font-size: 10px; margin-top: 4px; line-height: 1.4; padding-right: 14px; }
    .card-arrow { position: absolute; right: 12px; bottom: 12px; color: var(--text-muted); }
    .text-button { border: 0; background: transparent; color: var(--gold); font-size: 10px; letter-spacing: 0.08em; padding: 5px 0; cursor: pointer; font-family: var(--font-mono); }
    .notice-row { display: flex; gap: 10px; align-items: center; width: 100%; text-align: left; padding: 11px 14px; margin-bottom: 8px; border: 1px solid var(--gold-dim); border-radius: 10px; background: var(--gold-glow); color: var(--text); font-family: var(--font-mono); font-size: 12px; cursor: pointer; }
    .notice-row span { color: var(--gold); }
    .event-row { display: flex; align-items: center; gap: 12px; width: 100%; padding: 10px 4px; border: 0; border-bottom: 1px solid var(--border); background: none; text-align: left; cursor: pointer; color: var(--text); font-family: var(--font-mono); }
    .date-tile { flex: 0 0 44px; height: 52px; display: flex; flex-direction: column; align-items: center; justify-content: center; border-radius: 9px; background: var(--surface2); border: 1px solid var(--border); border-left-width: 3px; color: var(--text-dim); }
    .date-tile span { font-size: 7px; font-weight: 600; letter-spacing: 0.1em; }
    .date-tile strong { font-size: 17px; line-height: 19px; color: var(--text); font-weight: 500; }
    .event-copy { min-width: 0; display: flex; flex-direction: column; gap: 3px; flex: 1; }
    .event-copy strong { font-size: 12px; font-weight: 500; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .event-copy span { font-size: 10px; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .event-chevron { color: var(--text-muted); font-size: 20px; }
    .header-user-title { font-family: var(--font-display); font-size: 14px; color: var(--header-subtitle); letter-spacing: 0.05em; }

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

      /* Fixed header and bottom nav; only the middle area scrolls. The nav
         is part of the column layout (not floating), so nothing hides under it. */
      .header { position: sticky; top: 0; z-index: 150; padding-top: env(safe-area-inset-top); height: calc(52px + env(safe-area-inset-top)); }
      .header-user-title { font-size: 12px; max-width: 130px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .main { padding-bottom: 0; overscroll-behavior: contain; }
      .home-page { padding: 18px 16px 28px; }
      .welcome h1 { font-size: 26px; }
      .quick-grid { grid-template-columns: 1fr 1fr; }
      .quick-grid > :nth-child(3) { grid-column: span 2; min-height: 80px; }
      .calendar-toolbar { padding: 10px 12px !important; }
      .calendar-toolbar span[style*="min-width"] { min-width: 0 !important; font-size: 16px !important; }
      .calendar-toolbar select { max-width: none !important; flex: 1 1 100% !important; }
      .calendar-toolbar .calendar-access-note { flex: 1; text-align: right; }

      /* Bottom nav */
      .bottom-nav {
        display: flex !important;
        position: relative; z-index: 100; flex-shrink: 0;
        background: var(--nav-bg); border-top: 1px solid var(--border);
        height: calc(62px + env(safe-area-inset-bottom));
        padding-bottom: env(safe-area-inset-bottom);
      }
      .bottom-nav-btn {
        flex: 1; display: flex; flex-direction: column;
        align-items: center; justify-content: center; gap: 3px;
        background: none; border: none; cursor: pointer;
        color: var(--nav-text-inactive); padding: 4px 0;
        font-family: var(--font-mono); transition: color 0.15s;
      }
      .bottom-nav-btn.active { color: var(--nav-text-active); }
      .bottom-nav-icon { font-size: 18px; line-height: 1; }
      .bottom-nav-label { font-size: 9px; letter-spacing: 0.06em; text-transform: uppercase; white-space: nowrap; }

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
