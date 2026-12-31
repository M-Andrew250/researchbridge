// Reminds students of a made-up course against the real database, so no
// real student can be emailed or marked. Resend is stubbed.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import 'dotenv/config';

process.env.RESEND_API_KEY = 're_test';

const sent = [];
let failFor = null;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (!String(url).startsWith('https://api.resend.com')) return realFetch(url, options);
  const { to, subject, html } = JSON.parse(options.body);
  if (to === failFor) {
    return new Response(JSON.stringify({ name: 'validation_error', message: 'no' }), { status: 422 });
  }
  sent.push({ to, subject, html });
  return new Response(JSON.stringify({ id: 'test' }), { status: 200 });
};

const { supabase } = await import('../src/config/supabaseClient.js');
const { courseNames } = await import('../src/lib/courseNames.js');
const { dateInKigali } = await import('../src/lib/dates.js');
const { sendTrainingReminders } = await import('../src/lib/trainingReminders.js');

const slug = `test-${Date.now()}`;
courseNames[slug] = 'Test Course';

after(async () => {
  await supabase.from('enrolments').delete().eq('course_slug', slug);
  await supabase.from('workshops').delete().eq('course_slug', slug);
});

// Each training has one seat, and is closed until that is taken, so the
// live site never shows it as the next one.
async function enrol(name, daysAhead, { status = 'confirmed', appliedDaysAgo = 10, closed = false } = {}) {
  const { data: workshop, error } = await supabase.from('workshops').insert({
    course_slug: slug, venue: '<b>Hall</b>', trainer_name: 'T', fee: '0', seats: 1,
    start_date: dateInKigali(daysAhead), status: 'closed',
  }).select('id').single();
  assert.equal(error, null);
  const { error: enrolError } = await supabase.from('enrolments').insert({
    course_slug: slug, workshop_id: workshop.id, first_name: name, last_name: 'Test', email: `${name}-${slug}@example.org`,
    phone: '+250700000000', category: 'Individual', mode: 'In-Person', level: 'Complete Beginner', status,
    created_at: new Date(Date.now() - appliedDaysAgo * 86_400_000).toISOString(),
  });
  assert.equal(enrolError, null);
  if (!closed) await supabase.from('workshops').update({ status: 'upcoming' }).eq('id', workshop.id);
}

test('confirmed students are reminded once, a week and a day before', async () => {
  await Promise.all([
    enrol('tomorrow', 1), enrol('week', 7), enrol('missed', 5),
    enrol('today', 0), enrol('later', 8), enrol('between', 3), enrol('new', 7, { appliedDaysAgo: 0 }),
    enrol('pending', 1, { status: 'pending' }), enrol('closed', 1, { closed: true }),
  ]);
  const reminded = () => sent.map(({ to }) => to.split('-')[0]).sort();

  failFor = `week-${slug}@example.org`;
  assert.deepEqual(await sendTrainingReminders({ courseSlug: slug }), { sent: 2, failed: 1 });
  assert.deepEqual(reminded(), ['missed', 'tomorrow']);

  // The failed one is tried again, and sent once even by two runs together.
  failFor = null;
  await Promise.all([sendTrainingReminders({ courseSlug: slug }), sendTrainingReminders({ courseSlug: slug })]);
  assert.deepEqual(reminded(), ['missed', 'tomorrow', 'week']);

  const email = sent.find(({ to }) => to.startsWith('tomorrow'));
  assert.equal(email.subject, 'Tomorrow: your Test Course training');
  assert.ok(email.html.includes('&lt;b&gt;Hall&lt;/b&gt;'));
});
