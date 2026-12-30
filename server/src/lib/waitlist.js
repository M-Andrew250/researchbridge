import { supabase } from '../config/supabaseClient.js';
import { courseNames } from './courseNames.js';
import { sendCourseOpenEmail } from './email.js';

// Waitlist sign-ups are contact messages with this category and the
// course's name as service_interest. Once someone has been told their
// course is open, the category changes to the second one. The message's
// status isn't used for this: a team member who replies "we'll let you
// know" marks it responded, and that person is still waiting.
export const WAITLIST_CATEGORY = 'Online course waitlist';
export const NOTIFIED_CATEGORY = 'Online course waitlist (emailed)';

// One click emails at most this many people, a little apart, to stay
// within Resend's sending limits. The rest stay on the list.
const MAX_PER_RUN = 50;
const PAUSE_MS = 600;

const isWaitingFor = (query, courseSlug) => query
  .eq('category', WAITLIST_CATEGORY)
  .eq('service_interest', courseNames[courseSlug]);

export async function countWaiting(courseSlug) {
  const { count, error } = await isWaitingFor(
    supabase.from('contact_messages').select('id', { count: 'exact', head: true }), courseSlug,
  );
  if (error) throw error;
  return count;
}

// Tells people on a course's waitlist that it's open. Each person is
// marked before their email goes out, so clicking twice (or in two tabs)
// can't email anyone twice, and unmarked again if the email fails.
export async function emailWaitlist(courseSlug) {
  const { data: people, error } = await isWaitingFor(
    supabase.from('contact_messages').select('id, first_name, email'), courseSlug,
  ).order('created_at').limit(MAX_PER_RUN);
  if (error) throw error;

  let sent = 0;
  let failed = 0;
  for (const person of people) {
    const { data: claimed, error: claimError } = await supabase
      .from('contact_messages')
      .update({ category: NOTIFIED_CATEGORY })
      .eq('id', person.id)
      .eq('category', WAITLIST_CATEGORY)
      .select('id');
    if (claimError) throw claimError;
    if (claimed.length === 0) continue;

    const ok = await sendCourseOpenEmail({
      to: person.email,
      firstName: person.first_name,
      courseSlug,
      courseName: courseNames[courseSlug],
    });
    if (ok) {
      sent += 1;
    } else {
      failed += 1;
      const { error: undoError } = await supabase
        .from('contact_messages')
        .update({ category: WAITLIST_CATEGORY })
        .eq('id', person.id);
      if (undoError) throw undoError;
    }
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  }

  return { sent, failed, waiting: await countWaiting(courseSlug) };
}
