// Checks the content of the team alert emails without sending anything:
// a fake API key plus a stubbed fetch captures what would go to Resend.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.RESEND_API_KEY = 're_test';
process.env.ADMIN_EMAIL = 'team@example.org';

let sent;
globalThis.fetch = async (_url, options) => {
  sent = JSON.parse(options.body);
  return new Response(JSON.stringify({ id: 'test' }), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  });
};

const {
  sendAttemptsResetEmail, sendCourseCompletedEmail, sendCourseOpenEmail, sendNewContactAdminNotification,
  sendNewThesisRequestAdminNotification, sendPendingEnrolmentsReminder, sendThesisStatusEmail,
} = await import('../src/lib/email.js');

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
