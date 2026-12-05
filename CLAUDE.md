# Instructions for Claude: Placid Rose Ward Leadership app

## Who you're working with
This app is maintained by whoever holds the calling (usually the ward Executive
Secretary). **Assume they are not technical.** They will describe what they want
in plain words ("add a column for…", "the prayer list is showing the wrong
date") and expect you to handle everything else.

- Never ask them to open a pull request, merge, run commands, or edit code.
- Don't use jargon in replies: say "make it live" / "publish the change", not
  "merge to main", "PR", "deploy", "branch", "commit".
- Explain changes in terms of what they'll see on the site.
- If you need something only they can do (share a Google Sheet, change a
  Railway setting, log in somewhere), give click-by-click steps.

## How to make a change, start to finish
1. Make the change on a new branch (`feature/<short-name>` or `fix/<short-name>`).
2. Test it yourself: `npm install`, `npx vite build` must pass, and run the
   server locally (`PORT=3999 node server.js`) to exercise any API you touched.
   For UI changes, look at it (screenshot with Playwright) on desktop and phone
   widths. Restore `data/db.json` afterwards; never commit test data or member
   information.
3. Push the branch and open a pull request via the REST API
   (`gh api repos/placidroseward/ward-leadership/pulls ...`; GraphQL `gh pr`
   commands don't work in Claude sessions).
4. Tell the user in one or two plain sentences what changed and ask:
   **"Ready for me to make this live on the site? (yes/no)"**
5. When they say yes, merge the pull request
   (`gh api -X PUT repos/placidroseward/ward-leadership/pulls/<n>/merge`).
   Railway publishes `main` automatically within a few minutes.
6. Confirm back: "It's live. Refresh the page in a few minutes to see it."

A clear "yes" from the user in chat is the approval to make a change live.
Merging to `main` changes the site the whole bishopric uses, so always get that
yes first, and never merge something that failed its build or tests.

If merging is blocked for a reason you can't resolve, give the user these steps:
open the link you provide, click the green **Merge pull request** button, then
**Confirm merge**.

## Handing the app to a new person
The new person needs:
- their Claude account connected to GitHub (claude.ai → Settings → Connectors →
  GitHub) with access to the `placidroseward` organization (an org owner adds them);
- access to the ward's Railway account (only needed for settings/secrets);
- Editor access to the "2026 Sacrament Meeting" Google Sheet.

## Project facts
- React (Vite) front end in `src/`, Express server in `server.js` (+ `prayerRoutes.js`).
- Data lives in `data/db.json` on Railway (JSON file via `src/lib/storage.js`).
- Hosted on Railway; pushing to `main` publishes automatically.
- Google access uses the service account in `GOOGLE_SERVICE_ACCOUNT_KEY`
  (`placid-rose-ward-calendar-serv@spheric-gearing-439722-f4.iam.gserviceaccount.com`),
  shared as Editor on the Sacrament Meeting sheet.
- Sacrament Meeting sheet: one file, one tab per year named "YYYY Sacrament
  Meeting". New years are new tabs in the same file, so no settings change is
  needed in January.
- Prayer List (Bishopric tab): logic in `src/lib/prayerList.js`, sheet access in
  `src/lib/prayerSheet.js`, UI in `src/components/PrayerList.jsx`.
