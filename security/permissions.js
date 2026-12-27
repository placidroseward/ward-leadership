// Role and permission rules, enforced on the server. The browser hides tabs
// for convenience only; every API route checks these functions itself.

export const BISHOPRIC_ORGS = new Set(["bishopric", "exec_secretary", "ward_clerk"]);
export const COUNCIL_ORGS = new Set([
  "bishopric", "exec_secretary", "ward_clerk", "relief_society", "elders_quorum",
  "young_women", "primary", "sunday_school", "ward_mission",
]);

// Assistant Executive Secretary: runs Youth Interviews; can look at (not
// change) the rest of the Bishopric tab except its Notebook, and can look at
// (not change) Users. No Ward Council.
export const ASST_EXEC_ORG = "asst_exec_secretary";

export const isAdmin = (u) => !!u && u.role === "admin";
export const isAsstExec = (u) => !!u && !isAdmin(u) && u.orgKey === ASST_EXEC_ORG;
// Full Bishopric access (view and change everything there).
export const canEditBishopric = (u) => !!u && (isAdmin(u) || BISHOPRIC_ORGS.has(u.orgKey));
// May open the Bishopric tab at all (read-only for the assistant).
export const canSeeBishopric = (u) => canEditBishopric(u) || isAsstExec(u);
export const canManageYouthInterviews = (u) => canSeeBishopric(u);
export const canSeeBishopricNotebook = (u) => canEditBishopric(u);
export const canViewUsers = (u) => isAdmin(u) || isAsstExec(u);
export const canSeeWardCouncil = (u) => !!u && (isAdmin(u) || COUNCIL_ORGS.has(u.orgKey));

// Who may issue a manual (Executive Secretary) verification approval. Never a
// hard-coded person: an admin who holds the Executive Secretary org, or an
// admin another admin has explicitly marked as a verification approver.
export const canApproveVerification = (u) =>
  isAdmin(u) && (u.orgKey === "exec_secretary" || u.canApproveVerification === true);

// ─── Position (derived from the calling text + org) ─────────────────────────
// Returns one of: bishop, first_counselor, second_counselor, counselor,
// assistant_executive_secretary, executive_secretary, ward_clerk,
// auxiliary_president, member.
export function positionOf(u) {
  if (!u) return "member";
  const c = String(u.calling || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (u.orgKey === ASST_EXEC_ORG || (u.orgKey !== "exec_secretary" && /assistant executive secretary/.test(c))) return "assistant_executive_secretary";
  if (u.orgKey === "exec_secretary" || /executive secretary/.test(c)) return "executive_secretary";
  if (u.orgKey === "ward_clerk" || /\bclerk\b/.test(c)) return "ward_clerk";
  const inBishopric = u.orgKey === "bishopric" || /bishop/.test(c);
  if (inBishopric && /\b(first|1st) counselor\b/.test(c)) return "first_counselor";
  if (inBishopric && /\b(second|2nd) counselor\b/.test(c)) return "second_counselor";
  if (/^bishop\b/.test(c) && !/counselor/.test(c)) return "bishop";
  if (u.orgKey === "bishopric") return "counselor";
  if (/\bpresident\b/.test(c) && !/counselor|secretary/.test(c)) return "auxiliary_president";
  return "member";
}

// ─── Weekly bishopric meeting agenda ─────────────────────────────────────────
// Who the agenda can assign to. An admin's choice in Users (bishopricAgenda
// true/false) always wins. Otherwise: the bishopric, clerks, the Executive
// Secretary and admins, but not the Assistant Executive Secretary, who only
// comes when invited.
export function inBishopricAgenda(u) {
  if (!u) return false;
  if (typeof u.bishopricAgenda === "boolean") return u.bishopricAgenda;
  if (positionOf(u) === "assistant_executive_secretary") return false;
  if (u.role === "bishopric" || isAdmin(u)) return true;
  const calling = String(u.calling || "").toLowerCase();
  return /bishopric/i.test(`${u.org || ""} ${u.orgKey || ""}`) || /bishop|clerk|executive secretary|exec secretary/.test(calling);
}

function genderWord(u) {
  const g = String(u?.gender || "").toLowerCase();
  if (g === "sister" || g === "f" || g === "female") return "Sister";
  if (g === "brother" || g === "m" || g === "male") return "Brother";
  return null;
}

// Background-generated title: "Bishop Smith", "Brother Jones", "President Lee".
export function titleFor(u) {
  if (!u) return "";
  const last = String(u.lastName || "").trim();
  const full = [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || u.email || "";
  if (!last) return full;
  const pos = positionOf(u);
  if (pos === "bishop") return `Bishop ${last}`;
  if (pos === "auxiliary_president") return `President ${last}`;
  const g = genderWord(u);
  return g ? `${g} ${last}` : full;
}

// ─── Calendars ───────────────────────────────────────────────────────────────
// Each calendar maps to a Google Calendar id from the environment. The ward
// calendar keeps using the original GOOGLE_CALENDAR_ID.
export const CALENDARS = [
  { key: "bishop_appointments", name: "Bishop Appointment Schedule", env: "GOOGLE_CALENDAR_ID_BISHOP_APPOINTMENTS", color: "#B5838D" },
  { key: "counselor", name: "Placid Rose Counselor Calendar", env: "GOOGLE_CALENDAR_ID_COUNSELOR", color: "#6B9E9E" },
  { key: "ward", name: "Placid Rose Ward Calendar", env: "GOOGLE_CALENDAR_ID", color: "#C9A84C" },
];

// Calendar visibility matrix (by position). Anyone not listed sees the ward
// calendar only.
export const CALENDAR_ACCESS = {
  bishop: ["bishop_appointments", "counselor", "ward"],
  executive_secretary: ["bishop_appointments", "counselor", "ward"],
  assistant_executive_secretary: ["bishop_appointments", "counselor", "ward"],
  first_counselor: ["counselor", "ward"],
  second_counselor: ["counselor", "ward"],
  counselor: ["counselor", "ward"],
  ward_clerk: ["ward"],
};

export function calendarKeysFor(u) {
  if (!u) return [];
  return CALENDAR_ACCESS[positionOf(u)] || ["ward"];
}
export const canUseCalendar = (u, key) => calendarKeysFor(u).includes(key);

// Public profile shape sent to the browser (never the password hash).
export function publicUser(u) {
  if (!u) return null;
  const { passwordHash, argon2Hash, passwordAlgo, passwordUpdatedAt, failedLogins, lockedUntil, ...rest } = u;
  return {
    ...rest,
    hasPassword: !!(argon2Hash || passwordHash),
    title: titleFor(u),
    position: positionOf(u),
    inBishopricAgenda: inBishopricAgenda(u),
    permissions: {
      admin: isAdmin(u),
      bishopric: canSeeBishopric(u),
      bishopricEdit: canEditBishopric(u),
      bishopricNotebook: canSeeBishopricNotebook(u),
      youthInterviews: canManageYouthInterviews(u),
      viewUsers: canViewUsers(u),
      assistantExec: isAsstExec(u),
      wardCouncil: canSeeWardCouncil(u),
      approveVerification: canApproveVerification(u),
      calendars: calendarKeysFor(u),
    },
  };
}
