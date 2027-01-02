import { Router } from 'express';
import { sendNewFeedbackAdminNotification } from '../lib/email.js';
import { sendServerError } from '../lib/errors.js';
import { getFeedbackForm, getPublishedFeedback, saveFeedback, toFeedbackRow } from '../lib/feedback.js';
import { strictLimiter } from '../middleware/rateLimiters.js';

export const feedbackRouter = Router();

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// GET /api/feedback/published — comments the team chose to show.
feedbackRouter.get('/published', async (req, res) => {
  try {
    res.json(await getPublishedFeedback());
  } catch (err) {
    sendServerError(res, err, 'feedback.published');
  }
});

// GET /api/feedback/:enrolmentId — the training the form is about. No
// login: people open it from an email.
feedbackRouter.get('/:enrolmentId', async (req, res) => {
  try {
    const form = UUID.test(req.params.enrolmentId) ? await getFeedbackForm(req.params.enrolmentId) : null;
    if (!form) return res.status(404).json({ error: 'This feedback link is not valid.' });
    const { lastName: _lastName, ...visible } = form;
    res.json(visible);
  } catch (err) {
    sendServerError(res, err, 'feedback.form');
  }
});

// POST /api/feedback/:enrolmentId — body: { rating, liked, improve,
// mayPublish }. Accepted once.
feedbackRouter.post('/:enrolmentId', strictLimiter, async (req, res) => {
  const row = toFeedbackRow(req.body);
  if (!row) {
    return res.status(400).json({ error: 'Please choose a rating, and keep each answer under 1,000 characters.' });
  }
  try {
    const form = UUID.test(req.params.enrolmentId) ? await getFeedbackForm(req.params.enrolmentId) : null;
    if (!form) return res.status(404).json({ error: 'This feedback link is not valid.' });
    if (form.state === 'early') return res.status(409).json({ error: 'This training is not over yet.' });
    if (form.state === 'done' || !(await saveFeedback(req.params.enrolmentId, row))) {
      return res.status(409).json({ error: 'We already have your feedback for this training. Thank you!' });
    }
    res.status(201).json({ ok: true });

    sendNewFeedbackAdminNotification({ ...form, ...row })
      .catch((err) => console.error('[email] feedback admin notification failed:', err.message));
  } catch (err) {
    sendServerError(res, err, 'feedback.submit');
  }
});
