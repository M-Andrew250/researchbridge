import { supabase } from '../config/supabaseClient.js';
import { courseNames } from './courseNames.js';
import { dateInKigali } from './dates.js';
import { sendTrainingReminderEmail } from './email.js';

// One run emails at most this many people, a little apart, to stay
// within Resend's sending limits.
const MAX_PER_RUN = 100;
const PAUSE_MS = 600;
const DAY_MS = 86_400_000;

// The first goes out the day before. The second goes out seven days
// before, or up to two days later if a run was missed, but not to
// someone who only just applied and has the details fresh in their inbox.
const REMINDERS = [
  { column: 'day_reminder_at', from: 1, to: 1, appliedDaysAgo: 0 },
  { column: 'week_reminder_at', from: 5, to: 7, appliedDaysAgo: 2 },
];

// Reminds confirmed students of their upcoming training. Each person is
// marked before their email goes out, so a repeated run can't email
// anyone twice, and unmarked again if the email fails. courseSlug limits
// it to one course (used by the tests).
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
      const { data: claimed, error: claimError } = await supabase
        .from('enrolments')
        .update({ [column]: new Date().toISOString() })
        .eq('id', student.id)
        .is(column, null)
        .select('id');
      if (claimError) throw claimError;
      if (claimed.length === 0) continue;

      const ok = await sendTrainingReminderEmail({
        to: student.email,
        firstName: student.first_name,
        courseName: courseNames[student.course_slug] || student.course_slug,
        workshop: student.workshop,
        isTomorrow: student.workshop.start_date === dateInKigali(1),
      });
      if (ok) {
        sent += 1;
      } else {
        failed += 1;
        const { error: undoError } = await supabase
          .from('enrolments').update({ [column]: null }).eq('id', student.id);
        if (undoError) throw undoError;
      }
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
    }
    if (sent + failed >= MAX_PER_RUN) {
      console.warn(`[reminders] stopped at ${MAX_PER_RUN} training reminders; run it again to send the rest.`);
      break;
    }
  }
  return { sent, failed };
}
