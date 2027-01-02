import { createHash, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { supabase } from '../config/supabaseClient.js';
import { courseNames } from '../lib/courseNames.js';
import { sendPendingEnrolmentsReminder } from '../lib/email.js';
import { sendServerError } from '../lib/errors.js';
import { sendFeedbackRequests } from '../lib/feedback.js';
import { sendPaymentReminders } from '../lib/paymentReminders.js';
import { sendTrainingReminders } from '../lib/trainingReminders.js';
import { updateAllTrainingWaitlists } from '../lib/trainingWaitlist.js';

export const remindersRouter = Router();

const hash = (value) => createHash('sha256').update(value).digest();

// These are called on a schedule by .github/workflows, which prove
// themselves with CRON_SECRET. The responses hold no figures or names,
// because they end up in the workflows' logs.
remindersRouter.use((req, res, next) => {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return res.status(503).json({ error: 'CRON_SECRET is not set on the server.' });
  }
  if (!timingSafeEqual(hash(req.headers.authorization || ''), hash(`Bearer ${secret}`))) {
    return res.status(401).json({ error: 'Not authorised.' });
  }
  next();
});

// POST /api/reminders/trainings — daily: reminds confirmed students of a
// training that is a week or a day away.
remindersRouter.post('/trainings', async (req, res) => {
  try {
    const { failed } = await sendTrainingReminders();
    if (failed) {
      return res.status(502).json({ error: 'Some reminders could not be sent. Check the server log.' });
    }
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, err, 'reminders.trainings');
  }
});

// POST /api/reminders/payments — daily: reminds confirmed students who
// haven't paid for an upcoming training.
remindersRouter.post('/payments', async (req, res) => {
  try {
    const { failed } = await sendPaymentReminders();
    if (failed) {
      return res.status(502).json({ error: 'Some reminders could not be sent. Check the server log.' });
    }
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, err, 'reminders.payments');
  }
});

// POST /api/reminders/feedback — daily: asks students how a training that
// has just ended was.
remindersRouter.post('/feedback', async (req, res) => {
  try {
    const { failed } = await sendFeedbackRequests();
    if (failed) {
      return res.status(502).json({ error: 'Some emails could not be sent. Check the server log.' });
    }
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, err, 'reminders.feedback');
  }
});

// POST /api/reminders/waitlists — daily: tells people waiting for a
// training about an open seat, if that failed when the seat opened.
remindersRouter.post('/waitlists', async (req, res) => {
  try {
    const { failed } = await updateAllTrainingWaitlists();
    if (failed) {
      return res.status(502).json({ error: 'Some emails could not be sent. Check the server log.' });
    }
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, err, 'reminders.waitlists');
  }
});

// POST /api/reminders/pending-enrolments — weekly: emails the team every
// enrolment still pending.
remindersRouter.post('/pending-enrolments', async (req, res) => {
  const { data, error } = await supabase
    .from('enrolments')
    .select('first_name, last_name, course_slug, mode, created_at')
    .eq('status', 'pending')
    .order('created_at', { ascending: true });
  if (error) {
    return sendServerError(res, error, 'reminders.pendingEnrolments');
  }
  if (data.length === 0) {
    return res.json({ ok: true });
  }

  const sent = await sendPendingEnrolmentsReminder(data.map((e) => ({
    name: `${e.first_name} ${e.last_name}`,
    courseName: courseNames[e.course_slug] || e.course_slug,
    mode: e.mode,
    daysWaiting: Math.floor((Date.now() - new Date(e.created_at)) / 86_400_000),
  })));
  if (!sent) {
    return res.status(502).json({ error: 'The reminder email could not be sent. Check the server log.' });
  }
  res.json({ ok: true });
});
