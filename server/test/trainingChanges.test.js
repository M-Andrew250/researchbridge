// Moving and cancelling a made-up training against the real database, so
// no real student can be emailed or changed. Resend is stubbed.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import 'dotenv/config';

process.env.RESEND_API_KEY = 're_test';
process.env.ADMIN_EMAIL = 'team@example.org';

let requests = [];
let isDown = false;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (!String(url).startsWith('https://api.resend.com')) return realFetch(url, options);
  if (isDown) return new Response(JSON.stringify({ name: 'internal_server_error', message: 'no' }), { status: 500 });
  const emails = JSON.parse(options.body);
  requests.push({ key: new Headers(options.headers).get('Idempotency-Key'), emails });
  const errors = emails.flatMap(({ to }, index) => (to.startsWith('bad') ? [{ index, message: 'invalid' }] : []));
  return new Response(JSON.stringify({ data: [], errors }), { status: 200 });
};

const { supabase } = await import('../src/config/supabaseClient.js');
const { courseNames } = await import('../src/lib/courseNames.js');
const { dateInKigali } = await import('../src/lib/dates.js');
const { cancelTraining, moveTraining } = await import('../src/lib/trainingChanges.js');

const slug = `test-change-${Date.now()}`;
courseNames[slug] = 'Test Course';
const now = new Date().toISOString();

after(async () => {
  await supabase.from('enrolments').delete().eq('course_slug', slug);
  await supabase.from('workshops').delete().eq('course_slug', slug);
});

// Closed, so the live site never lists it.
async function createTraining(startsIn, people) {
  const { data, error } = await supabase.from('workshops').insert({
    course_slug: slug, venue: 'Hall', trainer_name: 'T', fee: '0', status: 'closed', start_date: dateInKigali(startsIn),
  }).select('id').single();
  assert.ifError(error);
  const rows = people.map(({ name, ...changes }) => ({
    course_slug: slug, workshop_id: data.id, first_name: name, last_name: 'Test', email: `${name}@example.org`,
    phone: '+250700000001', category: 'Individual', mode: 'In-Person', level: 'Complete Beginner', status: 'confirmed',
    cancelled_at: null, paid_at: null, paid_amount_rwf: null, payment_reference: null, completed_at: null,
    week_reminder_at: now, ...changes,
  }));
  const { error: enrolError } = await supabase.from('enrolments').insert(rows);
  assert.ifError(enrolError);
  const { error: waitError } = await supabase.from('workshop_waitlist').insert(['waiting', 'ann'].map((name) => ({
    workshop_id: data.id, first_name: name, last_name: 'Test', email: `${name}@example.org`,
  })));
  assert.ifError(waitError);
  return data.id;
}

async function read(id) {
  const { data } = await supabase.from('workshops')
    .select('start_date, end_date, start_time, status, enrolments(first_name, status, week_reminder_at, cancellation_reason), workshop_waitlist(id)')
    .eq('id', id).single();
  return { ...data, people: Object.fromEntries(data.enrolments.map((e) => [e.first_name, e])) };
}

const emailTo = (name) => requests.at(-1).emails.find(({ to }) => to === `${name}@example.org`);
const recipients = () => requests.at(-1).emails.map(({ to }) => to.split('@')[0]).sort();

test('moving a training tells everyone and starts the reminders again', async () => {
  const id = await createTraining(10, [
    { name: 'ann' }, { name: 'bad' }, { name: 'pending', status: 'pending' }, { name: 'gone', status: 'cancelled' },
  ]);
  const dates = { start_date: dateInKigali(40), end_date: dateInKigali(42), start_time: '09:00', end_time: null };
  const requestId = randomUUID();
  const move = () => moveTraining(id, { dates, message: 'Sorry <b>all</b>', requestId });

  isDown = true;
  assert.deepEqual(await move(), { unsent: true });
  assert.equal((await read(id)).start_date, dateInKigali(10), 'nothing changes unless people are told');
  isDown = false;

  assert.deepEqual(await move(), { emailed: 3, failed: ['bad@example.org'] });
  assert.equal(requests.at(-1).key, `training-moved/${requestId}`);
  assert.deepEqual(recipients(), ['ann', 'bad', 'pending', 'team', 'waiting'], 'ann once, though also waiting');
  assert.ok(emailTo('ann').html.includes('Sorry &lt;b&gt;all&lt;/b&gt;'));
  assert.ok(emailTo('ann').html.includes('9:00 AM'));
  assert.ok(emailTo('ann').html.includes(`/api/workshops/${id}/calendar`));
  assert.ok(emailTo('waiting').html.includes('still on the waitlist'));

  const moved = await read(id);
  assert.deepEqual([moved.start_date, moved.end_date, moved.start_time], [dates.start_date, dates.end_date, '09:00:00']);
  assert.equal(moved.people.ann.week_reminder_at, null);
  assert.equal(moved.people.ann.status, 'confirmed');
  assert.equal(moved.workshop_waitlist.length, 2);
});

test('cancelling a training tells everyone, cancels applications and lists refunds', async () => {
  const id = await createTraining(10, [
    { name: 'ann' }, { name: 'paid', paid_at: now, paid_amount_rwf: 50750 }, { name: 'claims', payment_reference: 'A1B2C3' },
    { name: 'gone', status: 'cancelled' },
  ]);
  const cancel = () => cancelTraining(id, { reason: 'Too few people', requestId: randomUUID() });

  isDown = true;
  assert.deepEqual(await cancel(), { unsent: true });
  assert.equal((await read(id)).people.ann.status, 'confirmed');
  isDown = false;

  assert.deepEqual(await cancel(), { emailed: 4, failed: [] });
  assert.ok(emailTo('ann').html.includes('please do not pay'));
  assert.ok(emailTo('paid').html.includes('RWF 50,750'));
  assert.ok(emailTo('claims').html.includes('You told us that you had paid'));
  assert.ok(!emailTo('waiting').html.includes('pay'));
  const copy = emailTo('team').html;
  assert.ok(copy.includes('paid Test, +250700000001: RWF 50,750') && copy.includes('A1B2C3'));

  const cancelled = await read(id);
  assert.equal(cancelled.status, 'closed');
  assert.deepEqual(Object.values(cancelled.people).map((e) => e.status), Array(4).fill('cancelled'));
  assert.equal(cancelled.people.ann.cancellation_reason, 'Too few people');
  assert.equal(cancelled.people.gone.cancellation_reason, null);
  assert.equal(cancelled.workshop_waitlist.length, 0);

  // Again: nobody is left to tell.
  const before = requests.length;
  assert.deepEqual(await cancel(), { emailed: 0, failed: [] });
  assert.equal(requests.length, before);
});

test('a training that has taken place is left alone', async () => {
  const [past, completed] = await Promise.all([
    createTraining(-1, [{ name: 'ann' }]), createTraining(0, [{ name: 'ann', completed_at: now }]),
  ]);
  for (const id of [past, completed]) {
    assert.ok((await cancelTraining(id, { reason: 'x', requestId: randomUUID() })).refused);
    assert.equal((await read(id)).people.ann.status, 'confirmed');
  }
  assert.ok((await moveTraining(past, { dates: { start_date: dateInKigali(5) }, requestId: randomUUID() })).refused);
  assert.ok((await moveTraining(randomUUID(), { dates: {}, requestId: randomUUID() })).refused);
});
