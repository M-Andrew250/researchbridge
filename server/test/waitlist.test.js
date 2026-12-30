// Emails a waitlist for a made-up course against the real database, so
// no real person's sign-up can be touched. Resend is stubbed.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import 'dotenv/config';

process.env.RESEND_API_KEY = 're_test';

const sentTo = [];
let failFor = null;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (!String(url).startsWith('https://api.resend.com')) return realFetch(url, options);
  const { to } = JSON.parse(options.body);
  if (to === failFor) {
    return new Response(JSON.stringify({ name: 'validation_error', message: 'no' }), { status: 422 });
  }
  sentTo.push(to);
  return new Response(JSON.stringify({ id: 'test' }), { status: 200 });
};

const { supabase } = await import('../src/config/supabaseClient.js');
const { courseNames } = await import('../src/lib/courseNames.js');
const { NOTIFIED_CATEGORY, WAITLIST_CATEGORY, countWaiting, emailWaitlist } = await import('../src/lib/waitlist.js');

const slug = `test-${Date.now()}`;
const courseName = `Test Course ${slug}`;
courseNames[slug] = courseName;

after(() => supabase.from('contact_messages').delete().eq('service_interest', courseName));

test('everyone waiting is emailed once, and a failed email keeps its place', async () => {
  const person = (name, status, category = WAITLIST_CATEGORY) => ({
    first_name: name, last_name: 'Test', email: `${name}-${slug}@example.org`,
    category, service_interest: courseName, message: 'test', status,
  });
  const people = [
    person('new', 'new'), person('replied', 'responded'), person('told', 'new', NOTIFIED_CATEGORY),
    person('question', 'new', 'Individual'),
  ];
  const { error } = await supabase.from('contact_messages').insert(people);
  assert.equal(error, null);
  assert.equal(await countWaiting(slug), 2, 'not those already told, nor ordinary messages');

  failFor = people[1].email;
  assert.deepEqual(await emailWaitlist(slug), { sent: 1, failed: 1, waiting: 1 });
  assert.deepEqual(sentTo, [people[0].email]);
  const { data } = await supabase.from('contact_messages').select('category, status').eq('email', failFor).single();
  assert.deepEqual(data, { category: WAITLIST_CATEGORY, status: 'responded' }, 'still on the list');

  // Two clicks at once still send a single email.
  failFor = null;
  await Promise.all([emailWaitlist(slug), emailWaitlist(slug)]);
  assert.deepEqual(sentTo, [people[0].email, people[1].email]);
  assert.equal(await countWaiting(slug), 0);
});
