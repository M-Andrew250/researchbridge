// Feedback after a training, for a made-up course against the real
// database, so no real student can be emailed. Resend is stubbed.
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
const {
  getAllFeedback, getFeedbackForm, getPublishedFeedback, saveFeedback, sendFeedbackRequests, setPublished, toFeedbackRow,
} = await import('../src/lib/feedback.js');

const slug = `test-fb-${Date.now()}`;
courseNames[slug] = 'Test Course';

after(async () => {
  await supabase.from('enrolments').delete().eq('course_slug', slug);
  await supabase.from('workshops').delete().eq('course_slug', slug);
});

// Trainings are closed, so the live site never lists them.
async function enrol(name, startsIn, endsIn = null, status = 'confirmed') {
  const { data: workshop, error } = await supabase.from('workshops').insert({
    course_slug: slug, venue: 'Hall', trainer_name: 'T', fee: '0', status: 'closed',
    start_date: dateInKigali(startsIn), end_date: endsIn === null ? null : dateInKigali(endsIn),
  }).select('id').single();
  assert.ifError(error);
  const { data, error: enrolError } = await supabase.from('enrolments').insert({
    course_slug: slug, workshop_id: workshop.id, first_name: name, last_name: 'Test', email: `${name}-${slug}@example.org`,
    phone: '+250700000000', category: 'Individual', mode: 'In-Person', level: 'Complete Beginner', status,
  }).select('id').single();
  assert.ifError(enrolError);
  return data.id;
}

test('a feedback form is checked and tidied', () => {
  assert.deepEqual(toFeedbackRow({ rating: 5, liked: ' Great ', improve: ' ', mayPublish: true }),
    { rating: 5, liked: 'Great', improve: null, may_publish: true });
  assert.equal(toFeedbackRow({ rating: 3, mayPublish: 'yes' }).may_publish, false, 'only a real yes counts');
  for (const bad of [undefined, {}, { rating: 0 }, { rating: 6 }, { rating: '5' }, { rating: 4.5 },
    { rating: 5, liked: 'x'.repeat(1001) }, { rating: 5, improve: 'x'.repeat(1001) }]) {
    assert.equal(toFeedbackRow(bad), null);
  }
});

test('students are asked once, after the last day of their training', async () => {
  await Promise.all([
    enrol('yesterday', -1), enrol('long', -30, -1), enrol('missed', -7),
    enrol('today', 0), enrol('running', -3, 2), enrol('old', -8), enrol('pending', -1, null, 'pending'),
  ]);
  const asked = () => sent.map(({ to }) => to.split('-')[0]).sort();

  failFor = `long-${slug}@example.org`;
  assert.deepEqual(await sendFeedbackRequests({ courseSlug: slug }), { sent: 2, failed: 1 });
  failFor = null;
  await Promise.all([sendFeedbackRequests({ courseSlug: slug }), sendFeedbackRequests({ courseSlug: slug })]);
  assert.deepEqual(asked(), ['long', 'missed', 'yesterday']);
  assert.equal(sent[0].subject, 'How was your Test Course training?');
  assert.match(sent[0].html, /\/pages\/feedback\?id=[0-9a-f-]{36}"/);
});

test('feedback is accepted once, and shown only if its writer allowed it', async () => {
  const [yes, no, early, pending] = await Promise.all([
    enrol('Yes', -1), enrol('No', -1), enrol('Early', 1), enrol('Pending', -1, null, 'pending'),
  ]);
  const state = async (id) => (await getFeedbackForm(id))?.state;
  assert.deepEqual(await Promise.all([yes, early, pending].map(state)), ['open', 'early', undefined]);

  assert.equal(await saveFeedback(yes, toFeedbackRow({ rating: 5, liked: slug, mayPublish: true })), true);
  assert.equal(await saveFeedback(yes, toFeedbackRow({ rating: 1 })), false, 'once only');
  assert.equal(await state(yes), 'done');
  await saveFeedback(no, toFeedbackRow({ rating: 4, liked: `private ${slug}` }));

  const idOf = Object.fromEntries((await getAllFeedback())
    .filter((f) => f.enrolment.course_slug === slug).map((f) => [f.enrolment.first_name, f.id]));
  assert.equal(await setPublished(idOf.No, true), false);
  const { error } = await supabase.from('training_feedback')
    .update({ published_at: new Date().toISOString() }).eq('id', idOf.No);
  assert.ok(error, 'the database refuses it too');

  const shown = async () => (await getPublishedFeedback()).filter((f) => f.quote.includes(slug));
  try {
    assert.equal(await setPublished(idOf.Yes, true), true);
    assert.deepEqual(await shown(), [{ rating: 5, quote: slug, firstName: 'Yes', courseName: 'Test Course' }]);
  } finally {
    // At once, as this is the live homepage.
    await setPublished(idOf.Yes, false);
  }
  assert.deepEqual(await shown(), []);
});
