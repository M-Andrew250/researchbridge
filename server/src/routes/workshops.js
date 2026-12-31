import { Router } from 'express';
import { sendServerError } from '../lib/errors.js';
import { getUpcomingWorkshops, isFull } from '../lib/workshops.js';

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
// but doesn't let anyone pick.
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
