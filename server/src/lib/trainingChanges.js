import { supabase } from '../config/supabaseClient.js';
import { courseNames } from './courseNames.js';
import { todayInKigali } from './dates.js';
import { sendTrainingCancelledEmails, sendTrainingMovedEmails } from './email.js';

// Moving or cancelling a training that people have applied for. Both tell
// everyone first and save afterwards, so if the emails can't be sent
// nothing has changed and the admin can try again. `requestId` stays the
// same for such a retry, so nobody is emailed twice (see sendBatch).
//
// Both return { refused } with a reason, { unsent: true }, or
// { emailed, failed }, where failed lists the addresses that were refused.

// The training with everyone to tell: active applicants, and the waitlist.
async function loadTraining(id) {
  const { data: training, error } = await supabase
    .from('workshops')
    .select('*, enrolments(id, first_name, last_name, email, phone, status, completed_at, paid_at, paid_amount_rwf, payment_reference), workshop_waitlist(id, first_name, email)')
    .eq('id', id)
    // A retry must be identical to be recognised.
    .order('id', { referencedTable: 'enrolments' })
    .order('id', { referencedTable: 'workshop_waitlist' })
    .maybeSingle();
  if (error) throw error;
  if (!training) return { refused: 'Workshop not found.' };

  const { enrolments, workshop_waitlist: waitlist, ...workshop } = training;
  const isOver = (workshop.end_date || workshop.start_date) < todayInKigali();
  if (isOver || enrolments.some((e) => e.completed_at)) {
    return { refused: 'This training has already taken place.' };
  }

  const applicants = enrolments.filter((e) => e.status !== 'cancelled');
  const emails = new Set(applicants.map((e) => e.email.trim().toLowerCase()));
  const waiting = waitlist.filter((person) => !emails.has(person.email));
  return {
    workshop,
    applicants,
    waitlist,
    people: [...applicants, ...waiting.map((person) => ({ ...person, isWaiting: true }))],
    courseName: courseNames[workshop.course_slug] || workshop.course_slug,
  };
}

const summary = (people, failed) => ({ emailed: people.length - failed.length, failed });

// `dates` holds start_date, end_date, start_time and end_time.
export async function moveTraining(id, { dates, message, requestId }) {
  const loaded = await loadTraining(id);
  if (loaded.refused) return loaded;
  const { workshop, applicants, people, courseName } = loaded;
  if (dates.start_date < todayInKigali()) return { refused: 'The new date must not be in the past.' };
  if (dates.start_date === workshop.start_date) {
    return { refused: 'That is the date it already has. To change only the times, use Edit.' };
  }

  const failed = await sendTrainingMovedEmails({
    people, courseName, message, oldWorkshop: workshop, workshop: { ...workshop, ...dates },
    idempotencyKey: `training-moved/${requestId}`,
  });
  if (!failed) return { unsent: true };

  // Reminders start again for the new date.
  if (applicants.length) {
    const { error } = await supabase
      .from('enrolments')
      .update({
        week_reminder_at: null, day_reminder_at: null, payment_reminder_at: null,
        last_payment_reminder_at: null, feedback_requested_at: null,
      })
      .in('id', applicants.map((e) => e.id));
    if (error) throw error;
  }
  const { error } = await supabase.from('workshops').update(dates).eq('id', id);
  if (error) throw error;
  return summary(people, failed);
}

export async function cancelTraining(id, { reason, requestId }) {
  const { refused } = await loadTraining(id);
  if (refused) return { refused };

  // First, so that nobody applies meanwhile, and so that the waitlist
  // isn't told about the seats that are about to open.
  const { error: closeError } = await supabase.from('workshops').update({ status: 'closed' }).eq('id', id);
  if (closeError) throw closeError;

  const { workshop, applicants, waitlist, people, courseName } = await loadTraining(id);
  const failed = await sendTrainingCancelledEmails({
    people, courseName, reason, workshop, idempotencyKey: `training-cancelled/${requestId}`,
  });
  if (!failed) return { unsent: true };

  if (applicants.length) {
    const { error } = await supabase
      .from('enrolments')
      .update({ status: 'cancelled', cancelled_at: new Date().toISOString(), cancellation_reason: reason })
      .in('id', applicants.map((e) => e.id));
    if (error) throw error;
  }
  if (waitlist.length) {
    const { error } = await supabase.from('workshop_waitlist').delete().in('id', waitlist.map((p) => p.id));
    // Harmless if they stay: nobody is emailed about a closed training.
    if (error) console.error('[trainingChanges] could not clear the waitlist:', error.message);
  }
  return summary(people, failed);
}
