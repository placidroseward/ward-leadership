# Security notes — Placid Rose Ward Leadership

Last updated 2026-12-06. This describes what the app does today, what still
depends on the hosting provider, and what is left to do. It is not a claim
that the app is "fully secure".

## What's in place

| Area | How it works | Where |
|---|---|---|
| Passwords | Argon2id (m=19 MiB, t=2, p=1 — OWASP minimum) via `hash-wasm`. Minimum 8 characters. Hashes never leave the server or appear in logs. | `security/passwords.js` |
| Old password hashes | The original salted SHA-256 hashes still work **once**: on the next successful sign-in they are replaced with Argon2id. | `security/passwords.js`, `/api/auth/login` |
| Sign-in | Email + password is always required. The old "email only" auto-login and the browser-stored user are gone. Same error for wrong email or wrong password. | `security/authRoutes.js`, `src/components/Login.jsx` |
| Sessions | Random 256-bit token in an `HttpOnly`, `Secure` (production), `SameSite=Lax`, `__Host-` cookie; only its SHA-256 is stored. 12 h (4 h idle) by default, 30 days (14 days idle) with "keep me signed in". Revocable per session, "sign out everywhere", and automatically on password change or admin reset. | `security/core.js` |
| CSRF | Every state-changing `/api` call needs `X-Requested-With: XMLHttpRequest` (added by `src/main.jsx`) and a same-site `Origin`. No wildcard CORS. | `security/core.js` |
| Permissions | Every `/api` route needs a session except sign-in and the two OneNote webhooks (which need their secret). Bishopric, Ward Council, admin and calendar rules are checked on the server; the `x-user-id` header is ignored. Users can edit only their own name/phone/gender/theme; calling, org, role and email are admin-only. | `security/gates.js`, `security/permissions.js`, `server.js` |
| Calendars | Bishop Appointment Schedule, Counselor Calendar and Ward Calendar are filtered on the server by calling (matrix in `security/permissions.js`). | `server.js` calendar routes |
| Verification codes | First-time setup and forgotten passwords need a code: 6 digits by email (15 min) when Gmail is configured, or a one-time code from an approver. Optional new-device check (`REQUIRE_NEW_DEVICE_VERIFICATION=true`) with "remember this device" and revocation in My Profile. | `security/authRoutes.js` |
| Executive Secretary verification | Approvers are admins in the Executive Secretary org, plus any admin another admin marks as a backup approver — never a hard-coded person. The approver must tick "I confirmed who they are outside the app", choose how, and give a reason. The 8-character code is single-use, expires in 30 minutes, works only for that person's pending request on the device that asked, can be revoked, and never replaces the password step on sign-in. Approvers can't approve themselves. Every step is in the audit log. | `security/authRoutes.js`, `src/components/VerificationRequests.jsx` |
| Abuse controls | Per-email login limit (10 / 15 min), per-network failed-login limit (50 / 15 min), account lockout after 5 failures (15 min, doubling, max 24 h), limits on code requests and code attempts (5 per request). | `security/authRoutes.js` |
| Audit log | Sign-ins (and failures), password changes/resets, verification requests/approvals/revocations, access denials, reads of prayer list / member callings / bishopric inbox & notes / user list, and every change made through the API. Admins can view it in Users → Security. Last 5,000 entries kept. | `security/core.js`, `security/gates.js` |
| Headers | CSP, `X-Frame-Options: DENY`, `nosniff`, Referrer-Policy, Permissions-Policy, COOP, HSTS (production), `no-store` on API responses. | `security/core.js` |
| Secrets | No built-in fallback secrets. The OneNote webhooks are off until `ONENOTE_WEBHOOK_SECRET` / `WC_ONENOTE_WEBHOOK_SECRET` are set. The seeded admin with a personal email/phone was removed; a brand-new install uses `BOOTSTRAP_ADMIN_EMAIL`. | `server.js` |
| Tests | `npm test` — 21 tests: unauthenticated access, every role, tampered user id, self-edit limits, calendar matrix, CSRF, session revocation, password change, lockout, rate limits, hash migration, email-code setup, approval scope/expiry/replay/revocation/self-approval, remembered devices. Uses a throwaway database and made-up people. | `tests/security.test.js` |

## Environment variables

Required: none new. The app starts without any of these.

| Variable | Purpose |
|---|---|
| `ONENOTE_WEBHOOK_SECRET`, `WC_ONENOTE_WEBHOOK_SECRET` | Turn the Bishopric / Ward Council OneNote webhooks back on. Use long random values and put the same values in the Make scenarios. (The old built-in defaults are public in this repository's history, so pick new ones.) |
| `GOOGLE_CALENDAR_ID` | Placid Rose Ward Calendar (unchanged). |
| `GOOGLE_CALENDAR_ID_COUNSELOR` | Placid Rose Counselor Calendar. Share the calendar with the service account. |
| `GOOGLE_CALENDAR_ID_BISHOP_APPOINTMENTS` | Bishop Appointment Schedule. Share it with the service account. |
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `GMAIL_ADDRESS` | Lets the app email 6-digit codes. Without them, people get codes from an approver. |
| `REQUIRE_NEW_DEVICE_VERIFICATION=true` | Ask for a code the first time someone signs in on a new device. Turn on only after email codes are confirmed working, or every new device will need an approver. |
| `GROUPME_WEBHOOK_TOKEN` | Optional. If set, the GroupMe callback URLs must end with `?token=<value>`. |
| `BOOTSTRAP_ADMIN_EMAIL` (+ `_FIRST_NAME`, `_LAST_NAME`) | Only used when the database has no users at all. |
| `ALLOWED_ORIGINS` | Only if the front end is ever served from a different domain. |
| `TRUST_PROXY_HOPS` | Defaults to 1 (Railway's proxy). |
| `DB_FILE` | Alternate database path (tests use this). |

## Legacy hash retirement plan

1. Now: SHA-256 hashes upgrade automatically at each person's next sign-in.
   Users → Security shows how many are left.
2. After 90 days (early March 2027): an admin uses **Reset Password** for anyone
   still on the old format; they set a new password with an email or approver code.
3. Then remove the legacy branch in `security/passwords.js` (`isLegacyHash` /
   `legacySha256`) and its test.

## The hosting provider's job (not done by the app)

- **TLS**: Railway terminates HTTPS. Keep the custom domain on HTTPS only.
- **Encryption at rest**: the app does **not** encrypt `data/db.json` itself.
  Whatever disk encryption Railway's volume provides is the only at-rest
  protection. Don't describe the app as having app-level encryption at rest.
- **Session storage**: sessions are stored hashed in `data/db.json`, so they
  survive restarts as long as that file is on persistent storage (a Railway
  volume). Rate-limit counters are in memory
  and reset on restart.
- **Backups**: take encrypted backups of the volume (or of `data/db.json`)
  on a schedule and test a restore at least once: copy a backup to a scratch
  Railway service, start it, sign in, and check Prayer List and Member
  Callings load.

## Known gaps / next steps

- Prayer list, callings and notes are protected by role (Bishopric) but not
  per record; anyone with Bishopric access can see all of them, as before.
- Error messages from some older routes still include internal error text
  (only shown to signed-in users).
- GroupMe callbacks are unauthenticated unless `GROUPME_WEBHOOK_TOKEN` is set.
- GroupMe messages the app posts may include names (e.g. set-apart updates);
  review whether those belong in the group chat.
- The repository is public: `data/db.json` is tracked in git (it's empty in
  the repo; production data lives on the server's own copy). Consider making the
  repository private.
