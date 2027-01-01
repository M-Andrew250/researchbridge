// A full training of a made-up course, against the real database, so no
// real student can be emailed. Resend is stubbed.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import 'dotenv/config';

process.env.RESEND_API_KEY = 're_test';

const sent = [];
let failFor = null;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (!String(url).startsWith('https://api.resend.com')) return realFetch(url, options);
  const { to, html } = JSON.parse(options.body);
  if (to === failFor) {
    return new Response(JSON.stringify({ name: 'validation_error', message: 'no' }), { status: 422 });
  }
  sent.push({ name: to.split('-')[0], html });
  return new Response(JSON.stringify({ id: 'test' }), { status: 200 });
};

const { supabase } = await import('../src/config/supabaseClient.js');
const { courseNames } = await import('../src/lib/courseNames.js');
const { joinTrainingWaitlist, updateTrainingWaitlist } = await import('../src/lib/trainingWaitlist.js');

const slug = `test-wait-${Date.now()}`;
courseNames[slug] = 'Test Course';
let workshopId;

after(async () => {
  await supabase.from('enrolments').delete().eq('course_slug', slug);
  await supabase.from('workshops').delete().eq('course_slug', slug);
});

test('everyone waiting is told once each time a seat opens', async () => {
  // Closed until its only seat is taken, so the live site never shows it.
  const { data: workshop, error } = await supabase.from('workshops').insert({
    course_slug: slug, venue: '<b>Hall</b>', trainer_name: 'T', fee: 'US$ 35', seats: 1,
    start_date: '2099-01-02', status: 'closed',
  }).select('id').single();
  assert.ifError(error);
  workshopId = workshop.id;
  const { data: enrolment, error: enrolError } = await supabase.from('enrolments').insert({
    course_slug: slug, workshop_id: workshopId, first_name: 'A', last_name: 'B', email: 'a@example.org',
    phone: '+250700000000', category: 'Individual', mode: 'In-Person', level: 'Intermediate', status: 'confirmed',
  }).select('id').single();
  assert.ifError(enrolError);
  const setWorkshop = (changes) => supabase.from('workshops').update(changes).eq('id', workshopId);
  await setWorkshop({ status: 'upcoming' });

  const email = (name) => `${name}-${slug}@example.org`;
  const join = (name) => joinTrainingWaitlist({ workshopId, firstName: name, lastName: 'B', email: email(name) });
  const update = () => updateTrainingWaitlist(workshopId);
  const names = () => sent.splice(0).map(({ name }) => name).sort();

  assert.equal(await join('ann'), true);
  assert.equal(await join('ANN'), false, 'already waiting');
  assert.equal(await join('ben'), true);
  assert.deepEqual(await update(), { sent: 0, failed: 0 }, 'still full');

  // The change is hidden from the live site: cancelled and refilled at once.
  const setStatus = (status) => supabase.from('enrolments').update({ status }).eq('id', enrolment.id);
  await setStatus('cancelled');
  failFor = email('ben');
  assert.deepEqual(await update(), { sent: 1, failed: 1 });
  assert.ok(sent[0].html.includes('&lt;b&gt;Hall') && sent[0].html.includes(`workshop=${workshopId}`));
  assert.deepEqual(names(), ['ann']);

  // The failed one is tried again, and sent once even by two at a time.
  failFor = null;
  await Promise.all([update(), update()]);
  assert.deepEqual(names(), ['ben']);

  // Someone else took the seat: both wait again, and hear of the next one.
  await setStatus('confirmed');
  await update();
  assert.deepEqual(names(), []);
  await setWorkshop({ seats: 2 });
  await update();
  assert.deepEqual(names(), ['ann', 'ben']);

  await setStatus('confirmed');
  await setWorkshop({ seats: 1 });
  await update();
  await setWorkshop({ seats: 2, status: 'closed' });
  await update();
  assert.deepEqual(names(), [], 'not for a closed training');
});
