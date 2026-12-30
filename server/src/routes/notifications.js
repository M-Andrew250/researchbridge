import { Router } from 'express';
import { supabase } from '../config/supabaseClient.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { getEnrolmentProgress } from '../lib/enrolmentProgress.js';
import { sendWelcomeEmail, sendMotivationalEmail } from '../lib/email.js';
import { courseNames } from '../lib/courseNames.js';
import { sendServerError } from '../lib/errors.js';

export const notificationsRouter = Router();

// POST /api/notifications/welcome — called from main.js right after
// a SIGNED_IN auth event (password login, or landing back here via
// an email confirmation link). Idempotent: only actually sends once
// per account, tracked by profiles.welcome_email_sent_at.
notificationsRouter.post('/welcome', requireAuth, async (req, res) => {
  const { data: profile, error } = await supabase
    .from('profiles')
    .select('full_name, welcome_email_sent_at')
    .eq('id', req.user.id)
    .single();

  if (error) {
    return sendServerError(res, error, 'notifications.welcome');
  }

  if (profile.welcome_email_sent_at) {
    return res.json({ sent: false, reason: 'already sent' });
  }

  await sendWelcomeEmail({ to: req.user.email, fullName: profile.full_name });

  await supabase
    .from('profiles')
    .update({ welcome_email_sent_at: new Date().toISOString() })
    .eq('id', req.user.id);

  res.json({ sent: true });
});

const REMINDER_GAP_MS = 7 * 24 * 60 * 60 * 1000;

// POST /api/notifications/check-progress — called from main.js right
// before signOut() fires. For every Online + Confirmed enrolment that
// isn't yet at 100%, sends a motivational reminder email — at most once
// a week per student, however often they log out. The last send is kept
// in their account's app_metadata, which only the server can change.
notificationsRouter.post('/check-progress', requireAuth, async (req, res) => {
  const lastReminder = Date.parse(req.user.app_metadata?.progress_reminder_at);
  if (Date.now() - lastReminder < REMINDER_GAP_MS) {
    return res.json({ notified: [] });
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('full_name')
    .eq('id', req.user.id)
    .single();
  const firstName = profile?.full_name?.split(' ')[0] || 'there';

  const { data: enrolments, error } = await supabase
    .from('enrolments')
    .select('id, course_slug')
    .eq('user_id', req.user.id)
    .eq('mode', 'Online')
    .eq('status', 'confirmed');

  if (error) {
    return sendServerError(res, error, 'notifications.check-progress');
  }

  const unfinished = [];
  for (const e of enrolments) {
    const { percent, totalLessons } = await getEnrolmentProgress(e.course_slug, req.user.id, e.id);
    // Nothing to encourage them towards until the course has lessons.
    if (totalLessons > 0 && percent < 100) unfinished.push({ ...e, percent });
  }
  if (unfinished.length === 0) {
    return res.json({ notified: [] });
  }

  // Recorded first: better to miss one reminder than to repeat it.
  const { error: recordError } = await supabase.auth.admin.updateUserById(req.user.id, {
    app_metadata: { progress_reminder_at: new Date().toISOString() },
  });
  if (recordError) {
    return sendServerError(res, recordError, 'notifications.check-progress.record');
  }

  const notified = [];
  for (const e of unfinished) {
    await sendMotivationalEmail({
      to: req.user.email,
      firstName,
      courseName: courseNames[e.course_slug] || e.course_slug,
      progressPercent: e.percent,
      enrolmentId: e.id,
    });
    notified.push({ courseSlug: e.course_slug, percent: e.percent });
  }

  res.json({ notified });
});
