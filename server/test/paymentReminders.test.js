// Reminds students of a made-up course against the real database, with
// made-up payment settings, so no real student can be emailed or marked.
// Resend is stubbed.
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
const { sendPaymentReminders } = await import('../src/lib/paymentReminders.js');

const slug = `test-pay-${Date.now()}`;
courseNames[slug] = 'Test Course';
const settings = { momoCode: '123456', momoName: 'Test Ltd', rwfPerUsd: 1450 };

after(async () => {
  await supabase.from('enrolments').delete().eq('course_slug', slug);
  await supabase.from('workshops').delete().eq('course_slug', slug);
});

// Each training has one seat, and is closed until that is taken, so the
// live site never shows it as the next one.
async function enrol(name, daysAhead, { fee = 'US$ 35', closed = false, confirmedDaysAgo = 10, ...changes } = {}) {
  const { data: workshop, error } = await supabase.from('workshops').insert({
    course_slug: slug, venue: 'V', trainer_name: 'T', fee, seats: 1,
    start_date: dateInKigali(daysAhead), status: 'closed',
  }).select('id').single();
  assert.equal(error, null);
  const { error: enrolError } = await supabase.from('enrolments').insert({
    course_slug: slug, workshop_id: workshop.id, first_name: `<b>${name}`, last_name: 'Test', email: `${name}-${slug}@example.org`,
    phone: '+250700000000', category: 'Individual', mode: 'In-Person', level: 'Complete Beginner', status: 'confirmed',
    confirmed_at: new Date(Date.now() - confirmedDaysAgo * 86_400_000).toISOString(), ...changes,
  });
  assert.equal(enrolError, null);
  if (!closed) await supabase.from('workshops').update({ status: 'upcoming' }).eq('id', workshop.id);
}

test('unpaid students are reminded once after confirmation and once before the training', async () => {
  const now = new Date().toISOString();
  await Promise.all([
    enrol('first', 30), enrol('group', 4, { category: 'Group (5–10 people)', fee: '45000 FRW' }),
    enrol('last', 3), enrol('missed', 2),
    enrol('tomorrow', 1), enrol('past', -1), enrol('closed', 30, { closed: true }),
    enrol('recent', 30, { confirmedDaysAgo: 2 }), enrol('today', 3, { confirmedDaysAgo: 0 }),
    enrol('pending', 30, { status: 'pending' }), enrol('paid', 30, { paid_at: now }),
    enrol('sentid', 30, { payment_reference: 'TEST123' }), enrol('unclear', 30, { fee: 'Ask us' }),
  ]);
  const reminded = () => sent.map(({ to }) => to.split('-')[0]).sort();
  const run = (set = settings) => sendPaymentReminders({ courseSlug: slug, settings: set });

  assert.deepEqual(await run({ momoCode: null, momoName: null, rwfPerUsd: null }), { sent: 0, failed: 0 });

  failFor = `first-${slug}@example.org`;
  assert.deepEqual(await run(), { sent: 3, failed: 1 });
  assert.deepEqual(reminded(), ['group', 'last', 'missed']);

  // The failed one is tried again, and sent once even by two runs together.
  failFor = null;
  await Promise.all([run(), run()]);
  assert.deepEqual(reminded(), ['first', 'group', 'last', 'missed']);

  const email = (name) => sent.find(({ to }) => to.startsWith(name));
  assert.equal(email('first').subject, 'Payment reminder — Test Course');
  assert.ok(email('first').html.includes('RWF 50,750'));
  assert.ok(email('first').html.includes('&lt;b&gt;first'));
  assert.ok(!email('first').html.includes('123456'), 'the MoMo code stays on the site');
  assert.ok(email('group').html.includes('Fee per person'));
  assert.equal(email('last').subject, 'Please pay before your Test Course training');
});
