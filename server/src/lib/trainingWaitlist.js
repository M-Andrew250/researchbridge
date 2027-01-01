import { supabase } from '../config/supabaseClient.js';
import { courseNames } from './courseNames.js';
import { todayInKigali } from './dates.js';
import { sendSeatOpenEmail } from './email.js';
import { remindOnce } from './remindOnce.js';
import { countSeats, isFull, selectWithSeats } from './workshops.js';

// Emails sent at a time. Anyone left over is told by the next daily run.
const MAX_PER_RUN = 50;

// An upcoming training with its seats, or null.
export async function getOpenTraining(id) {
  const { data, error } = await selectWithSeats()
    .eq('id', id)
    .eq('status', 'upcoming')
    .gte('start_date', todayInKigali())
    .maybeSingle();
  if (error) throw error;
  return data && countSeats(data);
}

// Returns false if they were already on the list.
export async function joinTrainingWaitlist({ workshopId, firstName, lastName, email }) {
  const { data, error } = await supabase
    .from('workshop_waitlist')
    .upsert(
      { workshop_id: workshopId, first_name: firstName, last_name: lastName, email: email.toLowerCase() },
      { onConflict: 'workshop_id,email', ignoreDuplicates: true },
    )
    .select('id');
  if (error) throw error;
  return data.length > 0;
}

export async function leaveTrainingWaitlist(workshopId, email) {
  const { error } = await supabase
    .from('workshop_waitlist').delete()
    .eq('workshop_id', workshopId).eq('email', email.trim().toLowerCase());
  if (error) throw error;
}

// Call this whenever a training's seats may have changed. With a seat
// free, everyone waiting is emailed once: the first to apply gets it.
// Once it's full again, those who missed out go back to waiting.
export async function updateTrainingWaitlist(workshopId) {
  const result = { sent: 0, failed: 0 };
  const training = await getOpenTraining(workshopId);
  if (!training) return result;

  if (isFull(training)) {
    const { error } = await supabase
      .from('workshop_waitlist').update({ notified_at: null })
      .eq('workshop_id', workshopId).not('notified_at', 'is', null);
    if (error) throw error;
    return result;
  }

  const { data: people, error } = await supabase
    .from('workshop_waitlist').select('id, first_name, email')
    .eq('workshop_id', workshopId).is('notified_at', null)
    .order('created_at').limit(MAX_PER_RUN);
  if (error) throw error;

  for (const person of people) {
    const outcome = await remindOnce(person.id, 'notified_at', () => sendSeatOpenEmail({
      to: person.email,
      firstName: person.first_name,
      courseName: courseNames[training.course_slug] || training.course_slug,
      workshop: training,
    }), { table: 'workshop_waitlist' });
    if (outcome !== 'skipped') result[outcome] += 1;
  }
  return result;
}

// For after a response has been sent: never throws.
export function updateTrainingWaitlistLater(workshopId) {
  if (!workshopId) return;
  updateTrainingWaitlist(workshopId)
    .catch((err) => console.error('[waitlist] training waitlist failed:', err.message));
}

// Daily, in case an email failed or the server stopped halfway.
export async function updateAllTrainingWaitlists() {
  const { data, error } = await supabase
    .from('workshop_waitlist').select('workshop_id, workshop:workshops!inner(status, start_date)')
    .is('notified_at', null)
    .eq('workshop.status', 'upcoming')
    .gte('workshop.start_date', todayInKigali());
  if (error) throw error;

  let failed = 0;
  for (const id of new Set(data.map((row) => row.workshop_id))) {
    failed += (await updateTrainingWaitlist(id)).failed;
  }
  return { failed };
}
