# Ward Council Dashboard

> **Security & sign-in:** see [SECURITY.md](SECURITY.md) for how sign-in, sessions,
> permissions, verification codes and the audit log work, and which environment
> variables to set. Run the security tests with `npm test`.
>
> **Rollback checkpoint (2026-12-06):** the last version before the mobile
> workspace + security changes is commit `6755a1f`. To go back: on GitHub open
> the pull request that brought these changes in and press **Revert**, then merge
> the revert PR (Railway redeploys from `main`). Faster: in Railway, open the
> service's Deployments and **Redeploy** the deployment from before 2026-12-06.
> Ward data is not affected. Anyone whose password was upgraded or set after
> the update will be asked by the old version to create a password again.

A full-stack AI-powered tool for the Executive Secretary of a Ward Council (The Church of Jesus Christ of Latter-day Saints).

## What It Does

1. **Weekly Pulse** — Automatically texts council members every Wednesday with 3 questions. Collects and displays their responses. You can also add responses manually.
2. **AI Agenda Builder** — One click generates a structured 60-minute agenda using Claude AI, highlighting cross-organization themes, collaboration opportunities, and AI insights. Send it to all council members via SMS.
3. **Goals & Collaboration Tracker** — Track long-term collaborative goals across organizations. AI can suggest new goals based on pulse response patterns.

---

## Youth Interviews (Bishopric → Youth Interviews)

Tracks and schedules annual (bishop) and semi-annual (counselor) interviews for
youth — everyone from January of the year they turn 12 through age 18.

**Where the data comes from**
- Youth, birthdays, gender, phone and email come from the weekly church
  **Member List PDF** (the same upload as the Prayer List; you can upload it
  from either tab).
- The directory has no households, so parents are *guessed* (same family, 15+
  years older, shared phone/email). A **?** next to a parent means "guessed" —
  click the youth's name to confirm or fix it.
- **Import spreadsheet** reads the hand-kept youth .xlsx once: yellow = inactive,
  "UB" = unbaptized, blue/pink = young men/women, Annual/Semi dates, Temple
  (expiration month), "To Teacher"/"To Priest", parent names/phones, and the
  App issues column (into notes).

**Rules**
- Annual → bishop. Semi-annual → a counselor (pick one per class in Settings,
  or "whoever is open soonest"). Less active, inactive or unbaptized → bishop.
- Each interview puts the other type 6 months later (based on the scheduled
  date), so the church app's birthday-based "due" dates don't matter here.
- Classes: turning 12–13 Deacon / Gatherers of Light, 14–15 Teacher /
  Messengers of Hope, 16+ Priest / Builders of Faith. A young man whose
  recorded office is behind his age shows "To Teacher" etc.
- The **gender** and **class** dropdowns above the table work together with the
  other filters. Class goes by the Class Advancement column: a deacon who is
  ready to be a teacher is under Deacon. With no office recorded, it goes by age.
  *Schedule all due* only covers the gender and class picked.
- Slots are 15 minutes inside office hours (Settings; defaults: bishop Tuesday
  6–9 PM and Sunday after church–3:30 PM, counselors Sunday after church–3:30
  PM). "After church" = the end of the event called Church that Sunday, else
  the "Church usually ends" setting. The suggested slot sits right next to an
  existing appointment when there is one (★).

**The loop**
1. *Schedule* in the table's **Next Interview** column (or *Schedule all due*
   above the table) puts a **Tentative**
   hold on the Bishop Appointment / Counselor calendar.
2. Youth and parents get a link (`/i/…`): by email right away, and by text from
   the **Texts to send** list under the table — tap *Text* on your phone and Messages opens with
   the note filled in, sent from your own number. (Carrier email-to-text
   gateways have shut down, so free automated texting isn't possible.)
3. From the link they accept, pick another open time (auto-confirmed), say
   what works (→ *Needs attention*), decline, or fix their email/phone.
4. On confirm, the hold becomes a real event, and the interviewer, youth and
   parents get an email with a calendar invite; texts are queued for anyone
   without email.
5. Contact info a family changed is highlighted in the table and listed under
   "enter in church records" until you click *Entered in LCR*.
6. Nightly: unanswered proposals whose time passed are released; confirmed
   interviews are marked held (click *It didn't happen* to undo).

Optional: `PUBLIC_APP_URL` (e.g. `https://leaders.example.org`) sets the link
host if the app is reached through more than one address.

---

## Setup (Step by Step)

### 1. Prerequisites
- Node.js 18+ installed
- A [Twilio account](https://twilio.com) (free trial works to start)
- An [Anthropic API key](https://console.anthropic.com)

### 2. Install dependencies
```bash
cd ward-council
npm install
```

### 3. Configure environment variables
```bash
cp .env.example .env
```
Edit `.env` and fill in:
- `TWILIO_ACCOUNT_SID` — from your Twilio Console dashboard
- `TWILIO_AUTH_TOKEN` — from your Twilio Console dashboard
- `TWILIO_PHONE_NUMBER` — the Twilio number you purchase (format: +1xxxxxxxxxx)
- `ANTHROPIC_API_KEY` — from console.anthropic.com

### 4. Add your council members
Edit `src/data/council.js` — replace the placeholder names and phone numbers with your actual council members. Phone numbers must be in E.164 format: `+1xxxxxxxxxx`.

Also update the `cron.schedule` timezone in `server.js` (line near the bottom) to match your local timezone:
- Mountain: `America/Denver`
- Pacific: `America/Los_Angeles`
- Central: `America/Chicago`
- Eastern: `America/New_York`

### 5. Set up Twilio webhook
This is how Twilio forwards inbound text replies to your app.

1. Buy a phone number in your Twilio Console
2. Go to Phone Numbers → Manage → your number → Configure
3. Under "A Message Comes In", set the webhook URL to:
   ```
   https://YOUR-DOMAIN/webhook/sms
   ```
   (If running locally for testing, use [ngrok](https://ngrok.com): `ngrok http 3001`, then use the ngrok URL)

### 6. Run the app
```bash
# Development (runs both server + frontend with hot reload)
npm run dev
```
Open http://localhost:5173 in your browser.

```bash
# Production
npm run build
NODE_ENV=production npm start
```

---

## Deployment (Recommended: Railway or Render)

Both are free-tier friendly and handle Node apps with no config.

**Railway:**
1. Push this folder to a GitHub repo
2. Connect to Railway → Deploy from GitHub
3. Add environment variables in the Railway dashboard
4. Update your Twilio webhook URL to the Railway-provided domain

**Render:**
1. Push to GitHub
2. New Web Service → connect repo
3. Build Command: `npm install && npm run build`
4. Start Command: `node server.js`
5. Add env vars in Render dashboard

---

## How the Automated SMS Pulse Works

Every Wednesday at 9am (your timezone), the server automatically texts every council member (except you) with:

```
Hi [Name]! It's time for your weekly Ward Council check-in:

1️⃣ Are there any members in your organization who need help, a visit, or special attention this week?

2️⃣ Does your organization have any needs that another organization could help with?

3️⃣ Any wins, updates, or good news to share from your organization?

You can reply all at once or separately. Thank you! 🙏
```

Their replies come back to your Twilio number, which forwards them to your app via webhook. Responses are automatically structured and stored.

You can also **manually trigger a pulse** anytime from the dashboard (Weekly Pulse tab → "Send Pulse Now").

---

## Usage Guide

### Weekly Workflow
1. **Wednesday** — Pulse goes out automatically (or you trigger it)
2. **Thursday–Saturday** — Responses come in, visible in the Pulse tab
3. **Saturday before council** — Go to Agenda Builder → "Generate Agenda"
4. Review the AI-generated agenda, edit as needed
5. Click "Send via SMS" to deliver the agenda to all council members
6. **Sunday** — Run the meeting using the agenda

### Goals Workflow
1. Create goals with multiple organizations tagged
2. After each council meeting, add a progress note to each relevant goal
3. Goals automatically get included in future AI-generated agendas
4. Use "AI Suggest Goals" to let Claude identify collaboration opportunities from pulse patterns

---

## Data Storage

All data is stored in `data/db.json` — a simple JSON file on your server. Back this up periodically if you want to preserve history.

---

## Customization

- **Pulse questions**: Edit `PULSE_QUESTIONS` in `src/data/council.js`
- **Pulse schedule**: Edit the cron expression in `server.js` (`0 9 * * 3` = 9am every Wednesday)
- **AI agenda prompt**: Edit the prompt in `src/lib/claude.js` → `generateAgenda()`
