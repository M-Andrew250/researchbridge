# ResearchBridge Consulting — Architecture & Structure

This document explains how the whole system fits together: the static
frontend, the Express API, the Supabase database, authentication,
storage, and email. It's meant to get a new coworker from zero to
productive without having to reverse-engineer the code first.

For a quick local setup, see the root [README.md](../README.md).

---

## 1. What this is

ResearchBridge Consulting's website. It's three things in one repo:

1. A **marketing/services site** — homepage, About, Contact, Terms,
   four service pages (thesis editing, data analysis, research
   design, capacity building), and 8 course pages (Excel, Python,
   Stata, SPSS, R, NVivo, Power BI, KoBoToolbox).
2. A **course platform** — visitors create an account, enrol in a
   course **Online** (self-paced, in-browser learning platform with
   quizzes and progress tracking) or **In-Person** (the team follows
   up to arrange a workshop), track progress, and download/share a
   **completion certificate** that anyone can verify publicly.
3. A **thesis editing service** — a 5-step request wizard with file
   upload, plus a live quote calculator whose rates are admin-editable.

Everything is managed from an **admin panel** (`pages/admin.html`),
available to accounts with `profiles.is_admin = true`.

---

## 2. Tech stack

| Layer | Technology |
|---|---|
| Frontend | Plain HTML/CSS/JavaScript. No framework, no build step, no bundler. |
| Backend | Node.js + Express (`server/`), ES modules |
| Database | PostgreSQL, hosted on Supabase |
| Auth | Supabase Auth (email + password, email confirmation required) |
| File storage | Supabase Storage (private buckets via signed URLs, public buckets for shareable files) |
| Transactional email | Resend |
| Hosting (configured) | Frontend: Netlify-style `_redirects` for clean URLs. API: `https://api.researchbridgeconsulting.com` (Render) |

**Why this split:** the frontend never talks to Postgres directly.
It talks to Supabase Auth directly (the standard pattern — the `anon`
key is meant to be public), and uploads avatars/certificates straight
to their own public Storage folders. All other data goes through the
Express API, which uses Supabase's `service_role` key — a privileged
key that must never reach the browser. See [§7](#7-authentication--authorization).

---

## 3. Repository structure

```
researchbridge/
├── index.html                   Homepage
├── _redirects                   Clean URLs (/pages/about, no .html) for Netlify
├── _headers                     Browser security headers, added by Netlify
├── 404.html                     "Page not found", shown by Netlify at any bad URL
├── sitemap.xml, robots.txt
├── css/
│   ├── style.css                Shared site-wide styles (navbar, footer, buttons,
│   │                             hero, dark mode, home sections — TOC at the top)
│   ├── course-page.css          The 8 course pages
│   └── service-page.css         The 4 service pages
├── js/
│   ├── main.js                  Loaded on every page (see §4)
│   ├── certificate-render.js    Draws the certificate (canvas + vector PDF + QR);
│   │                             shared by dashboard.html and verify-certificate.html
│   ├── receipt.js               Payment receipt PDF, for enrolment-detail
│   └── countries.js             Country list for signup and enrolment forms
├── images/, videos/              Static assets; images/icons.svg holds the line icons
├── pages/
│   ├── about, contact, terms     Info pages
│   ├── login, signup, forgot-password, reset-password   Auth pages
│   ├── dashboard                 Logged-in home: enrolments, progress,
│   │                             activity, certificates
│   ├── profile                   Name/phone/avatar, course lists
│   ├── enrol                     Enrolment form (Online / In-Person)
│   ├── enrolment-detail          One In-Person enrolment (venue, date, trainer, fee)
│   ├── learn                     Online learning platform
│   ├── feedback                  Feedback form after a training, opened from an email
│   ├── verify-certificate        Public certificate check by ID
│   ├── thesis-editing            Service page + quote calculator
│   ├── thesis-request            5-step thesis request wizard (file upload)
│   ├── data-analysis, research-design, capacity-building   Service pages
│   ├── admin                     Admin panel (see §4)
│   └── courses/                  excel, python, stata, spss, r, nvivo, powerbi, kobo
├── server/                       Express API (see §5)
│   ├── src/
│   │   ├── index.js              Entry point — CORS, proxy, rate limit, mounts routes
│   │   ├── config/supabaseClient.js   Server-side Supabase client (service_role)
│   │   ├── middleware/           requireAuth, optionalAuth, requireAdmin,
│   │   │                         verifyOnlineEnrolment, rateLimiters
│   │   ├── routes/               One file per resource (see §5.2)
│   │   └── lib/                  email.js, waitlist.js, onlineCourses.js,
│   │                             enrolmentProgress.js, courseNames.js, errors.js,
│   │                             errorAlerts.js
│   ├── backup/                   nightly backup, test restore and restore scripts (see BACKUPS.md)
│   ├── test/                     api, waitlist and email tests (see §5.5)
│   ├── .env.example              Template for required environment variables
│   └── .env                      Real secrets — gitignored, never commit
├── netlify/edge-functions/       training-preview.js (link previews, see §5.2)
├── .github/workflows/            weekly-reminder.yml, training-reminders.yml (see §9),
│                                 database-backup.yml (see BACKUPS.md)
└── supabase/
    └── migrations/                Every schema change, in order (see §6)
```

---

## 4. Frontend architecture

### No build step
Every page is a plain `.html` file with inline `<script>` blocks for
page-specific logic, plus `<script src="../js/main.js">` for shared
behaviour. To run it locally you just need a static file server (VS
Code's **Live Server** on port 5500 has been used throughout).

Internal links use **clean URLs** (`/pages/dashboard`, not
`dashboard.html`). `_redirects` makes that work on Netlify: old
`.html` URLs 301 to the clean one, and clean URLs are served the real
file via a 200 rewrite. Live Server resolves them locally.

### `js/main.js` — loaded on every page
- **Bootstraps the Supabase client** (`window.rbcSupabaseReady`, a
  Promise) with the public `anon` key. Page scripts
  `await window.rbcSupabaseReady` before touching Supabase.
- **Defines `window.rbcApiBaseUrl`** — auto-detects: `http://localhost:4000`
  on localhost/127.0.0.1, otherwise `https://api.researchbridgeconsulting.com`.
- **Session storage / "Remember me"** — sessions default to
  `sessionStorage` (closing the tab logs you out); ticking "Remember
  me" on login switches to `localStorage`.
- On every **`SIGNED_IN`** event: calls `POST /api/notifications/welcome`
  (sent once per account) and `POST /api/enrolments/claim` (links
  guest enrolments made with the same email to the account).
- On **logout**: calls `POST /api/notifications/check-progress`
  (motivational email for any unfinished online course, at most weekly), then signs out.
- Navbar auth state, course mega-menu, dark mode, mobile nav, search,
  cookie banner, scroll-reveal animations, back-to-top.

### Course pages
All 8 course pages share one structure: hero ("Enrol Now"), sticky
section nav, overview, instructor, outcomes, applications,
outline, FAQ, related courses. There's no pricing
section yet. They were built from a shared template, not a shared
component — **a structural edit to one almost always needs mirroring
across all 8.**

### The enrolment form (`pages/enrol.html`)
- Course dropdown includes the 8 real courses plus two catch-alls:
  **"Any course related to Data Analysis"** (`data-analysis-general`)
  and **"Other"** (`other`, which requires a free-text description,
  stored in `comments`). These are leads for the team, not real
  courses — they're hidden from the user's dashboard/profile and
  never count toward the one-online-course rule.
- **Online** requires being logged in (enforced in the UI).
- **In-Person** asks for one of the course's upcoming training dates, or
  "another date", which the team follows up to arrange. The question is
  hidden when none are scheduled.
- Shows the price: the chosen training's own fee, otherwise the course
  price for that mode.
- Reads `?course=`, `?mode=` and `?workshop=` to pre-fill (used by course-page and
  homepage CTAs).
- Requires accepting the Terms; optional marketing opt-in.

### The dashboard (`pages/dashboard.html`)
Shows the user's enrolments as cards (cancelled ones are hidden
everywhere — cards, stats, activity):

| Mode | Status | Card behaviour |
|---|---|---|
| Online | `confirmed` | Links to `learn?enrolment=<id>`; progress ring |
| Online | `confirmed` + 100% | Completed — not a link; certificate unlocked |
| Online | `pending` | Not clickable — "unlocks once confirmed" note |
| In-Person | any | Links to `enrolment-detail?id=<id>` |

Users can cancel their own enrolment from here (optional reason).

**Certificates:** each completed course (online at 100%, or in-person
and marked as completed by an admin) renders a certificate
(`js/certificate-render.js`) using the admin-editable settings from
`GET /api/certificates/settings`. It can be downloaded as an A4
vector PDF with a QR code, shared as an image (uploaded to the
public `certificates` bucket), or added to LinkedIn. The
certificate ID is the enrolment's UUID; `verify-certificate?id=…`
checks it via `GET /api/certificates/verify/:id`.

### The learning platform (`pages/learn.html`)
Sidebar of collapsible modules → lessons (✓ when done), a centre
panel for the selected lesson, and an animated progress ring.
- A lesson holds an ordered list of **materials**: video, document,
  image, or text.
- Lesson types: `document`, `video`, `exercise`, `exam`.
  Exercises/exams are graded server-side; questions may be single- or
  multi-answer. Exercises show per-question feedback, exams don't.
  Max **3 attempts** per quiz.
- **Modules unlock in order** — finish one to open the next.
- Remembers the last lesson viewed ("pick up where you left off") and
  video playback position.

### The admin panel (`pages/admin.html`)
Tabs, all backed by `/api/admin/*`:

| Tab | What it does |
|---|---|
| Enrolments | List/filter; confirm or cancel, reset quiz attempts, mark a student as paid or an in-person student as completed (each emails the student) |
| Messages | Contact-form messages; mark read/responded |
| Workshops | Create/edit/delete in-person workshop dates, each with an optional seat limit; shows seats taken |
| Course Content | Modules → lessons → materials (upload to `course-materials`) → quiz questions/options; email the waitlist once a course is open |
| Thesis Requests | View submissions, download files (signed URLs), update status |
| Course Prices | Set each course's in-person and online price (US$ per person); empty = not shown. Also the MTN MoMo code, account name and francs-per-dollar rate |
| Thesis Pricing | Edit the quote calculator's rate card |
| Certificate | Signer name/title/company, logo, signature, wording |

---

## 5. Backend architecture (`server/`)

### 5.1 Running it
```
cd server
npm install        # first time only
npm run dev        # auto-restarts on changes (or: npm start)
```
Needs `server/.env` (copy from `.env.example`). See §8.

`index.js` refuses to start without `CORS_ORIGIN` (no accidental
open CORS), sets Express `trust proxy` from `TRUST_PROXY`, applies a
general rate limit to all `/api` routes, and mounts the routers.

### 5.2 Route reference

All routes are under `/api`. Auth: **public**, **optional** (links
to the user if logged in), **required** (`requireAuth`, 401 without a
valid Supabase token), **admin** (`requireAuth` + `requireAdmin`, 403
unless `profiles.is_admin`). 🔒 = strict rate limit (10 per 15 min per IP).

| Method & Path | Auth | Purpose |
|---|---|---|
| `GET /health` | public | Server up *and* DB reachable |
| `GET /health/whoami` | required | Debug — echoes the authenticated user |
| `GET /auth/check-phone?phone=` 🔒 | public | Signup's duplicate-phone check |
| `GET /auth/me` | required | Caller's profile (name, phone, avatar, country, is_admin) |
| `PATCH /auth/me` | required | Update name/phone/avatar |
| `POST /enrolments` 🔒 | optional | Submit an enrolment (validation rules below) |
| `POST /enrolments/claim` | required | Link guest enrolments and thesis requests with the caller's exact email (case-insensitive) |
| `GET /enrolments/me` | required | Caller's enrolments + workshop + progress % (catch-alls hidden) |
| `GET /enrolments/:id` | required | One enrolment (ownership-checked) |
| `POST /enrolments/:id/cancel` | required | User cancels own enrolment; emails them |
| `GET /enrolments/:id/payment` | required | What the caller owes in RWF and where to pay, or where the payment stands |
| `POST /enrolments/:id/payment` 🔒 | required | Save the caller's MoMo transaction ID and alert the team |
| `GET /enrolments/:id/curriculum` | online* | Modules, lessons, completion, unlocks, last lesson, overall % |
| `GET /enrolments/:id/lessons/:lessonId` | online* | Lesson + materials (signed URLs); quiz questions **without** answers |
| `POST /enrolments/:id/lessons/:lessonId/video-position` | online* | Save playback position |
| `POST /enrolments/:id/lessons/:lessonId/complete` | online* | Mark a non-quiz lesson done |
| `POST /enrolments/:id/lessons/:lessonId/questions/:questionId/check` | online* | Check one answer (practice feedback) |
| `POST /enrolments/:id/lessons/:lessonId/submit-quiz` | online* | Grade a quiz server-side; max 3 attempts (admins can reset them from the Enrolments tab), best result kept |
| `POST /contact` 🔒 | public | Contact form |
| `GET /online-courses` | public | Slugs of courses open for online enrolment (those with at least one lesson) |
| `POST /online-courses/waitlist` 🔒 | public | Join a course's online waitlist; saved in `contact_messages` with category "Online course waitlist" |
| `GET /workshops?course=` | public | Upcoming workshops for one course, with `seats_left` (null = no limit, 0 = full) |
| `GET /workshops/:id` | public | One upcoming training with its `course_name`, for its page and link preview (404 once past or closed) |
| `GET /workshops/:id/calendar` | public | Calendar file; `?to=google` redirects to Google Calendar. Closed trainings too |
| `POST /workshops/:id/waitlist` 🔒 | public | Wait for a seat in a full training (409 `seatOpen: true` if there is one) |
| `GET /workshops/next` | public | Soonest upcoming workshop that isn't full (sliding training bar on public pages; homepage pop-up and card) |
| `POST /thesis-requests` 🔒 | optional | Thesis request with up to 5 files (PDF/Word, 20 MB each) |
| `GET /thesis-requests/me` | required | Caller's thesis requests, for the dashboard (never includes `admin_notes`) |
| `GET /course-prices` | public | Prices set by the admin; filled into every `data-course-price` element by `main.js` |
| `GET /thesis-pricing` | public | Quote calculator rates |
| `GET /certificates/settings` | public | Certificate signer/logo/wording |
| `GET /certificates/verify/:id` | public | Is this a genuine completed certificate? Returns only name, course, mode, date |
| `POST /reminders/trainings` | `CRON_SECRET` | Remind confirmed students of a training a week or a day away; called daily by GitHub Actions |
| `POST /reminders/pending-enrolments` | `CRON_SECRET` | Email the team every pending enrolment; called weekly by GitHub Actions |
| `POST /reminders/waitlists` | `CRON_SECRET` | Tell people waiting for a training about an open seat, if that failed earlier; called daily by GitHub Actions |
| `POST /reminders/payments` | `CRON_SECRET` | Remind confirmed students who haven't paid for an upcoming training; called daily by GitHub Actions |
| `GET /feedback/published` | public | Comments the team chose to show on the homepage: first name, course, rating, text |
| `GET /feedback/:enrolmentId` | public | The training a feedback form is about, and whether it is open, early or already done |
| `POST /feedback/:enrolmentId` 🔒 | public | Send feedback, once per enrolment; alerts the team |
| `POST /reminders/feedback` | `CRON_SECRET` | Ask students how a training that has just ended was; called daily by GitHub Actions |
| `/admin/*` | admin | Everything behind the admin panel tabs (see `routes/admin.js`) |

\* **online** = `requireAuth` + `verifyOnlineEnrolment`.

**Enrolment rules** (`POST /enrolments`): **Online** needs an account,
and a course with no lessons is refused (409 `waitlist: true`) so the
form offers its waitlist — adding a lesson opens the course; required fields include
`country` and `consentAccepted`; category/mode/level must match the
allowed lists; a logged-in user can't start a second **Online**
course while a real one is below 100% (catch-alls excluded); a
logged-in user can't apply twice In-Person for the same course
(409) unless the earlier one was cancelled.

**Payments** are by MTN MoMo, checked by hand; the site never moves
money. Once a place is confirmed, the student's Payment tab shows the
MoMo code and the fee in francs (the training's fee, else the course
price, × the admin's rate). A training fee that isn't a plain dollar or
franc amount is never guessed: the student is told the team will
contact them. The student sends their transaction ID, the team finds it
in the MoMo account, clicks "Mark as paid" and enters the amount
received, which sets `enrolments.paid_at` and `paid_amount_rwf`. The
database gives a receipt number (RBC-1001 onwards) the first time, kept
if it is undone and redone. The receipt is emailed, and `js/receipt.js`
makes the PDF in the browser. An ID used twice is flagged in the Enrolments tab.
Unpaid students are reminded twice (§9); nobody loses a seat automatically.

**Attendees** (admin Workshops tab) lists a training's confirmed students
with their payment, prints a sign-in sheet, and marks several as
completed, one request each.

**A page per training** (`pages/training.html?id=`) has its dates, time,
address, details and share buttons. Link previews (WhatsApp, Facebook)
don't run scripts, so `netlify/edge-functions/training-preview.js` puts
the course, date and venue in the page's head; if the API is slow or
fails, the page is sent with its general preview. Its `DEFAULT_*` texts
must match the page (tested).

**Postponing or cancelling a training** (Workshops tab,
`POST /admin/workshops/:id/move` and `/cancel`). Everyone who applied or
is waiting is emailed first and the change is saved after, so a failed
send changes nothing (except that a training being cancelled is already
closed) and can be retried without emailing anyone twice. Postponing also
clears the reminder dates, so reminders start again. Cancelling cancels
the applications; who to refund is listed under Attendees. Changing the
date with Edit emails nobody, and the page warns about that. A training
with applicants or a waitlist can't be deleted.

**Feedback** (`training_feedback`). The day after a training ends,
confirmed students get a personal link to `pages/feedback.html?id=`
(their enrolment ID; no login). The Feedback tab lists the answers. A
comment appears on the homepage only if its writer allowed it *and* an
admin shows it; the database enforces the first part.

**Waitlist for full trainings** (`workshop_waitlist`). When a seat opens
(a cancellation or a higher limit), everyone waiting is emailed once and
the first to apply gets it; no seat is held. Applying takes that email
off the list. When the training fills up again the others go back to
waiting, so they hear of the next seat too. This is separate from the
online waitlist, which is kept in `contact_messages`.

### 5.3 Middleware (`server/src/middleware/`)
- **`requireAuth.js`** — verifies `Authorization: Bearer <token>` via
  `supabase.auth.getUser(token)`, sets `req.user`.
- **`optionalAuth.js`** — same, but never rejects; leaves `req.user` unset.
- **`requireAdmin.js`** — after `requireAuth`; checks `profiles.is_admin`.
- **`verifyOnlineEnrolment.js`** — enrolment must belong to the
  caller, be `Online` and `confirmed`. Enforced server-side, so a
  pending enrolment's ID gets 403 even when called directly.
- **`rateLimiters.js`** — `generalLimiter` (200/15 min on all `/api`)
  and `strictLimiter` (10/15 min on public writes). Both skipped when
  `NODE_ENV=test`. They depend on `trust proxy` being right (§8) to
  see real visitor IPs.

### 5.4 Shared libs (`server/src/lib/`)
- **`enrolmentProgress.js`** — the one place "% complete" is
  calculated (finished lessons ÷ total lessons). `isLessonDone()`
  decides what's finished: quizzes and exams must be **passed**. Also stamps
  `enrolments.completed_at` the first time it sees 100% (used as the
  certificate date). Used by curriculum, dashboard, the
  one-online-course rule, and the motivational email.
- **`email.js`** — wraps Resend and defines every email template (§9).
  All form-supplied values are HTML-escaped (`esc()`) before going
  into email HTML. Failures are logged, never thrown.
- **`waitlist.js`** — counts and emails a course's waitlist. As people
  are emailed their message's category becomes "Online course waitlist
  (emailed)", so nobody is emailed twice; a failed email leaves them on
  the list. Marking a message responded doesn't take anyone off it. At most 50 per click.
- **`workshops.js`** — upcoming trainings with their seats left.
- **`trainingReminders.js`** — who is due a training reminder, and sending it once.
- **`paymentReminders.js`** — who hasn't paid for a training and is due a reminder.
- **`trainingInfo.js`** — how a training's date, time and map link are written in emails, and its calendar entry. `rbcTraining` in `js/main.js` words them the same way on the site.
- **`trainingWaitlist.js`** — waiting for a full training, and telling people when a seat opens. `updateTrainingWaitlist()` runs after anything that may change a training's seats.
- **`trainingChanges.js`** — moving or cancelling a training and telling everyone.
- **`remindOnce.js`** — marks a row before emailing, so repeated or overlapping runs email once.
- **`coursePrices.js`** — reads, checks and saves course prices.
- **`payments.js`** — MoMo settings, what an enrolment owes, its transaction ID, and its receipt.
- **`feedback.js`** — asking for feedback after a training, saving it, and choosing what the homepage shows.
- **`courseNames.js`** — slug → display name (see duplication note in §9).
- **`errors.js`** — `sendServerError()`: logs the real error, alerts
  the team, and returns a generic 500 so DB internals never reach the
  client.
- **`errorAlerts.js`** — `reportError()`: emails `ADMIN_EMAIL` about an
  unexpected error, at most once an hour per problem and five an hour
  in all. Called by `sendServerError()`, `/health`, and `index.js` (for
  errors no route handled, and just before a crash). It can't report
  the whole server or Resend being down.

### 5.5 Testing (`server/test/`)
Integration tests with Node's built-in runner (`node:test`). Run with
`npm test` from `server/`.

`npm test` spawns the real Express app (port 4099, so it won't clash
with a dev server on 4000) and sends real HTTP requests to the
Supabase project in `server/.env`. Each test creates throwaway
users/enrolments/content and deletes them afterward.

Covered (70 tests): postponing and cancelling a training, MoMo payments, receipts, feedback after a training, training details, calendar entries and link previews, training waitlists, payment reminders, seat limits, training reminders, course prices, group emails, error alerts, in-person completion and certificates, past training dates, the weekly limit on progress reminders, emailing the waitlist, the weekly reminder, the online waitlist and account requirement, team alert and thesis status emails, thesis
request privacy, failed quizzes not counting towards completion, resetting quiz attempts, phone-duplicate check, profile update, enrolment
validation, the one-online-course rule (including that catch-alls
don't block it), cancelling, duplicate in-person blocking, guest
claim exact-email matching, cross-user isolation, the confirmed-status
gate, curriculum/progress, resume tracking, video position, quiz
grading, and answer-leak prevention.

Not covered: admin routes, thesis pricing, certificates,
workshops, and actual email delivery.

**When the schema changes, update the tests' direct inserts too** —
they write to tables like `lessons` and `lesson_materials` directly.

---

## 6. Database schema (Supabase Postgres)

Every change is a migration in `supabase/migrations/`, applied in
filename order via the Supabase SQL Editor. **Never edit an applied
migration** — write a new one.

| Migration | What it did |
|---|---|
| `20260703092622_init_schema` | `profiles`, `enrolments`, `contact_messages`; RLS on, no client policies |
| `20260703121437_grant_service_role_privileges` | Explicit `GRANT`s for `service_role` (RLS alone doesn't grant access) |
| `20260703142404_add_workshops_and_simplify_mode` | `workshops` table; mode → `Online` / `In-Person`; `enrolments.workshop_id` |
| `20260703152007_add_learning_platform` | `course_modules`, `lessons`, `quiz_questions`, `quiz_options`, `lesson_progress` |
| `20260703175243_add_welcome_email_tracking` | `profiles.welcome_email_sent_at` |
| `20260704201253_add_enrolment_cancellation` | `enrolments.cancellation_reason`, `cancelled_at` |
| `20260704231000_add_last_lesson_tracking` | `enrolments.last_lesson_id`, `last_viewed_at` |
| `20260704233000_add_video_position_tracking` | `lesson_progress.last_position_seconds` |
| `20260705120000_add_avatars_storage_bucket` | Public `avatars` bucket; users write only their own folder |
| `20260708190000_add_admin_flag` | `profiles.is_admin` (default false) |
| `20260709120000_add_lesson_materials` | `lesson_materials` table; moved content off `lessons` (dropped `content_url`/`content_body`) |
| `20260709150000_add_quiz_attempts_tracking` | `lesson_progress.quiz_attempts` |
| `20260710120000_add_thesis_requests` | `thesis_requests` table; private `thesis-submissions` bucket |
| `20260711090000_add_thesis_request_service_fields` | `service_type`, `page_count`, `payment_method` |
| `20260712090000_add_thesis_pricing_settings` | `thesis_pricing_settings` (singleton row, id = 1) |
| `20260713090000_add_enrolment_completed_at` | `enrolments.completed_at` |
| `20260714090000_add_country_consent_marketing` | `country`, `marketing_opt_in`, `consent_accepted_at` on profiles and enrolments |
| `20260714120000_add_certificates_storage_bucket` | Public `certificates` bucket; users write only their own folder |
| `20260715120000_add_certificate_settings` | `certificate_settings` (singleton); public `site-assets` bucket |
| `20261230120000_add_course_prices` | `course_prices`, one row per course |
| `20261230160000_course_prices_in_usd` | Prices in US dollars; the RWF columns are no longer used |
| `20261231120000_add_workshop_seats_and_reminders` | `workshops.seats`, enforced by a trigger on `enrolments` (every application that isn't cancelled holds a seat); `enrolments.week_reminder_at` and `day_reminder_at` |
| `20261231180000_add_momo_payments` | `payment_settings` (singleton, id = 1); `enrolments.payment_reference`, `payment_amount_rwf`, `payment_submitted_at`, `paid_at` |
| `20270101120000_add_payment_reminders` | `enrolments.confirmed_at`, `payment_reminder_at`, `last_payment_reminder_at` |
| `20270102120000_add_training_waitlist` | `workshop_waitlist` (one row per email and training; deleted with the training) |
| `20270102180000_add_training_details` | `workshops.end_date`, `start_time`, `end_time` (Kigali time), `address`, `details`; all optional |
| `20270103120000_add_receipts_and_feedback` | `enrolments.paid_amount_rwf`, `receipt_number` (set by a trigger), `feedback_requested_at`; `training_feedback` (one row per enrolment) |

### Key tables
- **`profiles`** — one per auth user. `full_name`, `phone`, `country`,
  `avatar_url`, `is_admin`, `marketing_opt_in`, `consent_accepted_at`,
  `welcome_email_sent_at`. Created by the `handle_new_user` trigger
  from signup metadata.
- **`enrolments`** — online or in-person, guest (`user_id` null) or
  logged-in. `course_slug`, `mode`, `status` (`pending` / `confirmed`
  / `cancelled`, set from the admin panel), `workshop_id`, contact
  fields, `comments`, cancellation fields, `last_lesson_id`,
  `completed_at`. Its `id` doubles as the certificate ID.
- **`workshops`** — `course_slug`, `venue`, `start_date`,
  `trainer_name`, `fee`, `status` (`upcoming` / `closed`).
- **`course_modules` → `lessons` → `lesson_materials`**, and
  **`lessons` → `quiz_questions` → `quiz_options`** — course content.
  Material `content_url` is a full `http…` URL or a path in the
  private `course-materials` bucket (signed on read).
- **`lesson_progress`** — per (user, enrolment, lesson): `completed`,
  `quiz_score`, `quiz_passed`, `quiz_attempts`, `last_position_seconds`.
  `completed` is also set when a quiz is submitted but failed, so use
  `isLessonDone()` (§5.4) to tell whether a lesson counts.
- **`contact_messages`**, **`thesis_requests`** — form submissions with
  a triage `status`.
- **`thesis_pricing_settings`**, **`certificate_settings`** — singleton
  settings rows (id = 1).

### Storage buckets
| Bucket | Access | Used for |
|---|---|---|
| `course-materials` | private, signed URLs | Lesson documents/images (**not created by a migration** — create it manually on a fresh project) |
| `thesis-submissions` | private, signed URLs | Uploaded thesis files |
| `avatars` | public read; user writes own folder | Profile photos |
| `certificates` | public read; user writes own folder | Shared certificate images |
| `site-assets` | public read; server writes | Certificate logo/signature |

### Access model
RLS is enabled everywhere with **no table policies for
`anon`/`authenticated`**. The frontend never queries tables directly —
only the Express backend (service_role) can. Every access rule lives
in one place: the API. The only client-side writes are to users' own
folders in the public `avatars` and `certificates` buckets, guarded
by Storage policies.

---

## 7. Authentication & authorization

- **Signup/login go frontend → Supabase Auth directly**, not via Express.
- **Email confirmation is required** (Supabase sends it). The link
  redirects to the site with the session in the URL; the SDK picks
  it up, so the visitor is logged in straight away.
- Password reset: `forgot-password` → Supabase email → `reset-password`.
- **Two Supabase keys, two trust levels:**
  - `anon` — public, embedded in `js/main.js` (and the tests).
  - `service_role` — only in `server/.env`. Bypasses RLS. If it
    leaks, treat it as a full database compromise and rotate it.
- **Admin access** is `profiles.is_admin`, set by hand in the Supabase
  Table Editor. No signup path can set it.
- Express never sees passwords.

---

## 8. Environment variables (`server/.env`)

`server/.env.example` is the authoritative template.

| Variable | Notes |
|---|---|
| `PORT` | Default 4000 |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase Dashboard → Project Settings → API |
| `CORS_ORIGIN` | Allowed frontend origin(s), comma-separated. Server won't start without it |
| `TRUST_PROXY` | Proxy hops in front of the API, so rate limits see real IPs. Default 1 (Render); 0 if exposed directly |
| `RESEND_API_KEY` | resend.com → API Keys. Unset = emails skipped (logged) |
| `EMAIL_FROM` | Sender. The sandbox default only delivers to the Resend account's own address — see §9 |
| `SITE_URL` | Base URL for links in emails. Defaults to the production site; set it to your local URL when testing emails |
| `ADMIN_EMAIL` | Where new enrolment, contact, thesis request and error alerts go, and replies to group emails. Unset = alerts skipped |
| `CRON_SECRET` | Any long random value; the same one goes in the GitHub repository secrets. Unset = no weekly, training or payment reminders |

---

## 9. Email system (Resend)

All templates live in `server/src/lib/email.js`:

| Email | Triggered by |
|---|---|
| Welcome | First sign-in → `POST /notifications/welcome` (once per account) |
| Enrolment received | Every `POST /enrolments` (custom wording for the two catch-alls; cross-sells the next workshop) |
| New enrolment alert (to team) | Every `POST /enrolments`, sent to `ADMIN_EMAIL` |
| New contact message alert (to team) | Every `POST /contact` and new waitlist sign-up, sent to `ADMIN_EMAIL` |
| New thesis request alert (to team) | Every `POST /thesis-requests`, sent to `ADMIN_EMAIL` (documents are never attached) |
| Enrolment confirmed | Admin sets status to `confirmed` |
| Enrolment cancelled | User cancels, or admin sets `cancelled` (wording differs) |
| Thesis request received | Every `POST /thesis-requests` |
| Thesis status update | Admin changes a request to in progress, completed or cancelled |
| Course now open | Admin clicks "Email the waitlist" in Course Content |
| Quiz attempts reset | Admin resets a student's attempts (confirmed enrolments only) |
| Feedback request | Daily, by the same workflow: confirmed students, the day after their training ends (up to a week late if runs were missed), once each |
| Training reminder | Daily, by `.github/workflows/training-reminders.yml`: confirmed students, a week before and the day before an upcoming (not closed) training |
| Payment reminder | Same daily workflow: confirmed students who haven't paid or sent an ID, 3 days after confirmation and 3 days before the training. Only while the MoMo details are set and the fee is readable |
| Seat open | A seat opens in a training with a waitlist; the daily workflow retries any that failed |
| Pending enrolments (to team) | Mondays, by `.github/workflows/weekly-reminder.yml`; nothing is sent if none are pending |
| Message to chosen students | Admin ticks rows in the Enrolments tab and writes it (50 enrolments at most); replies go to `ADMIN_EMAIL`, which gets a copy. Sent as one batch with a request id, so a retry within 24 hours can't email anyone twice |
| Error alert (to team) | An unexpected server error (see `errorAlerts.js` in §5.4) |
| Certificate ready | Admin marks an in-person enrolment as completed |
| Motivational nudge | Logout while an Online + Confirmed course with lessons is below 100%; at most once a week (`progress_reminder_at` in the account's `app_metadata`) |

**Current limitation:** until a sending domain is verified on Resend,
email only reaches the Resend account's own address. Verifying needs
DNS access to the real domain.

**Known duplication:** the course slug → name map exists in
`server/src/lib/courseNames.js` and inline in `index.html`,
`enrol.html`, `dashboard.html`, `learn.html`, `enrolment-detail.html`,
`profile.html`, and `admin.html` — a consequence of having no
frontend build step. Adding a course means updating all of them,
plus a new course page, `_redirects`, and `sitemap.xml`. Course pages,
the catalogue and the homepage also describe themselves to search
engines in a JSON-LD block in `<head>`; keep it matching the page.

---

## 10. What's not built yet

- **Card payments.** Only MTN MoMo, checked by hand (§5.2). Cards need
  a payment provider's hosted checkout. Paying isn't required to open an
  online course. Thesis requests record a preferred payment method only;
  the team follows up by hand.
- **Real course pricing** on the course pages.
- **Test coverage** for admin, thesis pricing, certificate and
  workshop routes (§5.5).
- **Resend domain verification** (§9).
- **Deployment check.** The code is configured for Netlify +
  `api.researchbridgeconsulting.com`; confirm both are live and that
  `CORS_ORIGIN`, `SITE_URL` and `TRUST_PROXY` are set on the host.
