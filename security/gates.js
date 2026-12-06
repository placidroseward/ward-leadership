// Route-level access rules. Every /api path needs a signed-in session unless
// it's listed as public here; some areas also need a role. Individual routes
// add record-level checks on top of this (e.g. users can only edit themselves).
import { isAdmin, canSeeBishopric, canSeeWardCouncil } from "./permissions.js";
import { audit } from "./core.js";

// Public: sign-in flow, and machine webhooks that carry their own secret.
export const PUBLIC_API = [
  /^\/api\/auth\/(me|options|login|logout|recovery\/start|verify)$/,
  /^\/api\/(wardcouncil|bishopric)\/onenote\/webhook$/,
];
// Paths exempt from the CSRF header check (server-to-server webhooks).
export const CSRF_EXEMPT = [/^\/api\/(wardcouncil|bishopric)\/onenote\/webhook$/];

const RULES = [
  { rx: /^\/api\/admin(\/|$)/, check: isAdmin, msg: "Admin access required" },
  { rx: /^\/api\/calendar\/debug$/, check: isAdmin, msg: "Admin access required" },
  { rx: /^\/api\/(bishopric|sacrament|prayer-list|member-callings)(\/|$)/, check: canSeeBishopric, msg: "Bishopric access required" },
  { rx: /^\/api\/(pulse|agendas|goals|mission-plan|minutes|members|sent-pulses|wardcouncil)(\/|$)/, check: canSeeWardCouncil, msg: "Ward Council access required" },
];

// Reads of sensitive member information get an audit entry.
const SENSITIVE_READS = [
  /^\/api\/prayer-list(\/|$)/,
  /^\/api\/member-callings(\/|$)/,
  /^\/api\/bishopric\/(inbox|notes|pulse)(\/|$)/,
  /^\/api\/users$/,
];

export function apiGate(req, res, next) {
  if (!req.path.startsWith("/api/")) return next();
  if (PUBLIC_API.some(rx => rx.test(req.path))) return next();
  if (!req.user) return res.status(401).json({ error: "Please sign in." });
  for (const r of RULES) {
    if (r.rx.test(req.path) && !r.check(req.user)) {
      audit(req, "access_denied", { details: { method: req.method, path: req.path }, outcome: "denied" });
      return res.status(403).json({ error: r.msg });
    }
  }
  if (req.method === "GET" && SENSITIVE_READS.some(rx => rx.test(req.path))) {
    audit(req, "sensitive_read", { details: { path: req.path } });
  }
  // Every change is audited once the response is known.
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    res.on("finish", () => {
      if (req.path.startsWith("/api/auth/")) return; // auth routes audit themselves
      audit(req, "change", { details: { method: req.method, path: req.path, status: res.statusCode }, outcome: res.statusCode < 400 ? "ok" : "failed" });
    });
  }
  next();
}
