# ResearchBridge Consulting

Website + course platform for ResearchBridge Consulting: marketing
and service pages, 8 course pages, user accounts, course enrolment
(online self-paced or in-person), an in-browser learning platform
with quizzes and progress tracking, verifiable completion
certificates, a thesis editing request service, an admin panel, and
transactional email.

**For the full picture — pages, API routes, database schema, auth,
storage, email — see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).**
This file is just enough to get it running locally.

## Stack

Static HTML/CSS/JS frontend (no build step) + Node/Express API +
Supabase (Postgres, Auth, Storage) + Resend (email).

## Running it locally

You need **two things running at once**: the static frontend and the
Express API.

### 1. Frontend
Serve the repo root with any static file server — during development
this has been **VS Code's Live Server extension** on port 5500. Plain
`file://` won't work; the API calls need a real HTTP origin for CORS.
On localhost the frontend automatically calls the API at
`http://localhost:4000`.

### 2. Backend
```
cd server
npm install
cp .env.example .env      # then fill in real values, see below
npm run dev               # or: npm start
```
Confirm it's up:
```
curl http://localhost:4000/api/health
# {"status":"ok","db":"connected"}
```

### Environment variables
Copy `server/.env.example` to `server/.env` and fill in:
- `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` — Supabase Dashboard → Project Settings → API. **Never commit this file** — the service_role key bypasses all database security.
- `CORS_ORIGIN` — must match where the frontend is served from (e.g. `http://127.0.0.1:5500,http://localhost:5500` for Live Server). The server refuses to start without it.
- `RESEND_API_KEY` / `EMAIL_FROM` — resend.com → API Keys. Without these, emails are skipped (logged, not sent) rather than failing.
- `SITE_URL` — base URL for links inside emails; set it to your local frontend URL when testing emails.
- `ADMIN_EMAIL` — where new enrolment, contact, thesis request and server error alerts go (optional).
- `CRON_SECRET` — any long random value, also added as a GitHub repository secret, for the weekly pending-enrolments email and the training reminders (optional).
- `TRUST_PROXY` — leave at `1` when deployed behind Render or a similar proxy.

### Database
Schema lives in `supabase/migrations/`, applied in filename order via
the Supabase SQL Editor (paste each file's contents and run — the
Supabase CLI's `db push` had issues in this project's setup). On a
fresh Supabase project, run every migration in order, then create a
private Storage bucket named `course-materials` by hand (no
migration creates it).

### Running the tests
```
cd server
npm test
```
This spawns its own copy of the server on port 4099 (safe to run
alongside your dev server) and sends real requests to your Supabase
project, using throwaway test data that it cleans up afterward.
Needs `server/.env` filled in first. See
[docs/ARCHITECTURE.md §5.5](docs/ARCHITECTURE.md#55-testing-servertest)
for what's covered.

## Admin

Day-to-day admin work happens in the **admin panel** at
`/pages/admin`: enrolments, contact messages, workshops, course
content (modules, lessons, materials, quizzes), thesis requests,
thesis pricing, and certificate settings.

To give an account admin access, set `profiles.is_admin = true` for
it in the Supabase **Table Editor** — there's no way to do this from
the site itself.

## Deployment

The code is set up for the frontend on Netlify (`_redirects` provides
clean URLs without `.html`) and the API at
`https://api.researchbridgeconsulting.com` (Render). On the API host,
set every variable from `.env.example`, with `CORS_ORIGIN` and
`SITE_URL` pointing at the live site. Email to real users needs a
verified sending domain on Resend.
