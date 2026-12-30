import { supabase } from '../config/supabaseClient.js';

// How many tries a student gets at a quiz or exam before an admin has
// to reset them.
export const MAX_QUIZ_ATTEMPTS = 3;

// The one definition of a finished lesson: quizzes and exams must be
// passed, everything else just marked complete. A 100% course earns a
// publicly verifiable certificate, so a failed quiz can't count.
export function isLessonDone(lesson, progress) {
  return lesson.type === 'exercise' || lesson.type === 'exam'
    ? !!progress?.quiz_passed
    : !!progress?.completed;
}

// Rounds, but never shows 100% while anything is still unfinished.
export function toPercent(done, total) {
  if (!total) return 0;
  return done >= total ? 100 : Math.min(99, Math.round((done / total) * 100));
}

// Shared by: the "one active online course at a time" enrolment
// check, and the dashboard's per-card progress display. Keeping this
// in one place means both always agree on what "100%" means.
export async function getEnrolmentProgress(courseSlug, userId, enrolmentId) {
  const { data: lessons, error: lessonsError } = await supabase
    .from('lessons')
    .select('id, type, course_modules!inner(course_slug)')
    .eq('course_modules.course_slug', courseSlug);

  if (lessonsError) throw lessonsError;

  const { data: progressRows, error: progressError } = await supabase
    .from('lesson_progress')
    .select('lesson_id, completed, quiz_passed')
    .eq('user_id', userId)
    .eq('enrolment_id', enrolmentId);

  if (progressError) throw progressError;

  const progressByLesson = Object.fromEntries(progressRows.map((row) => [row.lesson_id, row]));
  const totalLessons = lessons.length;
  const completedLessons = lessons.filter((l) => isLessonDone(l, progressByLesson[l.id])).length;
  const percent = toPercent(completedLessons, totalLessons);

  // Stamp completed_at the first time any caller (dashboard load,
  // quiz submit, etc.) computes 100% for this enrolment — lazily
  // here rather than in every progress-affecting endpoint, since
  // this helper is already the single source of truth for percent.
  // The null guard makes it idempotent: never overwritten once set.
  // Callers need the resulting value (not just whether *this* call
  // set it), since a stale pre-update copy would otherwise leak into
  // API responses built from an enrolment row fetched earlier in the
  // same request.
  let completedAt = null;
  if (percent === 100 && totalLessons > 0) {
    const { data: stamped, error: stampError } = await supabase
      .from('enrolments')
      .update({ completed_at: new Date().toISOString() })
      .eq('id', enrolmentId)
      .is('completed_at', null)
      .select('completed_at')
      .maybeSingle();

    if (stampError) throw stampError;

    if (stamped) {
      completedAt = stamped.completed_at;
    } else {
      // Already stamped by an earlier call — read the existing value.
      const { data: existing, error: fetchError } = await supabase
        .from('enrolments')
        .select('completed_at')
        .eq('id', enrolmentId)
        .single();
      if (fetchError) throw fetchError;
      completedAt = existing.completed_at;
    }
  }

  return { totalLessons, completedLessons, percent, completedAt };
}
