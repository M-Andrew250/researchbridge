import { Router } from 'express';
import { supabase } from '../config/supabaseClient.js';
import { courseNames } from '../lib/courseNames.js';
import { sendNewContactAdminNotification } from '../lib/email.js';
import { sendServerError } from '../lib/errors.js';
import { getOpenTraining, joinTrainingWaitlist, updateTrainingWaitlistLater } from '../lib/trainingWaitlist.js';
import { getUpcomingWorkshops, isFull, publicView } from '../lib/workshops.js';
import { calendarFile, googleCalendarUrl } from '../lib/trainingInfo.js';
import { strictLimiter } from '../middleware/rateLimiters.js';

export const workshopsRouter = Router();

// GET /api/workshops/next — the soonest upcoming training that still has
// a seat, across all courses, or null. Shown in the sliding bar and on
// the homepage.
workshopsRouter.get('/next', async (req, res) => {
  try {
    const workshops = await getUpcomingWorkshops();
    res.json(workshops.find((w) => !isFull(w)) ?? null);
  } catch (err) {
    sendServerError(res, err, 'workshops.next');
  }
});

// GET /api/workshops?course=<slug> — a course's upcoming trainings,
// including full ones (seats_left: 0), which the enrolment form shows
// offers a waitlist for.
workshopsRouter.get('/', async (req, res) => {
  const { course } = req.query;
  if (!course) {
    return res.status(400).json({ error: 'Missing course query parameter.' });
  }
  try {
    res.json(await getUpcomingWorkshops({ courseSlug: String(course) }));
  } catch (err) {
    sendServerError(res, err, 'workshops.list');
  }
});

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const nameOf = (training) => courseNames[training.course_slug] || training.course_slug;

// GET /api/workshops/:id — one upcoming training, for its own page
// (pages/training.html) and its link preview (netlify/edge-functions).
workshopsRouter.get('/:id', async (req, res) => {
  try {
    const training = UUID.test(req.params.id) ? await getOpenTraining(req.params.id) : null;
    if (!training) {
      return res.status(404).json({ error: 'This training is no longer open for applications.' });
    }
    res.json({ ...publicView(training), course_name: nameOf(training) });
  } catch (err) {
    sendServerError(res, err, 'workshops.get');
  }
});

// GET /api/workshops/:id/calendar — a calendar file, or with ?to=google
// a redirect to Google Calendar. Works for closed trainings too, since
// it's linked from the emails of people who already have a seat.
workshopsRouter.get('/:id/calendar', async (req, res) => {
  if (!UUID.test(req.params.id)) {
    return res.status(404).json({ error: 'Training not found.' });
  }
  const { data: training, error } = await supabase
    .from('workshops').select('*').eq('id', req.params.id).maybeSingle();
  if (error) {
    return sendServerError(res, error, 'workshops.calendar');
  }
  if (!training) {
    return res.status(404).json({ error: 'Training not found.' });
  }
  if (req.query.to === 'google') {
    return res.redirect(googleCalendarUrl(training, nameOf(training)));
  }
  res.attachment('training.ics').type('text/calendar').send(calendarFile(training, nameOf(training)));
});

// POST /api/workshops/:id/waitlist — wait for a seat in a full training.
// No account needed. Joining twice is fine and alerts the team once.
workshopsRouter.post('/:id/waitlist', strictLimiter, async (req, res) => {
  const [firstName, lastName, email] = ['firstName', 'lastName', 'email']
    .map((key) => String(req.body[key] ?? '').trim());
  if (!firstName || !lastName || !/^\S+@\S+\.\S+$/.test(email)) {
    return res.status(400).json({ error: 'Please enter your name and a valid email address.' });
  }

  try {
    const training = UUID.test(req.params.id) ? await getOpenTraining(req.params.id) : null;
    if (!training) {
      return res.status(404).json({ error: 'This training is no longer available. Please choose another date.' });
    }
    if (!isFull(training)) {
      return res.status(409).json({ error: 'Good news: a seat has just opened. You can apply for it now.', seatOpen: true });
    }

    const isNew = await joinTrainingWaitlist({ workshopId: training.id, firstName, lastName, email });
    res.status(201).json({ ok: true });

    if (isNew) {
      const courseName = nameOf(training);
      sendNewContactAdminNotification({
        firstName, lastName, email, category: 'Training waitlist', serviceInterest: courseName,
        message: `Waiting for a seat in the ${courseName} training on ${training.start_date}, ${training.venue}.`,
      }).catch((err) => console.error('[email] training waitlist admin notification failed:', err.message));
      // In case a seat opened while they were joining.
      updateTrainingWaitlistLater(training.id);
    }
  } catch (err) {
    sendServerError(res, err, 'workshops.waitlist');
  }
});
