import { createHash, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { supabase } from '../config/supabaseClient.js';
import { courseNames } from '../lib/courseNames.js';
import { sendPendingEnrolmentsReminder } from '../lib/email.js';
import { sendServerError } from '../lib/errors.js';

export const remindersRouter = Router();

const hash = (value) => createHash('sha256').update(value).digest();

// POST /api/reminders/pending-enrolments — called once a week by
// .github/workflows/weekly-reminder.yml, which proves itself with
// CRON_SECRET. The response holds no figures or names, because it ends
// up in the workflow's log.
remindersRouter.post('/pending-enrolments', async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return res.status(503).json({ error: 'CRON_SECRET is not set on the server.' });
  }
  if (!timingSafeEqual(hash(req.headers.authorization || ''), hash(`Bearer ${secret}`))) {
    return res.status(401).json({ error: 'Not authorised.' });
  }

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
