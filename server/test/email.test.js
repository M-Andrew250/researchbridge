// Checks the content of the team alert emails without sending anything:
// a fake API key plus a stubbed fetch captures what would go to Resend.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.RESEND_API_KEY = 're_test';
process.env.ADMIN_EMAIL = 'team@example.org';

let sent;
let sentKey;
let reply = { id: 'test' };
globalThis.fetch = async (_url, options) => {
  sent = JSON.parse(options.body);
  sentKey = new Headers(options.headers).get('Idempotency-Key');
  return new Response(JSON.stringify(reply), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  });
};

const {
  sendAttemptsResetEmail, sendCourseCompletedEmail, sendCourseOpenEmail, sendGroupEmail, sendNewContactAdminNotification,
  sendNewThesisRequestAdminNotification, sendPaymentReceivedEmail, sendPaymentToCheckAdminNotification,
  sendNewFeedbackAdminNotification, sendPendingEnrolmentsReminder, sendThesisStatusEmail,
} = await import('../src/lib/email.js');
const { reportError } = await import('../src/lib/errorAlerts.js');

test('contact alert goes to the team, with form text escaped', async () => {
  await sendNewContactAdminNotification({
    firstName: 'Ann\nX', lastName: 'Lee', email: 'ann@example.org',
    message: 'Hi <a href="https://bad.example">click</a>',
  });
  assert.equal(sent.to, 'team@example.org');
  assert.equal(sent.subject, 'New contact message — Ann X Lee');
  assert.ok(sent.html.includes('ann@example.org'));
  assert.ok(sent.html.includes('&lt;a href=&quot;https://bad.example&quot;&gt;'));
  assert.ok(!sent.html.includes('<a href="https://bad.example">'));
  assert.ok(!sent.html.includes('Category'), 'empty fields are left out');
});

test('thesis alert lists the details, with form text escaped', async () => {
  await sendNewThesisRequestAdminNotification({
    firstName: 'Ann', lastName: 'Lee', email: 'ann@example.org', phone: '+250700000000',
    documentType: 'PhD Thesis', serviceType: 'Editing Only', wordCount: '12000',
    instructions: '<img src=x>', fileCount: 2,
  });
  assert.equal(sent.to, 'team@example.org');
  assert.equal(sent.subject, 'New thesis request — PhD Thesis (Editing Only)');
  assert.ok(sent.html.includes('12000'));
  assert.ok(sent.html.includes('&lt;img src=x&gt;'));
  assert.ok(!sent.html.includes('<img src=x>'));
});

test('course-open and attempts-reset emails go to the student with the right link', async () => {
  const student = { to: 'ann@example.org', firstName: '<b>Ann</b>', courseName: 'Excel for Professionals' };
  assert.equal(await sendCourseOpenEmail({ ...student, courseSlug: 'excel' }), true);
  assert.equal(sent.to, 'ann@example.org');
  assert.ok(sent.html.includes('/pages/enrol?course=excel&mode=Online'));
  assert.ok(!sent.html.includes('<b>Ann</b>'));

  await sendAttemptsResetEmail({ ...student, quizTitle: 'Quiz <1>', attempts: 3, enrolmentId: 'abc' });
  assert.equal(sent.to, 'ann@example.org');
  assert.ok(sent.html.includes('3 new attempts'));
  assert.ok(sent.html.includes('Quiz &lt;1&gt;'));
  assert.ok(sent.html.includes('/pages/learn?enrolment=abc'));
});

test('certificate email tells the student which address to log in with', async () => {
  await sendCourseCompletedEmail({ to: 'ann@example.org', firstName: '<b>Ann</b>', courseName: 'Excel for Professionals' });
  assert.equal(sent.to, 'ann@example.org');
  assert.ok(sent.html.includes('/pages/dashboard'));
  assert.ok(sent.html.includes('<strong>ann@example.org</strong>'));
  assert.ok(!sent.html.includes('<b>Ann</b>'));
});

test('weekly reminder lists pending enrolments for the team', async () => {
  const row = { name: '<i>Ann</i> Lee', courseName: 'Excel for Professionals', mode: 'In-Person', daysWaiting: 12 };
  assert.equal(await sendPendingEnrolmentsReminder([row]), true);
  assert.equal(sent.to, 'team@example.org');
  assert.equal(sent.subject, '1 enrolment waiting for a reply');
  assert.ok(sent.html.includes('12 days'));
  assert.ok(sent.html.includes('&lt;i&gt;Ann&lt;/i&gt; Lee'));

  await sendPendingEnrolmentsReminder(Array(53).fill(row));
  assert.equal(sent.subject, '53 enrolments waiting for a reply');
  assert.ok(sent.html.includes('and 3 more'));
});

test('thesis status email goes to the client, and "new" sends nothing', async () => {
  const request = { to: 'ann@example.org', firstName: '<b>Ann</b>', documentType: 'PhD Thesis' };
  for (const status of ['in_progress', 'completed', 'cancelled']) {
    sent = null;
    await sendThesisStatusEmail({ ...request, status });
    assert.equal(sent.to, 'ann@example.org');
    assert.ok(sent.html.includes('PhD Thesis'));
    assert.ok(!sent.html.includes('<b>Ann</b>'));
  }
  sent = null;
  await sendThesisStatusEmail({ ...request, status: 'new' });
  assert.equal(sent, null);
});

test('payment emails: the team gets the ID to check, the student a receipt', async () => {
  await sendPaymentToCheckAdminNotification({
    firstName: '<b>Ann</b>', lastName: 'Lee', email: 'ann@example.org', phone: '+250700000000',
    courseName: 'Excel for Professionals', category: 'Individual', amountRwf: 50750, reference: '12345678901',
  });
  assert.equal(sent.to, 'team@example.org');
  assert.ok(sent.html.includes('12345678901'));
  assert.ok(sent.html.includes('RWF 50,750'));
  assert.ok(!sent.html.includes('<b>Ann</b>'));

  await sendPaymentReceivedEmail({ to: 'ann@example.org', firstName: 'Ann', courseName: 'Excel for Professionals', enrolmentId: 'abc',
    receipt: { number: 'RBC-1001', lines: [['Received from', '<b>Ann</b> Lee'], ['Amount received', 'RWF 50,750']] } });
  assert.equal(sent.to, 'ann@example.org');
  assert.equal(sent.subject, 'Your receipt RBC-1001 — Excel for Professionals');
  assert.ok(sent.html.includes('RWF 50,750'));
  assert.ok(sent.html.includes('/pages/enrolment-detail?id=abc#payment'));
  assert.ok(!sent.html.includes('<b>Ann</b>'));
});

test('new feedback goes to the team, with the answers escaped', async () => {
  await sendNewFeedbackAdminNotification({
    firstName: 'Ann', lastName: 'Lee', courseName: 'Excel for Professionals', dates: '6 February 2027',
    rating: 2, liked: null, improve: '<img src=x>', may_publish: false,
  });
  assert.equal(sent.to, 'team@example.org');
  assert.equal(sent.subject, 'Training feedback: 2 out of 5 — Excel for Professionals');
  assert.ok(sent.html.includes('&lt;img src=x&gt;'));
  assert.ok(!sent.html.includes('What they liked'), 'empty answers are left out');
});

test('a group email goes to each student separately, with a copy to the team', async () => {
  reply = { data: [], errors: [{ index: 1, message: 'invalid' }] };
  const failed = await sendGroupEmail({
    people: [
      { email: 'ann@example.org', firstName: '<b>Ann</b>', courses: ['Excel for Professionals'] },
      { email: 'bad', firstName: 'Bo', courses: ['Stata for Econometrics'] },
    ],
    subject: 'New\ndates', message: 'Hello <img src=x>', idempotencyKey: 'group-email/1',
  });
  reply = { id: 'test' };

  assert.deepEqual(failed, ['bad']);
  assert.equal(sentKey, 'group-email/1');
  assert.deepEqual(sent.map((email) => email.to), ['ann@example.org', 'bad', 'team@example.org']);
  const [ann, , copy] = sent;
  assert.equal(ann.subject, 'New dates');
  assert.equal(ann.reply_to, 'team@example.org');
  assert.ok(ann.html.includes('&lt;b&gt;Ann&lt;/b&gt;'));
  assert.ok(ann.html.includes('Hello &lt;img src=x&gt;'));
  assert.ok(ann.html.includes('Excel for Professionals'));
  assert.ok(!ann.html.includes('Stata'), 'nobody sees the others');
  assert.ok(copy.html.includes('ann@example.org'));
});

test('error alerts: once an hour per problem, five an hour in all', async () => {
  const report = async (context) => {
    sent = null;
    await reportError(context, new Error('<b>boom</b>'));
    return sent;
  };
  const alert = await report('GET /api/a');
  assert.equal(alert.to, 'team@example.org');
  assert.equal(alert.subject, 'Website error — GET /api/a');
  assert.ok(alert.html.includes('&lt;b&gt;boom&lt;/b&gt;'));
  assert.match(sentKey, /^error-alert\/GET-\/api\/a\/\d+$/);

  assert.equal(await report('GET /api/a'), null, 'same problem again');
  for (const name of ['b', 'c', 'd', 'e']) assert.ok(await report(name));
  assert.equal(await report('f'), null, 'over the hourly limit');
});
