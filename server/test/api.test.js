// Integration tests against a real (test) Supabase project — the
// same one server/.env points to. These hit the actual database,
// so they create their own throwaway users/enrolments/content and
// clean up after themselves; they don't touch anything a real user
// created.
//
// Run with: npm test
// (spawns the Express server itself — no need to start it manually.)

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';
import 'dotenv/config';
import { supabase as serverSupabase } from '../src/config/supabaseClient.js';

// Same public anon key already embedded in js/main.js — safe to
// duplicate here, it's not a secret (see docs/ARCHITECTURE.md §7).
const SUPABASE_URL = 'https://ztrokpqlinqezmnicrpi.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inp0cm9rcHFsaW5xZXptbmljcnBpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODMwNjYzNDEsImV4cCI6MjA5ODY0MjM0MX0.Tkd234JkFGvdIQFIsj1DjLJxEj6oVyi5mJZTORbvFl0';

const TEST_PORT = 4099; // separate from the dev server's default 4000
const API = `http://localhost:${TEST_PORT}`;

let serverProcess;
let serverLog = '';

before(async () => {
  serverProcess = spawn(process.execPath, ['src/index.js'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, PORT: String(TEST_PORT), NODE_ENV: 'test',
      // No key = emails are logged instead of sent, so a test run never
      // mails the team or the made-up test addresses.
      RESEND_API_KEY: '', ADMIN_EMAIL: 'team@example.org', CRON_SECRET: 'test-cron-secret' },
  });
  serverProcess.stdout.on('data', (chunk) => { serverLog += chunk; });
  serverProcess.stderr.on('data', (chunk) => { serverLog += chunk; });

  // Wait for the server to actually accept connections rather than a
  // fixed sleep — poll the health endpoint.
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const res = await fetch(`${API}/api/health`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('Test server did not become healthy in time.');
});

// Tests tidy up as they go, but a failing one stops before it gets that
// far — this removes whatever it left behind in the shared database.
const createdUserIds = new Set();
const createdModuleIds = new Set();

after(async () => {
  serverProcess.kill();
  if (createdModuleIds.size) {
    await serverSupabase.from('course_modules').delete().in('id', [...createdModuleIds]);
  }
  for (const userId of [...createdUserIds]) {
    await serverSupabase.from('thesis_requests').delete().eq('user_id', userId);
    await serverSupabase.from('enrolments').delete().eq('user_id', userId);
    await deleteTestUser(userId);
  }
});

// ── Test helpers ──
async function createTestUser(overrides = {}, emailPrefix = 'rbc-test') {
  const email = `${emailPrefix}-${Date.now()}-${Math.random().toString(36).slice(2)}@gmail.com`;
  const password = 'TestPassword123!';
  const { data } = await serverSupabase.auth.admin.createUser({
    email, password, email_confirm: true,
    user_metadata: { full_name: 'Test User', ...overrides },
  });
  createdUserIds.add(data.user.id);
  const anon = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const { data: signIn } = await anon.auth.signInWithPassword({ email, password });
  return {
    userId: data.user.id,
    email,
    authHeader: { Authorization: `Bearer ${signIn.session.access_token}` },
  };
}

async function deleteTestUser(userId) {
  const { error } = await serverSupabase.auth.admin.deleteUser(userId);
  if (!error) createdUserIds.delete(userId);
}

// ── AUTH ──
describe('auth', () => {
  test('check-phone reports false for an unused number, true once registered', async () => {
    const phone = `+250700${Date.now().toString().slice(-6)}`;

    const before = await (await fetch(`${API}/api/auth/check-phone?phone=${encodeURIComponent(phone)}`)).json();
    assert.equal(before.exists, false);

    const { data: user } = await serverSupabase.auth.admin.createUser({
      email: `rbc-phonetest-${Date.now()}@gmail.com`,
      password: 'TestPassword123!', email_confirm: true,
      user_metadata: { full_name: 'Phone Test', phone },
    });

    const after = await (await fetch(`${API}/api/auth/check-phone?phone=${encodeURIComponent(phone)}`)).json();
    assert.equal(after.exists, true);

    await deleteTestUser(user.user.id);
  });

  test('check-phone requires the phone query parameter', async () => {
    const res = await fetch(`${API}/api/auth/check-phone`);
    assert.equal(res.status, 400);
  });

  test('GET /api/auth/me returns the profile, PATCH updates name and phone', async () => {
    const user = await createTestUser();

    const before = await (await fetch(`${API}/api/auth/me`, { headers: user.authHeader })).json();
    assert.equal(before.fullName, 'Test User');
    assert.equal(before.avatarUrl, null);

    const newPhone = `+250700${Date.now().toString().slice(-6)}`;
    const patchRes = await fetch(`${API}/api/auth/me`, {
      method: 'PATCH', headers: { ...user.authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Updated Name', phone: newPhone }),
    });
    assert.equal(patchRes.status, 200);
    const patched = await patchRes.json();
    assert.equal(patched.fullName, 'Updated Name');
    assert.equal(patched.phone, newPhone);

    const after = await (await fetch(`${API}/api/auth/me`, { headers: user.authHeader })).json();
    assert.equal(after.fullName, 'Updated Name');

    await deleteTestUser(user.userId);
  });

  test('PATCH /api/auth/me rejects a phone number already used by another account', async () => {
    const phone = `+250700${Date.now().toString().slice(-6)}`;
    const userA = await createTestUser({ phone });
    const userB = await createTestUser();

    const res = await fetch(`${API}/api/auth/me`, {
      method: 'PATCH', headers: { ...userB.authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone }),
    });
    assert.equal(res.status, 409);

    await deleteTestUser(userA.userId);
    await deleteTestUser(userB.userId);
  });

  test('GET /api/auth/me requires authentication', async () => {
    const res = await fetch(`${API}/api/auth/me`);
    assert.equal(res.status, 401);
  });
});

// ── ENROLMENTS ──
describe('enrolments', () => {
  // A course only takes online enrolments once it has a lesson.
  async function addTestLesson(courseSlug) {
    const { data: mod } = await serverSupabase.from('course_modules').insert({
      course_slug: courseSlug, title: 'Test Module', order_index: 999,
    }).select().single();
    createdModuleIds.add(mod.id);
    await serverSupabase.from('lessons').insert({
      module_id: mod.id, title: 'Test Lesson', type: 'document', order_index: 1,
    });
    return mod.id;
  }
  let excelModuleId;
  before(async () => { excelModuleId = await addTestLesson('excel'); });
  after(async () => { await serverSupabase.from('course_modules').delete().eq('id', excelModuleId); });

  test('online enrolment needs an account, and a course without lessons offers the waitlist', async () => {
    const enrol = (courseSlug) => fetch(`${API}/api/enrolments`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        courseSlug, firstName: 'A', lastName: 'B', email: 'guest@example.org', phone: '+250700000000',
        country: 'Rwanda', consentAccepted: true, category: 'Individual', mode: 'Online', level: 'Complete Beginner',
      }),
    });
    assert.equal((await enrol('excel')).status, 401, 'guests cannot enrol online');

    const open = await (await fetch(`${API}/api/online-courses`)).json();
    assert.ok(open.includes('excel'));
    const closed = ['kobo', 'nvivo', 'powerbi', 'spss', 'r'].find((slug) => !open.includes(slug));
    if (closed) {
      const res = await enrol(closed);
      assert.equal(res.status, 409);
      assert.equal((await res.json()).waitlist, true);
    }
  });

  test('joining the waitlist needs no account, and joining twice is saved once', async () => {
    const email = `waitlist-${Date.now()}@example.org`;
    const join = (body) => fetch(`${API}/api/online-courses/waitlist`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ courseSlug: 'kobo', firstName: 'A', lastName: 'B', email, ...body }),
    });
    try {
      assert.equal((await join({ courseSlug: 'other' })).status, 400);
      assert.equal((await join({ email: 'not-an-email' })).status, 400);
      assert.equal((await join()).status, 201);
      assert.equal((await join({ email: email.toUpperCase() })).status, 201);
      const { data } = await serverSupabase.from('contact_messages').select('*').eq('email', email);
      assert.equal(data.length, 1);
      assert.equal(data[0].service_interest, 'KoBoToolbox for Data Collection');
    } finally {
      await serverSupabase.from('contact_messages').delete().eq('email', email);
    }
  });

  test('rejects a submission missing required fields', async () => {
    const res = await fetch(`${API}/api/enrolments`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ courseSlug: 'excel' }),
    });
    assert.equal(res.status, 400);
  });

  test('rejects an invalid category/mode/level', async () => {
    const base = {
      courseSlug: 'excel', firstName: 'A', lastName: 'B',
      email: 'a@example.org', phone: '+250700000000', country: 'Rwanda', consentAccepted: true,
      category: 'Individual', mode: 'Online', level: 'Complete Beginner',
    };
    for (const bad of [{ category: 'Not A Real Category' }, { mode: 'Carrier Pigeon' }, { level: 'Wizard' }]) {
      const res = await fetch(`${API}/api/enrolments`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...base, ...bad }),
      });
      assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(bad)}`);
    }
  });

  test('blocks a second active Online enrolment until the first reaches 100%, then allows it', async () => {
    const user = await createTestUser();
    const { data: mod } = await serverSupabase.from('course_modules').insert({
      course_slug: 'python', title: 'Test Module', order_index: 999,
    }).select().single();
    createdModuleIds.add(mod.id);
    const { data: lesson } = await serverSupabase.from('lessons').insert({
      module_id: mod.id, title: 'Test Lesson', type: 'document', order_index: 1,
    }).select().single();
    await serverSupabase.from('lesson_materials').insert({
      lesson_id: lesson.id, type: 'text', content_body: 'x', order_index: 1,
    });

    const enrol = (courseSlug, mode) => fetch(`${API}/api/enrolments`, {
      method: 'POST', headers: { ...user.authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        courseSlug, firstName: 'A', lastName: 'B', email: user.email, phone: '+250700000000', country: 'Rwanda', consentAccepted: true,
        category: 'Individual', mode, level: 'Complete Beginner',
      }),
    });

    const first = await enrol('python', 'Online');
    assert.equal(first.status, 201);
    const firstData = await first.json();

    const second = await enrol('excel', 'Online');
    assert.equal(second.status, 400, 'a second incomplete online enrolment should be blocked');

    // The learning platform only unlocks once an admin confirms the
    // enrolment (verifyOnlineEnrolment checks status, not just mode)
    // — simulate that admin action before interacting with lessons.
    await serverSupabase.from('enrolments').update({ status: 'confirmed' }).eq('id', firstData.id);

    const completeRes = await fetch(`${API}/api/enrolments/${firstData.id}/lessons/${lesson.id}/complete`, {
      method: 'POST', headers: user.authHeader,
    });
    if (!completeRes.ok) console.log('DEBUG complete failed:', completeRes.status, await completeRes.text());

    const third = await enrol('excel', 'Online');
    if (third.status !== 201) console.log('DEBUG third enrol failed:', third.status, await third.clone().text());
    assert.equal(third.status, 201, 'should be allowed once the first course hits 100%');

    await serverSupabase.from('course_modules').delete().eq('id', mod.id);
    await serverSupabase.from('enrolments').delete().eq('user_id', user.userId);
    await deleteTestUser(user.userId);
  });

  test('stopping an incomplete Online enrolment unblocks a new one immediately', async () => {
    const user = await createTestUser();
    const pythonModuleId = await addTestLesson('python');

    const enrol = (courseSlug) => fetch(`${API}/api/enrolments`, {
      method: 'POST', headers: { ...user.authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        courseSlug, firstName: 'A', lastName: 'B', email: user.email, phone: '+250700000000', country: 'Rwanda', consentAccepted: true,
        category: 'Individual', mode: 'Online', level: 'Complete Beginner',
      }),
    });

    const first = await enrol('python');
    assert.equal(first.status, 201);
    const firstData = await first.json();

    const blocked = await enrol('excel');
    assert.equal(blocked.status, 400, 'a second incomplete online enrolment should be blocked');

    const cancelRes = await fetch(`${API}/api/enrolments/${firstData.id}/cancel`, {
      method: 'POST', headers: { ...user.authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(cancelRes.status, 200);

    const afterCancel = await enrol('excel');
    assert.equal(afterCancel.status, 201, 'cancelling the incomplete course should unblock a new one');

    await serverSupabase.from('enrolments').delete().eq('user_id', user.userId);
    await serverSupabase.from('course_modules').delete().eq('id', pythonModuleId);
    await deleteTestUser(user.userId);
  });

  test('blocks a duplicate In-Person application for the same course, unblocks after cancellation', async () => {
    const user = await createTestUser();
    const { data: workshop } = await serverSupabase.from('workshops').insert({
      course_slug: 'nvivo', venue: 'Test Venue', start_date: '2099-01-01', // far off, so the live site never shows it as next
      trainer_name: 'Test Trainer', fee: '$100',
    }).select().single();

    const apply = () => fetch(`${API}/api/enrolments`, {
      method: 'POST', headers: { ...user.authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        courseSlug: 'nvivo', firstName: 'A', lastName: 'B', email: user.email, phone: '+250700000000', country: 'Rwanda', consentAccepted: true,
        category: 'Individual', mode: 'In-Person', level: 'Complete Beginner', workshopId: workshop.id,
      }),
    });

    const first = await apply();
    assert.equal(first.status, 201);
    const firstData = await first.json();

    const second = await apply();
    assert.equal(second.status, 409);
    const secondData = await second.json();
    assert.equal(secondData.existingEnrolmentId, firstData.id);

    await serverSupabase.from('enrolments').update({ status: 'cancelled' }).eq('id', firstData.id);

    const third = await apply();
    assert.equal(firstData.workshop_id, workshop.id, 'linked to the training applied for');
    assert.equal(third.status, 201, 'should be allowed again after the prior application was cancelled');

    await serverSupabase.from('workshops').delete().eq('id', workshop.id);
    await serverSupabase.from('enrolments').delete().eq('user_id', user.userId);
    await deleteTestUser(user.userId);
  });

  test('a user can stop their own enrolment, with an optional reason, but not someone else\'s', async () => {
    const user = await createTestUser();
    const { data: enrolment } = await serverSupabase.from('enrolments').insert({
      user_id: user.userId, course_slug: 'excel', first_name: 'A', last_name: 'B',
      email: user.email, phone: '+250700000000', category: 'Individual',
      mode: 'Online', level: 'Complete Beginner',
    }).select().single();

    const cancelRes = await fetch(`${API}/api/enrolments/${enrolment.id}/cancel`, {
      method: 'POST', headers: { ...user.authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Changed my mind' }),
    });
    const cancelData = await cancelRes.json();
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelData.status, 'cancelled');
    assert.equal(cancelData.cancellation_reason, 'Changed my mind');
    assert.ok(cancelData.cancelled_at);

    const repeatRes = await fetch(`${API}/api/enrolments/${enrolment.id}/cancel`, {
      method: 'POST', headers: { ...user.authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(repeatRes.status, 400, 'cancelling an already-cancelled enrolment should be rejected');

    const { data: enrolment2 } = await serverSupabase.from('enrolments').insert({
      user_id: user.userId, course_slug: 'stata', first_name: 'A', last_name: 'B',
      email: user.email, phone: '+250700000000', category: 'Individual',
      mode: 'Online', level: 'Complete Beginner',
    }).select().single();
    const otherUser = await createTestUser();
    const unauthorizedRes = await fetch(`${API}/api/enrolments/${enrolment2.id}/cancel`, {
      method: 'POST', headers: { ...otherUser.authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(unauthorizedRes.status, 404, 'another user should not be able to cancel this enrolment');

    await serverSupabase.from('enrolments').delete().eq('user_id', user.userId);
    await deleteTestUser(user.userId);
    await deleteTestUser(otherUser.userId);
  });

  test('an Online "Other" enrolment never blocks enrolling in a real online course', async () => {
    const user = await createTestUser();

    const enrol = (courseSlug, extra = {}) => fetch(`${API}/api/enrolments`, {
      method: 'POST', headers: { ...user.authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        courseSlug, firstName: 'A', lastName: 'B', email: user.email, phone: '+250700000000', country: 'Rwanda', consentAccepted: true,
        category: 'Individual', mode: 'Online', level: 'Complete Beginner', ...extra,
      }),
    });

    const other = await enrol('other', { comments: 'Something not on the list' });
    assert.equal(other.status, 201);

    const real = await enrol('excel');
    assert.equal(real.status, 201, 'a 0%-forever catch-all enrolment should not count as an unfinished course');

    await serverSupabase.from('enrolments').delete().eq('user_id', user.userId);
    await deleteTestUser(user.userId);
  });

  test('claiming guest enrolments matches the email exactly (case-insensitive), with no wildcards', async () => {
    // "_" is a single-character wildcard in ILIKE — this user's email
    // must not pick up a guest enrolment for a different address that
    // only differs in that position.
    const user = await createTestUser({}, 'rbc_test');
    const decoyEmail = user.email.replace('rbc_test', 'rbcXtest');

    const guestRow = (email) => ({
      user_id: null, course_slug: 'excel', first_name: 'A', last_name: 'B',
      email, phone: '+250700000000', category: 'Individual',
      mode: 'In-Person', level: 'Complete Beginner',
    });
    const { data: rows } = await serverSupabase.from('enrolments')
      .insert([guestRow(user.email.toUpperCase()), guestRow(decoyEmail)])
      .select('id, email');
    const mine = rows.find((r) => r.email === user.email.toUpperCase());
    const decoy = rows.find((r) => r.email === decoyEmail);

    try {
      const res = await fetch(`${API}/api/enrolments/claim`, { method: 'POST', headers: user.authHeader });
      assert.equal(res.status, 200);
      assert.equal((await res.json()).claimed, 1);

      const { data: after } = await serverSupabase.from('enrolments')
        .select('id, user_id').in('id', [mine.id, decoy.id]);
      assert.equal(after.find((r) => r.id === mine.id).user_id, user.userId, 'own guest enrolment should be claimed');
      assert.equal(after.find((r) => r.id === decoy.id).user_id, null, 'another address must not be claimed');
    } finally {
      await serverSupabase.from('enrolments').delete().in('id', [mine.id, decoy.id]);
      await deleteTestUser(user.userId);
    }
  });
});

// ── TEAM ALERTS ──
describe('team alerts', () => {
  async function waitForLog(text) {
    for (let i = 0; i < 40 && !serverLog.includes(text); i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(serverLog.includes(text), `expected the server to log: ${text}`);
  }

  test('the weekly reminder needs its secret, and reports an email that was not sent', async () => {
    const remind = (headers) => fetch(`${API}/api/reminders/pending-enrolments`, { method: 'POST', headers });
    assert.equal((await remind()).status, 401);
    assert.equal((await remind({ Authorization: 'Bearer wrong' })).status, 401);
    // Only refused here: a real run could reach real students.
    assert.equal((await fetch(`${API}/api/reminders/trainings`, { method: 'POST' })).status, 401);
    assert.equal((await fetch(`${API}/api/reminders/payments`, { method: 'POST' })).status, 401);
    assert.equal((await fetch(`${API}/api/reminders/waitlists`, { method: 'POST' })).status, 401);

    const { data: enrolment } = await serverSupabase.from('enrolments').insert({
      course_slug: 'stata', first_name: 'A', last_name: 'B', email: 'pending@example.org',
      phone: '+250700000000', category: 'Individual', mode: 'In-Person', level: 'Complete Beginner', status: 'pending',
    }).select('id').single();
    try {
      // Tests run without an email key, so the send itself is refused.
      assert.equal((await remind({ Authorization: 'Bearer test-cron-secret' })).status, 502);
      assert.match(serverLog, /skipped "\d+ enrolments? waiting for a reply" to team@example\.org/);
    } finally {
      await serverSupabase.from('enrolments').delete().eq('id', enrolment.id);
    }
  });

  test('an in-person student gets a verifiable certificate once marked as completed', async () => {
    const admin = await createTestUser();
    const { data: enrolment } = await serverSupabase.from('enrolments').insert({
      course_slug: 'stata', first_name: 'A', last_name: 'B', email: 'completed@example.org',
      phone: '+250700000000', category: 'Individual', mode: 'In-Person', level: 'Complete Beginner', status: 'pending',
    }).select('id').single();
    const mark = (completed) => fetch(`${API}/api/admin/enrolments/${enrolment.id}/completed`, {
      method: 'PATCH', headers: { ...admin.authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ completed }),
    });
    const verify = async () => (await fetch(`${API}/api/certificates/verify/${enrolment.id}`)).json();
    try {
      assert.equal((await mark(true)).status, 403, 'admins only');
      await serverSupabase.from('profiles').update({ is_admin: true }).eq('id', admin.userId);
      assert.equal((await mark('yes')).status, 400);
      assert.equal((await mark(true)).status, 404, 'not while pending');
      await serverSupabase.from('enrolments').update({ status: 'confirmed' }).eq('id', enrolment.id);
      assert.equal((await verify()).valid, false);

      assert.equal((await mark(true)).status, 200);
      const result = await verify();
      assert.equal(result.valid, true);
      assert.equal(result.mode, 'In-Person');
      await waitForLog('skipped "Your certificate is ready — Stata for Econometrics" to completed@example.org');
      assert.equal((await mark(true)).status, 404, 'already completed');

      assert.equal((await mark(false)).status, 200);
      assert.equal((await verify()).valid, false);
    } finally {
      await serverSupabase.from('enrolments').delete().eq('id', enrolment.id);
      await deleteTestUser(admin.userId);
    }
  });

  test('a full training takes no more applications until a seat is freed', async () => {
    const admin = await createTestUser();
    await serverSupabase.from('profiles').update({ is_admin: true }).eq('id', admin.userId);
    const headers = { ...admin.authHeader, 'Content-Type': 'application/json' };
    const create = (seats, details) => fetch(`${API}/api/admin/workshops`, {
      method: 'POST', headers,
      body: JSON.stringify({ course_slug: 'nvivo', venue: 'Test Venue', start_date: '2099-01-02', trainer_name: 'T', fee: '0', seats, ...details }),
    });
    assert.equal((await create(0)).status, 400);
    for (const bad of [{ end_date: '2099-01-01' }, { end_time: '10:00' }, { start_time: '9am' }, { start_time: '10:00', end_time: '09:00' }]) {
      assert.equal((await create(1, bad)).status, 400, JSON.stringify(bad));
    }
    const workshop = await (await create(1, { start_time: '09:00', end_time: '17:00', address: 'KG 1 Ave' })).json();
    const seatsLeft = async () => (await (await fetch(`${API}/api/workshops?course=nvivo`)).json())
      .find((w) => w.id === workshop.id).seats_left;
    const apply = (name) => fetch(`${API}/api/enrolments`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        courseSlug: 'nvivo', firstName: name, lastName: 'B', email: `${name}@example.org`, phone: '+250700000000', country: 'Rwanda',
        consentAccepted: true, category: 'Individual', mode: 'In-Person', level: 'Complete Beginner', workshopId: workshop.id,
      }),
    });
    const setStatus = async (id, status) => (await fetch(`${API}/api/admin/enrolments/${id}/status`, {
      method: 'PATCH', headers, body: JSON.stringify({ status }),
    })).status;
    try {
      assert.equal(await seatsLeft(), 1);
      const wait = (name, id = workshop.id) => fetch(`${API}/api/workshops/${id}/waitlist`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ firstName: name, lastName: 'B', email: `${name}@Example.org` }),
      });
      assert.equal((await (await wait('seat-three')).json()).seatOpen, true, 'not while there is a seat');
      // Two people after the last seat at the same moment.
      const both = await Promise.all([apply('seat-one'), apply('seat-two')]);
      assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
      assert.equal(await seatsLeft(), 0);
      const first = await both.find((r) => r.status === 201).json();
      assert.equal((await both.find((r) => r.status === 409).json()).trainingFull, true);

      // Full: others can wait, and are told when a seat opens.
      assert.equal((await wait('x', 'x')).status, 404);
      assert.equal((await wait('')).status, 400);
      assert.equal((await wait('seat-three')).status, 201);
      assert.equal((await wait('seat-three')).status, 201, 'twice is fine');
      const waiting = async () => (await fetch(`${API}/api/admin/workshops/${workshop.id}/waitlist`, { headers })).json();
      assert.deepEqual((await waiting()).map((w) => w.email), ['seat-three@example.org']);
      const [shown] = (await (await fetch(`${API}/api/workshops?course=nvivo`)).json()).filter((w) => w.id === workshop.id);
      assert.ok(!('waiting' in shown) && !('seats_taken' in shown), 'the numbers are for the team');

      // Its own page and calendar entry.
      const page = async (path) => fetch(`${API}/api/workshops/${path}`, { redirect: 'manual' });
      const details = await (await page(workshop.id)).json();
      assert.deepEqual([details.course_name, details.address, details.seats_left], ['NVivo for Qualitative Research', 'KG 1 Ave', 0]);
      assert.ok(!('waiting' in details) && !('seats_taken' in details));
      assert.equal((await page('x')).status, 404);
      const calendar = await page(`${workshop.id}/calendar`);
      assert.match(calendar.headers.get('content-type'), /^text\/calendar/);
      assert.match(await calendar.text(), /DTSTART:20990102T070000Z/);
      assert.match((await page(`${workshop.id}/calendar?to=google`)).headers.get('location'), /^https:\/\/calendar\.google\.com\//);
      assert.equal((await page('x/calendar')).status, 404);

      assert.equal(await setStatus(first.id, 'confirmed'), 200, 'keeps the seat it has');
      const attendees = async (id) => (await fetch(`${API}/api/admin/enrolments?workshop=${id}`, { headers })).json();
      const [attendee, ...others] = await attendees(workshop.id);
      assert.equal(attendee.id, first.id);
      assert.equal(others.length, 0, 'only this training');
      assert.ok(attendee.confirmed_at);
      assert.equal(await setStatus(first.id, 'confirmed'), 200);
      assert.equal((await attendees(workshop.id))[0].confirmed_at, attendee.confirmed_at, 'saved once');
      assert.ok((await attendees('x')).error);
      assert.equal(await setStatus(first.id, 'cancelled'), 200);
      assert.equal(await seatsLeft(), 1);
      await waitForLog('skipped "A seat has opened — NVivo for Qualitative Research" to seat-three@example.org');
      assert.equal((await apply('seat-three')).status, 201);
      for (let i = 0; i < 40 && (await waiting()).length; i++) await new Promise((r) => setTimeout(r, 50));
      assert.deepEqual(await waiting(), [], 'off the waitlist once they have applied');
      assert.equal(await setStatus(first.id, 'pending'), 409, 'its seat has gone');

      const listed = (await (await fetch(`${API}/api/admin/workshops?course=nvivo`, { headers })).json())
        .find((w) => w.id === workshop.id);
      assert.deepEqual([listed.seats, listed.seats_taken], [1, 1]);
    } finally {
      await serverSupabase.from('enrolments').delete().eq('workshop_id', workshop.id);
      await serverSupabase.from('workshops').delete().eq('id', workshop.id);
      await deleteTestUser(admin.userId);
    }
  });

  test('a training date that has passed is no longer offered', async () => {
    // Only a past date is added: a future one would show on the live homepage.
    const { data: past } = await serverSupabase.from('workshops').insert({
      course_slug: 'test-dates', venue: 'Test', trainer_name: 'Test', fee: '0', status: 'upcoming',
      start_date: new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10),
    }).select('id').single();
    try {
      assert.deepEqual(await (await fetch(`${API}/api/workshops?course=test-dates`)).json(), []);
      const next = await (await fetch(`${API}/api/workshops/next`)).json();
      assert.notEqual(next?.id, past.id);
    } finally {
      await serverSupabase.from('workshops').delete().eq('id', past.id);
    }
  });

  test('only an admin can email a waitlist, and only for an open course', async () => {
    const admin = await createTestUser();
    const url = (slug) => `${API}/api/admin/waitlist/${slug}`;
    try {
      assert.equal((await fetch(url('nvivo'), { headers: admin.authHeader })).status, 403);
      await serverSupabase.from('profiles').update({ is_admin: true }).eq('id', admin.userId);
      assert.equal((await fetch(url('other'), { headers: admin.authHeader })).status, 404);
      const state = await (await fetch(url('nvivo'), { headers: admin.authHeader })).json();
      assert.equal(typeof state.waiting, 'number');
      if (!state.open) {
        const res = await fetch(`${url('nvivo')}/email`, { method: 'POST', headers: admin.authHeader });
        assert.equal(res.status, 409);
      }
    } finally {
      await deleteTestUser(admin.userId);
    }
  });

  test('an admin can email chosen students, once per person', async () => {
    const admin = await createTestUser();
    const email = `group-${Date.now()}@example.org`;
    const row = {
      first_name: 'A', last_name: 'B', email, phone: '+250700000000', category: 'Individual',
      mode: 'In-Person', level: 'Complete Beginner', status: 'pending',
    };
    const { data: rows } = await serverSupabase.from('enrolments').insert([
      { ...row, course_slug: 'stata' }, { ...row, course_slug: 'excel', email: email.toUpperCase() },
    ]).select('id');
    const ids = rows.map((r) => r.id);
    const subject = `Dates ${Date.now()}`;
    const send = (body) => fetch(`${API}/api/admin/enrolments/email`, {
      method: 'POST', headers: { ...admin.authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, subject, message: 'Hello', requestId: crypto.randomUUID(), ...body }),
    });
    try {
      assert.equal((await send()).status, 403, 'admins only');
      await serverSupabase.from('profiles').update({ is_admin: true }).eq('id', admin.userId);
      for (const bad of [{ ids: [] }, { ids: ['x'] }, { ids: Array(51).fill(ids[0]) }, { message: ' ' }, { subject: '' }, { requestId: null }]) {
        assert.equal((await send(bad)).status, 400, JSON.stringify(bad).slice(0, 60));
      }
      assert.equal((await send({ ids: [crypto.randomUUID()] })).status, 404);
      // Tests run without an email key, so the send itself is refused.
      assert.equal((await send()).status, 502);
      await waitForLog(`skipped "${subject}" to 1 people`);
    } finally {
      await serverSupabase.from('enrolments').delete().in('id', ids);
      await deleteTestUser(admin.userId);
    }
  });

  test('anyone can read course prices, only an admin can set them', async () => {
    const admin = await createTestUser();
    const save = (prices) => fetch(`${API}/api/admin/course-prices`, {
      method: 'PATCH', headers: { ...admin.authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prices }),
    });
    try {
      const res = await fetch(`${API}/api/course-prices`);
      assert.equal(res.status, 200);
      assert.equal(typeof await res.json(), 'object');
      assert.equal((await save({ excel: { inPerson: 0, online: null } })).status, 403);
      await serverSupabase.from('profiles').update({ is_admin: true }).eq('id', admin.userId);
      // Only an invalid price, so the real ones never change.
      assert.equal((await save({ excel: { inPerson: 0, online: null } })).status, 400);
    } finally {
      await deleteTestUser(admin.userId);
    }
  });

  test('only the student sees their payment, and only an admin can mark it as paid', async () => {
    const [student, admin] = await Promise.all([createTestUser(), createTestUser()]);
    const { data: enrolment, error } = await serverSupabase.from('enrolments').insert({
      user_id: student.userId, course_slug: 'nvivo', first_name: 'Test', last_name: 'User', email: student.email,
      phone: '+250700000000', country: 'Rwanda', category: 'Individual', mode: 'In-Person', level: 'Intermediate',
    }).select('id').single();
    assert.ifError(error);

    const url = `${API}/api/enrolments/${enrolment.id}/payment`;
    const send = (address, method, body, user) => fetch(address, {
      method, headers: { ...user.authHeader, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const state = async () => (await (await fetch(url, { headers: student.authHeader })).json()).state;
    const markPaid = (paid, amountRwf = 50750) => send(`${API}/api/admin/enrolments/${enrolment.id}/paid`, 'PATCH', { paid, amountRwf }, admin);
    const receipt = async () => (await (await fetch(url, { headers: student.authHeader })).json()).receipt;

    try {
      assert.equal((await fetch(url)).status, 401);
      assert.equal((await fetch(url, { headers: admin.authHeader })).status, 404, 'not their enrolment');
      assert.equal(await state(), 'pending');
      assert.equal((await send(url, 'POST', { reference: 'x' }, student)).status, 400);
      assert.equal((await send(url, 'POST', { reference: '12345678901' }, student)).status, 409, 'not confirmed yet');

      assert.equal((await markPaid(true)).status, 403);
      assert.equal((await fetch(`${API}/api/admin/payment-settings`, { headers: admin.authHeader })).status, 403);
      await serverSupabase.from('profiles').update({ is_admin: true }).eq('id', admin.userId);
      assert.equal((await fetch(`${API}/api/admin/payment-settings`, { headers: admin.authHeader })).status, 200);
      // Only invalid settings, so the real ones never change.
      assert.equal((await send(`${API}/api/admin/payment-settings`, 'PATCH', { momoCode: '1' }, admin)).status, 400);

      assert.equal((await markPaid(true)).status, 404, 'not confirmed yet');
      await serverSupabase.from('enrolments').update({ status: 'confirmed' }).eq('id', enrolment.id);
      for (const bad of [null, 0, -5, 10.5, '50750', 100_000_001]) {
        assert.equal((await markPaid(true, bad)).status, 400, String(bad));
      }
      assert.equal((await markPaid(true)).status, 200);
      assert.equal(await state(), 'paid');
      const { number, lines } = await receipt();
      assert.match(number, /^RBC-\d{4,}$/);
      assert.deepEqual(lines.at(-1), ['Amount received', 'RWF 50,750']);
      await waitForLog(`skipped "Your receipt ${number}`);
      assert.equal((await markPaid(true)).status, 404, 'emailed once');
      assert.equal((await markPaid(false)).status, 200);
      assert.notEqual(await state(), 'paid');
      assert.equal(await receipt(), undefined);
      // Corrected: same number, new amount.
      assert.equal((await markPaid(true, 40000)).status, 200);
      const corrected = await receipt();
      assert.equal(corrected.number, number);
      assert.equal(corrected.lines.at(-1)[1], 'RWF 40,000');
    } finally {
      await serverSupabase.from('enrolments').delete().eq('id', enrolment.id);
      await Promise.all([deleteTestUser(student.userId), deleteTestUser(admin.userId)]);
    }
  });

  test('a training with applicants cannot be deleted, and only an admin can move or cancel one', async () => {
    const admin = await createTestUser();
    const call = (path, method, body) => fetch(`${API}/api/admin/workshops/${path}`, {
      method, headers: { ...admin.authHeader, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const { data: workshop, error } = await serverSupabase.from('workshops').insert({
      course_slug: 'nvivo', venue: 'Test', start_date: '2099-01-01', trainer_name: 'T', fee: '0', status: 'closed',
    }).select('id').single();
    assert.ifError(error);
    const requestId = crypto.randomUUID();
    const get = async () => (await serverSupabase.from('workshops').select('start_date, status').eq('id', workshop.id).single()).data;
    try {
      assert.equal((await call(`${workshop.id}/cancel`, 'POST', { reason: 'x', requestId })).status, 403);
      await serverSupabase.from('profiles').update({ is_admin: true }).eq('id', admin.userId);

      const { error: enrolError } = await serverSupabase.from('enrolments').insert({
        user_id: admin.userId, workshop_id: workshop.id, course_slug: 'nvivo', first_name: 'Test', last_name: 'User',
        email: admin.email, phone: '+250700000000', category: 'Individual', mode: 'In-Person', level: 'Intermediate',
      });
      assert.ifError(enrolError);
      assert.equal((await call(workshop.id, 'DELETE')).status, 409);

      for (const bad of [{}, { start_date: 'soon' }, { start_date: '2099-02-02', end_date: '2099-02-01' }]) {
        assert.equal((await call(`${workshop.id}/move`, 'POST', { requestId, ...bad })).status, 400);
      }
      assert.equal((await call(`${workshop.id}/cancel`, 'POST', { reason: ' ', requestId })).status, 400);
      for (const date of ['2020-01-01', '2099-01-01']) {
        assert.equal((await call(`${workshop.id}/move`, 'POST', { requestId, start_date: date })).status, 409, date);
      }
      // Tests run without an email key, so nobody can be told.
      assert.equal((await call(`${workshop.id}/move`, 'POST', { requestId, start_date: '2099-02-01' })).status, 502);
      assert.equal((await get()).start_date, '2099-01-01', 'nothing changed');

      await serverSupabase.from('enrolments').delete().eq('workshop_id', workshop.id);
      assert.equal((await call(workshop.id, 'DELETE')).status, 204);
    } finally {
      await serverSupabase.from('enrolments').delete().eq('workshop_id', workshop.id);
      await serverSupabase.from('workshops').delete().eq('id', workshop.id);
      await deleteTestUser(admin.userId);
    }
  });

  test('feedback needs a valid link, and only an admin sees the answers', async () => {
    const user = await createTestUser();
    const post = (id, body) => fetch(`${API}/api/feedback/${id}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    try {
      assert.ok(Array.isArray(await (await fetch(`${API}/api/feedback/published`)).json()));
      for (const id of ['x', crypto.randomUUID()]) {
        assert.equal((await fetch(`${API}/api/feedback/${id}`)).status, 404);
        assert.equal((await post(id, { rating: 5 })).status, 404);
      }
      assert.equal((await post(crypto.randomUUID(), { rating: 9 })).status, 400);
      assert.equal((await fetch(`${API}/api/admin/feedback`, { headers: user.authHeader })).status, 403);
      assert.equal((await fetch(`${API}/api/reminders/feedback`, { method: 'POST' })).status, 401);
    } finally {
      await deleteTestUser(user.userId);
    }
  });

  test('a malformed request gets a plain 400, without alerting the team', async () => {
    const res = await fetch(`${API}/api/contact`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{broken',
    });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'Invalid request.' });
    assert.ok(!serverLog.includes('Website error'));
  });

  test('a contact message is saved and alerts the team', async () => {
    const lastName = `Contact${Date.now()}`;
    const res = await fetch(`${API}/api/contact`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ firstName: 'Test', lastName, email: 'a@example.org', message: 'Hello' }),
    });
    const saved = await res.json();
    try {
      assert.equal(res.status, 201);
      await waitForLog(`skipped "New contact message — Test ${lastName}" to team@example.org`);
    } finally {
      if (saved.id) await serverSupabase.from('contact_messages').delete().eq('id', saved.id);
    }
  });

  test('a thesis request is saved and alerts the team', async () => {
    const form = new FormData();
    const fields = {
      firstName: 'Test', lastName: 'Thesis', email: 'a@example.org', phone: '+250700000000',
      documentType: 'PhD Thesis', serviceType: 'Editing Only',
    };
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    form.append('files', new Blob(['test'], { type: 'application/pdf' }), 'test.pdf');

    const res = await fetch(`${API}/api/thesis-requests`, { method: 'POST', body: form });
    const saved = await res.json();
    try {
      assert.equal(res.status, 201, JSON.stringify(saved));
      await waitForLog('skipped "New thesis request — PhD Thesis (Editing Only)" to team@example.org');
    } finally {
      if (saved.file_paths?.length) await serverSupabase.storage.from('thesis-submissions').remove(saved.file_paths);
      if (saved.id) await serverSupabase.from('thesis_requests').delete().eq('id', saved.id);
    }
  });
});

// ── THESIS REQUESTS ──
describe('thesis requests', () => {
  test('a guest request can be claimed, never shows private notes, and status changes email the client', async () => {
    const client = await createTestUser();
    const admin = await createTestUser();
    await serverSupabase.from('profiles').update({ is_admin: true }).eq('id', admin.userId);
    const { data: request } = await serverSupabase.from('thesis_requests').insert({
      first_name: 'A', last_name: 'B', email: client.email, phone: '+250700000000',
      document_type: 'PhD Thesis', admin_notes: 'private',
    }).select().single();

    try {
      const claim = await (await fetch(`${API}/api/enrolments/claim`, { method: 'POST', headers: client.authHeader })).json();
      assert.equal(claim.claimedThesisRequests, 1);

      const mine = await (await fetch(`${API}/api/thesis-requests/me`, { headers: client.authHeader })).json();
      assert.equal(mine.length, 1);
      assert.equal(mine[0].status, 'new');
      assert.ok(!('admin_notes' in mine[0]), 'private notes must not reach the client');

      const patch = (body) => fetch(`${API}/api/admin/thesis-requests/${request.id}`, {
        method: 'PATCH', headers: { ...admin.authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const emails = () => serverLog.split(`to ${client.email}`).length - 1;

      assert.equal((await patch({ adminNotes: 'still private' })).status, 200);
      assert.equal((await patch({ status: 'in_progress' })).status, 200);
      assert.equal((await patch({ status: 'in_progress' })).status, 200);
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(emails(), 1, 'one email for one real status change');
    } finally {
      await serverSupabase.from('thesis_requests').delete().eq('id', request.id);
      await deleteTestUser(client.userId);
      await deleteTestUser(admin.userId);
    }
  });
});

// ── LEARNING PLATFORM ──
describe('learning platform', () => {
  let user, mod, docLesson, quizLesson, q1, q1Options, q2, q2Options, enrolmentId;

  before(async () => {
    user = await createTestUser();

    const { data: m } = await serverSupabase.from('course_modules').insert({
      course_slug: 'stata', title: 'Test Module', order_index: 999,
    }).select().single();
    createdModuleIds.add(m.id);
    mod = m;

    const { data: doc } = await serverSupabase.from('lessons').insert({
      module_id: mod.id, title: 'Reading', type: 'document', order_index: 1,
    }).select().single();
    docLesson = doc;
    await serverSupabase.from('lesson_materials').insert({
      lesson_id: docLesson.id, type: 'text', content_body: 'hello', order_index: 1,
    });

    const { data: quiz } = await serverSupabase.from('lessons').insert({
      module_id: mod.id, title: 'Quiz', type: 'exercise', order_index: 2, pass_threshold: 50,
    }).select().single();
    quizLesson = quiz;

    const { data: question1 } = await serverSupabase.from('quiz_questions').insert({
      lesson_id: quizLesson.id, question_text: 'Q1', order_index: 1,
    }).select().single();
    q1 = question1;
    const { data: opts1 } = await serverSupabase.from('quiz_options').insert([
      { question_id: q1.id, option_text: 'Right', is_correct: true, order_index: 1 },
      { question_id: q1.id, option_text: 'Wrong', is_correct: false, order_index: 2 },
    ]).select();
    q1Options = opts1;

    const { data: question2 } = await serverSupabase.from('quiz_questions').insert({
      lesson_id: quizLesson.id, question_text: 'Q2', order_index: 2,
    }).select().single();
    q2 = question2;
    const { data: opts2 } = await serverSupabase.from('quiz_options').insert([
      { question_id: q2.id, option_text: 'Right', is_correct: true, order_index: 1 },
      { question_id: q2.id, option_text: 'Wrong', is_correct: false, order_index: 2 },
    ]).select();
    q2Options = opts2;

    const { data: enrolment } = await serverSupabase.from('enrolments').insert({
      user_id: user.userId, course_slug: 'stata', first_name: 'A', last_name: 'B',
      email: user.email, phone: '+250700000000', category: 'Individual',
      mode: 'Online', level: 'Complete Beginner', status: 'pending',
    }).select().single();
    enrolmentId = enrolment.id;
  });

  after(async () => {
    await serverSupabase.from('course_modules').delete().eq('id', mod.id); // cascades lessons/questions/options
    await serverSupabase.from('enrolments').delete().eq('id', enrolmentId);
    await deleteTestUser(user.userId);
  });

  test('a pending (not yet Confirmed) enrolment cannot access the learning platform', async () => {
    const res = await fetch(`${API}/api/enrolments/${enrolmentId}/curriculum`, { headers: user.authHeader });
    assert.equal(res.status, 403);
  });

  test('curriculum, lesson content, and progress work correctly once confirmed', async () => {
    await serverSupabase.from('enrolments').update({ status: 'confirmed' }).eq('id', enrolmentId);

    const curriculum = await (await fetch(`${API}/api/enrolments/${enrolmentId}/curriculum`, { headers: user.authHeader })).json();
    assert.equal(curriculum.totalLessons, 2);
    assert.equal(curriculum.overallPercent, 0);

    await fetch(`${API}/api/enrolments/${enrolmentId}/lessons/${docLesson.id}/complete`, {
      method: 'POST', headers: user.authHeader,
    });

    const after1 = await (await fetch(`${API}/api/enrolments/${enrolmentId}/curriculum`, { headers: user.authHeader })).json();
    assert.equal(after1.overallPercent, 50);
  });

  test('viewing a lesson is remembered so the curriculum can offer to resume it', async () => {
    const beforeAny = await (await fetch(`${API}/api/enrolments/${enrolmentId}/curriculum`, { headers: user.authHeader })).json();
    assert.equal(beforeAny.lastLesson, null, 'no lesson viewed yet for a fresh enrolment');

    await fetch(`${API}/api/enrolments/${enrolmentId}/lessons/${docLesson.id}`, { headers: user.authHeader });
    const afterDoc = await (await fetch(`${API}/api/enrolments/${enrolmentId}/curriculum`, { headers: user.authHeader })).json();
    assert.equal(afterDoc.lastLesson.id, docLesson.id);

    await fetch(`${API}/api/enrolments/${enrolmentId}/lessons/${quizLesson.id}`, { headers: user.authHeader });
    const afterQuiz = await (await fetch(`${API}/api/enrolments/${enrolmentId}/curriculum`, { headers: user.authHeader })).json();
    assert.equal(afterQuiz.lastLesson.id, quizLesson.id, 'viewing a later lesson should move the resume pointer');
  });

  test("a video lesson's playback position is saved and returned so it can resume", async () => {
    const { data: videoMod } = await serverSupabase.from('course_modules').insert({
      course_slug: 'stata', title: 'Video Module', order_index: 998,
    }).select().single();
    createdModuleIds.add(videoMod.id);
    const { data: videoLesson } = await serverSupabase.from('lessons').insert({
      module_id: videoMod.id, title: 'Intro Video', type: 'video', order_index: 1,
    }).select().single();
    await serverSupabase.from('lesson_materials').insert({
      lesson_id: videoLesson.id, type: 'video', order_index: 1,
      content_url: 'https://www.youtube.com/embed/dQw4w9WgXcQ',
    });

    try {
      const before = await (await fetch(`${API}/api/enrolments/${enrolmentId}/lessons/${videoLesson.id}`, { headers: user.authHeader })).json();
      assert.equal(before.videoPosition, 0);

      const saveRes = await fetch(`${API}/api/enrolments/${enrolmentId}/lessons/${videoLesson.id}/video-position`, {
        method: 'POST', headers: { ...user.authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({ position: 42.5 }),
      });
      assert.equal(saveRes.status, 204);

      const after = await (await fetch(`${API}/api/enrolments/${enrolmentId}/lessons/${videoLesson.id}`, { headers: user.authHeader })).json();
      assert.equal(after.videoPosition, 42.5);

      const badRes = await fetch(`${API}/api/enrolments/${enrolmentId}/lessons/${docLesson.id}/video-position`, {
        method: 'POST', headers: { ...user.authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({ position: 10 }),
      });
      assert.equal(badRes.status, 400, 'non-video lessons should reject position saves');
    } finally {
      await serverSupabase.from('course_modules').delete().eq('id', videoMod.id);
    }
  });

  test('quiz questions never include the correct answer before submission', async () => {
    const lesson = await (await fetch(`${API}/api/enrolments/${enrolmentId}/lessons/${quizLesson.id}`, { headers: user.authHeader })).json();
    const raw = JSON.stringify(lesson);
    assert.ok(!raw.includes('is_correct') && !raw.includes('isCorrect'), 'answer key leaked to the client');
  });

  test('a failed quiz does not count towards completion', async () => {
    const wrong = (options) => [options.find((o) => !o.is_correct).id];
    const res = await fetch(`${API}/api/enrolments/${enrolmentId}/lessons/${quizLesson.id}/submit-quiz`, {
      method: 'POST', headers: { ...user.authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers: [
        { questionId: q1.id, optionIds: wrong(q1Options) },
        { questionId: q2.id, optionIds: wrong(q2Options) },
      ] }),
    });
    assert.equal((await res.json()).passed, false);

    const curriculum = await (await fetch(`${API}/api/enrolments/${enrolmentId}/curriculum`, { headers: user.authHeader })).json();
    assert.equal(curriculum.overallPercent, 50, 'only the reading is done');

    const [mine] = await (await fetch(`${API}/api/enrolments/me`, { headers: user.authHeader })).json();
    assert.equal(mine.progressPercent, 50);
    assert.equal(mine.completed_at, null, 'no certificate date');
  });

  test('logging out sends a progress reminder at most once a week', async () => {
    const check = async () => (await (await fetch(`${API}/api/notifications/check-progress`, {
      method: 'POST', headers: user.authHeader,
    })).json()).notified;
    const lastSent = (daysAgo) => serverSupabase.auth.admin.updateUserById(user.userId, {
      app_metadata: { progress_reminder_at: new Date(Date.now() - daysAgo * 86_400_000).toISOString() },
    });
    assert.deepEqual(await check(), [{ courseSlug: 'stata', percent: 50 }]);
    assert.deepEqual(await check(), []);
    await lastSent(8);
    assert.equal((await check()).length, 1);
  });

  test('an admin can reset attempts for a student who has run out', async () => {
    const admin = await createTestUser();
    await serverSupabase.from('profiles').update({ is_admin: true }).eq('id', admin.userId);
    const submitWrong = () => fetch(`${API}/api/enrolments/${enrolmentId}/lessons/${quizLesson.id}/submit-quiz`, {
      method: 'POST', headers: { ...user.authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers: [] }),
    });
    const reset = (headers) => fetch(
      `${API}/api/admin/enrolments/${enrolmentId}/lessons/${quizLesson.id}/reset-attempts`,
      { method: 'POST', headers },
    );
    const stuckQuizzes = async () => {
      const list = await (await fetch(`${API}/api/admin/enrolments`, { headers: admin.authHeader })).json();
      return list.find((e) => e.id === enrolmentId).stuckQuizzes;
    };

    try {
      // The failed-quiz test above used the first of the 3 attempts.
      assert.equal((await reset(admin.authHeader)).status, 404, 'nothing to reset yet');
      assert.equal((await submitWrong()).status, 200);
      assert.equal((await submitWrong()).status, 200);
      assert.equal((await submitWrong()).status, 403, 'out of attempts');
      assert.deepEqual((await stuckQuizzes()).map((q) => q.lessonId), [quizLesson.id]);

      assert.equal((await reset(user.authHeader)).status, 403, 'students cannot reset their own');
      assert.equal((await reset(admin.authHeader)).status, 200);
      assert.deepEqual(await stuckQuizzes(), []);
      assert.ok(serverLog.includes(`skipped "You can retake your quiz — Stata for Econometrics" to ${user.email}`), 'student is told');
      const again = await (await submitWrong()).json();
      assert.equal(again.attemptsRemaining, 2, 'a fresh set of 3');
    } finally {
      await deleteTestUser(admin.userId);
    }
  });

  test('quiz grading is correct and happens server-side', async () => {
    const res = await fetch(`${API}/api/enrolments/${enrolmentId}/lessons/${quizLesson.id}/submit-quiz`, {
      method: 'POST', headers: { ...user.authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        answers: [
          { questionId: q1.id, optionIds: [q1Options.find(o => o.is_correct).id] },
          { questionId: q2.id, optionIds: [q2Options.find(o => !o.is_correct).id] },
        ],
      }),
    });
    const result = await res.json();
    assert.equal(result.score, 50);
    assert.equal(result.passed, true, 'threshold is 50, a 50% score should pass');

    const [mine] = await (await fetch(`${API}/api/enrolments/me`, { headers: user.authHeader })).json();
    assert.equal(mine.progressPercent, 100, 'passing the last quiz finishes the course');
    assert.ok(mine.completed_at);
  });

  test("another user cannot access this enrolment's curriculum", async () => {
    const otherUser = await createTestUser();
    const res = await fetch(`${API}/api/enrolments/${enrolmentId}/curriculum`, { headers: otherUser.authHeader });
    assert.equal(res.status, 404);
    await deleteTestUser(otherUser.userId);
  });
});