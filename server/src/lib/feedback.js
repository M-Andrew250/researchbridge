import { supabase } from '../config/supabaseClient.js';
import { courseNames } from './courseNames.js';
import { dateInKigali, todayInKigali } from './dates.js';
import { sendFeedbackRequestEmail } from './email.js';
import { remindOnce } from './remindOnce.js';
import { trainingDates } from './trainingInfo.js';

// One run emails at most this many people, to stay within Resend's
// daily limit.
const MAX_PER_RUN = 100;
const MAX_TEXT = 1000;
const MAX_SHOWN = 6;

const nameOf = (slug) => courseNames[slug] || slug;

// Asks confirmed students how their training was, the day after it ends
// (or up to a week later if runs were missed). Each person is asked once.
// A closed training counts too: it may have been closed once it was over.
// courseSlug limits it to one course (used by the tests).
export async function sendFeedbackRequests({ courseSlug } = {}) {
  const range = (column) => `${column}.gte.${dateInKigali(-7)},${column}.lte.${dateInKigali(-1)}`;
  let query = supabase
    .from('enrolments')
    .select('id, email, first_name, course_slug, workshop:workshops!inner(*)')
    .eq('status', 'confirmed')
    .is('feedback_requested_at', null)
    .or(`and(${range('end_date')}),and(end_date.is.null,${range('start_date')})`, { referencedTable: 'workshop' })
    .order('created_at')
    .limit(MAX_PER_RUN);
  if (courseSlug) query = query.eq('course_slug', courseSlug);
  const { data: students, error } = await query;
  if (error) throw error;

  let sent = 0;
  let failed = 0;
  for (const student of students) {
    const result = await remindOnce(student.id, 'feedback_requested_at', () => sendFeedbackRequestEmail({
      to: student.email,
      firstName: student.first_name,
      courseName: nameOf(student.course_slug),
      enrolmentId: student.id,
    }));
    if (result === 'sent') sent += 1;
    if (result === 'failed') failed += 1;
  }
  return { sent, failed };
}

// What the feedback form needs, or null if this enrolment has no training
// to comment on. state: 'early' (not over yet), 'done' (already sent) or
// 'open'. Whoever has the enrolment's ID, from the email, may use the form.
export async function getFeedbackForm(enrolmentId) {
  const { data, error } = await supabase
    .from('enrolments')
    .select('first_name, last_name, course_slug, workshop:workshops!inner(start_date, end_date), feedback:training_feedback(id)')
    .eq('id', enrolmentId)
    .eq('status', 'confirmed')
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;

  const isOver = (data.workshop.end_date || data.workshop.start_date) <= todayInKigali();
  const openState = isOver ? 'open' : 'early';
  return {
    state: data.feedback ? 'done' : openState,
    firstName: data.first_name,
    lastName: data.last_name,
    courseName: nameOf(data.course_slug),
    dates: trainingDates(data.workshop),
  };
}

// Checks a submitted form and returns it as a table row, or null.
export function toFeedbackRow(body) {
  const rating = body?.rating;
  const [liked, improve] = [body?.liked, body?.improve].map((text) => String(text ?? '').trim() || null);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return null;
  if (liked?.length > MAX_TEXT || improve?.length > MAX_TEXT) return null;
  return { rating, liked, improve, may_publish: body.mayPublish === true };
}

// Returns false if this enrolment already has feedback.
export async function saveFeedback(enrolmentId, row) {
  const { error } = await supabase.from('training_feedback').insert({ enrolment_id: enrolmentId, ...row });
  if (error?.code === '23505') return false;
  if (error) throw error;
  return true;
}

// Newest first, with who wrote it, for the admin panel.
export async function getAllFeedback() {
  const { data, error } = await supabase
    .from('training_feedback')
    .select('*, enrolment:enrolments(first_name, last_name, course_slug, workshop:workshops(start_date, venue))')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data;
}

// Shows a comment on the website or takes it down. Returns false if there
// is no such comment, or its writer didn't allow it.
export async function setPublished(id, published) {
  let query = supabase
    .from('training_feedback')
    .update({ published_at: published ? new Date().toISOString() : null })
    .eq('id', id);
  if (published) query = query.eq('may_publish', true).not('liked', 'is', null);
  const { data, error } = await query.select('id');
  if (error) throw error;
  return data.length > 0;
}

// What the homepage shows: first names only.
export async function getPublishedFeedback() {
  const { data, error } = await supabase
    .from('training_feedback')
    .select('rating, liked, enrolment:enrolments(first_name, course_slug)')
    .not('published_at', 'is', null)
    .order('published_at', { ascending: false })
    .limit(MAX_SHOWN);
  if (error) throw error;
  return data.map(({ rating, liked, enrolment }) => ({
    rating, quote: liked, firstName: enrolment.first_name, courseName: nameOf(enrolment.course_slug),
  }));
}
