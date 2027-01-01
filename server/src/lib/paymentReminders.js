import { supabase } from '../config/supabaseClient.js';
import { courseNames } from './courseNames.js';
import { dateInKigali } from './dates.js';
import { sendPaymentReminderEmail } from './email.js';
import { describePayment, getPaymentSettings } from './payments.js';
import { remindOnce } from './remindOnce.js';

// Leaves room for other emails in Resend's daily limit. Anyone left over
// is reminded the next day.
const MAX_PER_RUN = 50;
const DAY_MS = 86_400_000;

// The last one goes out three days before the training, or two if a run
// was missed. The first goes out three days after the place is confirmed.
// Their dates don't overlap, so nobody gets both on one day.
const REMINDERS = [
  { column: 'last_payment_reminder_at', from: 2, to: 3, confirmedDaysAgo: 1, isLast: true },
  { column: 'payment_reminder_at', from: 4, to: null, confirmedDaysAgo: 3, isLast: false },
];

const stillUnpaid = (query) => query
  .eq('status', 'confirmed')
  .is('paid_at', null)
  .is('payment_reference', null);

// Reminds confirmed students who haven't paid for an upcoming training.
// Nobody is reminded while the site can't tell them how to pay (no MoMo
// details, or a fee it can't read). courseSlug and settings are for tests.
export async function sendPaymentReminders({ courseSlug, settings } = {}) {
  const paymentSettings = settings ?? await getPaymentSettings();
  let sent = 0;
  let failed = 0;

  for (const { column, from, to, confirmedDaysAgo, isLast } of REMINDERS) {
    let query = stillUnpaid(supabase
      .from('enrolments')
      .select('*, workshop:workshops!inner(*)'))
      .is(column, null)
      .lte('confirmed_at', new Date(Date.now() - confirmedDaysAgo * DAY_MS).toISOString())
      .eq('workshop.status', 'upcoming')
      .gte('workshop.start_date', dateInKigali(from))
      .order('confirmed_at');
    if (to) query = query.lte('workshop.start_date', dateInKigali(to));
    if (courseSlug) query = query.eq('course_slug', courseSlug);
    const { data, error } = await query;
    if (error) throw error;

    for (const student of data) {
      if (sent + failed >= MAX_PER_RUN) {
        console.warn(`[reminders] stopped at ${MAX_PER_RUN} payment reminders; the rest go out tomorrow.`);
        return { sent, failed };
      }
      // Course prices aren't needed: a training has its own fee.
      const payment = describePayment(student, paymentSettings, {});
      if (payment.state !== 'due') continue;

      const result = await remindOnce(student.id, column, () => sendPaymentReminderEmail({
        to: student.email,
        firstName: student.first_name,
        courseName: courseNames[student.course_slug] || student.course_slug,
        workshop: student.workshop,
        amountRwf: payment.amountRwf,
        isGroup: payment.isGroup,
        enrolmentId: student.id,
        isLast,
      }), { stillDue: stillUnpaid });
      if (result === 'sent') sent += 1;
      if (result === 'failed') failed += 1;
    }
  }
  return { sent, failed };
}
