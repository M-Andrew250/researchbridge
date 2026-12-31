import { supabase } from '../config/supabaseClient.js';
import { courseNames } from './courseNames.js';
import { dateInKigali } from './dates.js';
import { sendTrainingReminderEmail } from './email.js';
import { remindOnce } from './remindOnce.js';

// One run emails at most this many people, to stay within Resend's
// daily limit.
const MAX_PER_RUN = 100;
const DAY_MS = 86_400_000;

// The first goes out the day before. The second goes out seven days
// before, or up to two days later if a run was missed, but not to
// someone who only just applied and has the details fresh in their inbox.
const REMINDERS = [
  { column: 'day_reminder_at', from: 1, to: 1, appliedDaysAgo: 0 },
  { column: 'week_reminder_at', from: 5, to: 7, appliedDaysAgo: 2 },
];

// Reminds confirmed students of their upcoming training. Each person is
// emailed once, however often this runs (see remindOnce). courseSlug
// limits it to one course (used by the tests).
export async function sendTrainingReminders({ courseSlug } = {}) {
  let sent = 0;
  let failed = 0;

  for (const { column, from, to, appliedDaysAgo } of REMINDERS) {
    let query = supabase
      .from('enrolments')
      .select('id, email, first_name, course_slug, workshop:workshops!inner(*)')
      .eq('status', 'confirmed')
      .is(column, null)
      .lte('created_at', new Date(Date.now() - appliedDaysAgo * DAY_MS).toISOString())
      .eq('workshop.status', 'upcoming')
      .gte('workshop.start_date', dateInKigali(from))
      .lte('workshop.start_date', dateInKigali(to))
      .order('created_at')
      .limit(MAX_PER_RUN - sent - failed);
    if (courseSlug) query = query.eq('course_slug', courseSlug);
    const { data: students, error } = await query;
    if (error) throw error;

    for (const student of students) {
      const result = await remindOnce(student.id, column, () => sendTrainingReminderEmail({
        to: student.email,
        firstName: student.first_name,
        courseName: courseNames[student.course_slug] || student.course_slug,
        workshop: student.workshop,
        isTomorrow: student.workshop.start_date === dateInKigali(1),
      }));
      if (result === 'sent') sent += 1;
      if (result === 'failed') failed += 1;
    }
    if (sent + failed >= MAX_PER_RUN) {
      console.warn(`[reminders] stopped at ${MAX_PER_RUN} training reminders; run it again to send the rest.`);
      break;
    }
  }
  return { sent, failed };
}
