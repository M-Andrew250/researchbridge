import { Router } from 'express';
import { supabase } from '../config/supabaseClient.js';
import { courseNames, NON_COURSE_SLUGS } from '../lib/courseNames.js';
import { sendNewContactAdminNotification } from '../lib/email.js';
import { sendServerError } from '../lib/errors.js';
import { getOpenOnlineCourses } from '../lib/onlineCourses.js';
import { WAITLIST_CATEGORY } from '../lib/waitlist.js';
import { strictLimiter } from '../middleware/rateLimiters.js';

export const onlineCoursesRouter = Router();

// GET /api/online-courses — slugs of the courses open for online
// enrolment. Every other course shows the waitlist.
onlineCoursesRouter.get('/', async (req, res) => {
  try {
    res.json(await getOpenOnlineCourses());
  } catch (err) {
    sendServerError(res, err, 'onlineCourses.list');
  }
});

// POST /api/online-courses/waitlist — no account needed. Saved as a
// contact message, so it shows up (and can be searched and exported) in
// the admin panel's Messages tab.
onlineCoursesRouter.post('/waitlist', strictLimiter, async (req, res) => {
  const [firstName, lastName, email] = ['firstName', 'lastName', 'email']
    .map((key) => String(req.body[key] ?? '').trim());
  const { courseSlug } = req.body;

  if (!firstName || !lastName || !/^\S+@\S+\.\S+$/.test(email)) {
    return res.status(400).json({ error: 'Please enter your name and a valid email address.' });
  }
  if (!Object.hasOwn(courseNames, courseSlug) || NON_COURSE_SLUGS.includes(courseSlug)) {
    return res.status(400).json({ error: 'Please choose a course.' });
  }

  const row = {
    email: email.toLowerCase(),
    category: WAITLIST_CATEGORY,
    service_interest: courseNames[courseSlug],
  };

  const { data: existing, error: existingError } = await supabase
    .from('contact_messages')
    .select('id')
    .match(row)
    .limit(1);
  if (existingError) {
    return sendServerError(res, existingError, 'onlineCourses.waitlist.check');
  }

  // Joining twice is fine, but it shouldn't list or alert twice.
  // Someone already told about an earlier opening can join again.
  if (existing.length === 0) {
    const message = `Please let me know when ${row.service_interest} opens online.`;
    const { error } = await supabase
      .from('contact_messages')
      .insert({ ...row, first_name: firstName, last_name: lastName, message });
    if (error) {
      return sendServerError(res, error, 'onlineCourses.waitlist.create');
    }

    sendNewContactAdminNotification({
      firstName, lastName, email: row.email, category: row.category, serviceInterest: row.service_interest, message,
    }).catch((err) => console.error('[email] waitlist admin notification failed:', err.message));
  }

  res.status(201).json({ ok: true });
});
