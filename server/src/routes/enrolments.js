import { Router } from 'express';
import { supabase } from '../config/supabaseClient.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { optionalAuth } from '../middleware/optionalAuth.js';
import { getEnrolmentProgress } from '../lib/enrolmentProgress.js';
import { courseNames, NON_COURSE_SLUGS } from '../lib/courseNames.js';
import { getOpenOnlineCourses } from '../lib/onlineCourses.js';
import {
  sendEnrolmentConfirmationEmail, sendEnrolmentCancelledEmail, sendNewEnrolmentAdminNotification,
  sendPaymentToCheckAdminNotification,
} from '../lib/email.js';
import { getUpcomingWorkshops, isFull, isFullError } from '../lib/workshops.js';
import { getPayment, saveReference, toReference } from '../lib/payments.js';
import { leaveTrainingWaitlist, updateTrainingWaitlistLater } from '../lib/trainingWaitlist.js';
import { todayInKigali } from '../lib/dates.js';
import { sendServerError } from '../lib/errors.js';
import { strictLimiter } from '../middleware/rateLimiters.js';

export const enrolmentsRouter = Router();

// Must match the CHECK constraints in the migrations exactly.
const CATEGORIES = ['Individual', 'Group (5–10 people)', 'Group (10+ people)'];
const MODES = ['Online', 'In-Person'];
const LEVELS = ['Complete Beginner', 'Some Basic Knowledge', 'Intermediate'];

// Selects an enrolment row together with its linked workshop (null
// for online enrolments), used by both /me and /:id below.
const ENROLMENT_SELECT = '*, workshop:workshops(*)';

// POST /api/enrolments — guests and logged-in users can both submit
// (pages/enrol.html). If a valid session is present, the enrolment
// is linked to that profile via user_id. Online enrolments always need
// an account, and the course must have lessons (otherwise: waitlist).
enrolmentsRouter.post('/', strictLimiter, optionalAuth, async (req, res) => {
  const {
    courseSlug, firstName, lastName, email, phone, country,
    organisation, category, mode, level, comments, workshopId,
    marketingOptIn, consentAccepted,
  } = req.body;

  const required = { courseSlug, firstName, lastName, email, phone, country, category, mode, level };
  const missing = Object.entries(required).filter(([, v]) => !v || !String(v).trim());
  if (missing.length > 0) {
    return res.status(400).json({
      error: `Missing required field(s): ${missing.map(([k]) => k).join(', ')}`,
    });
  }

  if (!consentAccepted) {
    return res.status(400).json({ error: 'Please agree to the ResearchBridge Terms & Privacy policy to continue.' });
  }

  if (!courseNames[courseSlug]) {
    return res.status(400).json({ error: 'Invalid course.' });
  }
  if (!CATEGORIES.includes(category)) {
    return res.status(400).json({ error: 'Invalid category.' });
  }
  if (!MODES.includes(mode)) {
    return res.status(400).json({ error: 'Invalid mode.' });
  }
  if (!LEVELS.includes(level)) {
    return res.status(400).json({ error: 'Invalid level.' });
  }

  if (mode === 'Online') {
    if (!NON_COURSE_SLUGS.includes(courseSlug)) {
      let openCourses;
      try {
        openCourses = await getOpenOnlineCourses();
      } catch (err) {
        return sendServerError(res, err, 'enrolments.create.openCourses');
      }
      if (!openCourses.includes(courseSlug)) {
        return res.status(409).json({
          error: 'This course isn’t open online yet. You can join the waitlist instead.',
          waitlist: true,
        });
      }
    }

    // Without an account there's no way to open lessons or track progress.
    if (!req.user) {
      return res.status(401).json({ error: 'Please log in to enrol in an online course.' });
    }

    // Only one active (incomplete) online enrolment at a time — the
    // user must finish (100%) before starting another.
    const { data: existingOnline, error: existingError } = await supabase
      .from('enrolments')
      .select('id, course_slug')
      .eq('user_id', req.user.id)
      .eq('mode', 'Online')
      .neq('status', 'cancelled');

    if (existingError) {
      return sendServerError(res, existingError, 'enrolments.create.checkOnline');
    }

    // The catch-all options have no lessons, so they'd sit at 0%
    // forever (and they're hidden from the dashboard, so the user
    // couldn't even cancel them) — they must never count as an
    // unfinished course.
    for (const e of existingOnline.filter((x) => !NON_COURSE_SLUGS.includes(x.course_slug))) {
      const { percent } = await getEnrolmentProgress(e.course_slug, req.user.id, e.id);
      if (percent < 100) {
        return res.status(400).json({
          error: `Please complete your current online course (${courseNames[e.course_slug] || e.course_slug}, ${percent}% done) before enrolling in another.`,
        });
      }
    }
  }

  let validatedWorkshopId = null;
  let validatedWorkshop = null;
  if (mode === 'In-Person') {
    // Don't let someone apply twice for the same in-person course.
    // A cancelled prior application doesn't block re-applying.
    if (req.user) {
      const { data: existingApplication, error: existingAppError } = await supabase
        .from('enrolments')
        .select('id')
        .eq('user_id', req.user.id)
        .eq('course_slug', courseSlug)
        .eq('mode', 'In-Person')
        .neq('status', 'cancelled')
        .maybeSingle();

      if (existingAppError) {
        return sendServerError(res, existingAppError, 'enrolments.create.checkInPerson');
      }
      if (existingApplication) {
        return res.status(409).json({
          error: 'You have already applied for this course.',
          existingEnrolmentId: existingApplication.id,
        });
      }
    }

    // The training date chosen on the form. Left out when the course has
    // none scheduled, or none that suits: the team then arranges one.
    if (workshopId) {
      const { data: workshop, error: workshopError } = await supabase
        .from('workshops')
        .select('*')
        .eq('id', workshopId)
        .eq('course_slug', courseSlug)
        .eq('status', 'upcoming')
        .gte('start_date', todayInKigali())
        .single();

      if (workshopError || !workshop) {
        return res.status(400).json({ error: 'Selected workshop is no longer available. Please choose another date.' });
      }
      validatedWorkshopId = workshop.id;
      validatedWorkshop = workshop;
    }
  }

  const { data, error } = await supabase
    .from('enrolments')
    .insert({
      user_id: req.user?.id ?? null,
      course_slug: courseSlug,
      first_name: firstName,
      last_name: lastName,
      email,
      phone,
      country,
      organisation: organisation || null,
      category,
      mode,
      level,
      comments: comments || null,
      workshop_id: validatedWorkshopId,
      marketing_opt_in: !!marketingOptIn,
      consent_accepted_at: new Date().toISOString(),
    })
    .select()
    .single();

  if (error && isFullError(error)) {
    return res.status(409).json({
      error: 'Sorry, this training is now full. You can join its waitlist or choose another date.',
      trainingFull: true,
    });
  }
  if (error) {
    return sendServerError(res, error, 'enrolments.create.insert');
  }

  if (validatedWorkshopId) {
    leaveTrainingWaitlist(validatedWorkshopId, email)
      .then(() => updateTrainingWaitlistLater(validatedWorkshopId))
      .catch((err) => console.error('[waitlist] leaving failed:', err.message));
  }

  // Don't let an email hiccup block the response — the enrolment
  // itself already succeeded by this point. Cross-sells the soonest
  // upcoming in-person workshop, skipping the one just booked (if
  // any) so we're never recommending the session they already have.
  getUpcomingWorkshops()
    .catch(() => [])
    .then((upcoming) => {
      const candidate = upcoming.find((w) => w.id !== validatedWorkshopId && !isFull(w));
      const nextWorkshop = candidate ? {
        id: candidate.id,
        courseSlug: candidate.course_slug,
        courseName: courseNames[candidate.course_slug] || candidate.course_slug,
        venue: candidate.venue,
        start_date: candidate.start_date,
        end_date: candidate.end_date,
      } : null;

      return sendEnrolmentConfirmationEmail({
        to: email,
        firstName,
        courseSlug,
        courseName: courseNames[courseSlug] || courseSlug,
        mode,
        category,
        level,
        workshop: validatedWorkshop,
        nextWorkshop,
      });
    })
    .catch((err) => console.error('[email] enrolment confirmation failed:', err.message));

  sendNewEnrolmentAdminNotification({
    firstName,
    lastName,
    email,
    phone,
    courseName: courseNames[courseSlug] || courseSlug,
    mode,
    category,
    level,
    organisation,
    workshop: validatedWorkshop,
    comments,
  }).catch((err) => console.error('[email] new enrolment admin notification failed:', err.message));

  res.status(201).json(data);
});

// POST /api/enrolments/claim — links any guest (unauthenticated)
// enrolments matching the now-logged-in user's email to their
// account, so an in-person application submitted before creating an
// account becomes visible in their dashboard once they do. Called
// automatically on every sign-in (see main.js's SIGNED_IN handler) —
// safe to call repeatedly, since it only ever touches rows that are
// still unclaimed (user_id is null).
// Thesis requests sent as a guest are linked the same way.
enrolmentsRouter.post('/claim', requireAuth, async (req, res) => {
  try {
    const [claimed, claimedThesisRequests] = await Promise.all([
      claimGuestRows('enrolments', req.user),
      claimGuestRows('thesis_requests', req.user),
    ]);
    res.json({ claimed, claimedThesisRequests });
  } catch (err) {
    sendServerError(res, err, 'enrolments.claim');
  }
});

async function claimGuestRows(table, user) {
  // ilike gives a case-insensitive match, but it also treats `_`, `%`
  // and `*` in the email as wildcards — so j_doe@x.com would match
  // jadoe@x.com. It's only used to narrow the candidates; the exact
  // (case-insensitive) comparison below decides what's claimed.
  const userEmail = (user.email || '').toLowerCase();
  if (!userEmail) return 0;

  const { data: candidates, error: findError } = await supabase
    .from(table)
    .select('id, email')
    .is('user_id', null)
    .ilike('email', userEmail);
  if (findError) throw findError;

  const ids = candidates
    .filter((row) => (row.email || '').trim().toLowerCase() === userEmail)
    .map((row) => row.id);
  if (ids.length === 0) return 0;

  const { data, error } = await supabase
    .from(table)
    .update({ user_id: user.id })
    .in('id', ids)
    .is('user_id', null)
    .select('id');
  if (error) throw error;

  return data.length;
}

// GET /api/enrolments/me — the logged-in user's own enrolments, with
// workshop details attached, and a learning-progress percentage for
// online enrolments (pages/dashboard.html).
enrolmentsRouter.get('/me', requireAuth, async (req, res) => {
  const { data, error } = await supabase
    .from('enrolments')
    .select(ENROLMENT_SELECT)
    .eq('user_id', req.user.id)
    .order('created_at', { ascending: false });

  if (error) {
    return sendServerError(res, error, 'enrolments.me');
  }

  const visibleEnrolments = data.filter((e) => !NON_COURSE_SLUGS.includes(e.course_slug));

  const withProgress = await Promise.all(visibleEnrolments.map(async (e) => {
    if (e.mode !== 'Online') return { ...e, progressPercent: null };
    // completedAt reflects any stamp getEnrolmentProgress just made
    // in this same call — e.completed_at above would still be the
    // stale pre-update value fetched before that happened.
    const { percent, completedAt } = await getEnrolmentProgress(e.course_slug, req.user.id, e.id);
    return { ...e, progressPercent: percent, completed_at: completedAt };
  }));

  res.json(withProgress);
});

// GET /api/enrolments/:id — a single enrolment's full details,
// including its workshop, for the enrolment detail page. Only the
// owning user can view it.
enrolmentsRouter.get('/:id', requireAuth, async (req, res) => {
  const { data, error } = await supabase
    .from('enrolments')
    .select(ENROLMENT_SELECT)
    .eq('id', req.params.id)
    .eq('user_id', req.user.id)
    .single();

  if (error) {
    return res.status(404).json({ error: 'Enrolment not found.' });
  }

  res.json(data);
});

// Shared by the two payment routes below: the user's own enrolment, or
// null (after answering with a 404).
async function findOwnEnrolment(req, res) {
  const { data, error } = await supabase
    .from('enrolments')
    .select(ENROLMENT_SELECT)
    .eq('id', req.params.id)
    .eq('user_id', req.user.id)
    .single();
  if (error) {
    res.status(404).json({ error: 'Enrolment not found.' });
    return null;
  }
  return data;
}

// GET /api/enrolments/:id/payment — how much to pay and where, or where
// the payment stands (see describePayment).
enrolmentsRouter.get('/:id/payment', requireAuth, async (req, res) => {
  try {
    const enrolment = await findOwnEnrolment(req, res);
    if (enrolment) res.json(await getPayment(enrolment));
  } catch (err) {
    sendServerError(res, err, 'enrolments.payment.get');
  }
});

// POST /api/enrolments/:id/payment — the student has paid by MoMo.
// body: { reference }. They can correct it until the team confirms the
// payment. Only the team marks an enrolment as paid.
enrolmentsRouter.post('/:id/payment', strictLimiter, requireAuth, async (req, res) => {
  const reference = toReference(req.body.reference);
  if (!reference) {
    return res.status(400).json({ error: 'Please enter the transaction ID exactly as it appears in your MoMo message.' });
  }

  try {
    const enrolment = await findOwnEnrolment(req, res);
    if (!enrolment) return;

    const payment = await getPayment(enrolment);
    const isOpen = ['due', 'submitted'].includes(payment.state);
    if (!isOpen || !(await saveReference(enrolment.id, reference, payment.amountRwf))) {
      return res.status(409).json({ error: 'This enrolment is not waiting for a payment. Please refresh the page.' });
    }

    if (reference !== enrolment.payment_reference) {
      sendPaymentToCheckAdminNotification({
        firstName: enrolment.first_name,
        lastName: enrolment.last_name,
        email: enrolment.email,
        phone: enrolment.phone,
        courseName: courseNames[enrolment.course_slug] || enrolment.course_slug,
        category: enrolment.category,
        amountRwf: payment.amountRwf,
        reference,
      }).catch((err) => console.error('[email] payment admin notification failed:', err.message));
    }
    res.json({ ...payment, state: 'submitted', reference });
  } catch (err) {
    sendServerError(res, err, 'enrolments.payment.submit');
  }
});

// POST /api/enrolments/:id/cancel — a user voluntarily stopping their
// own enrolment from the dashboard (distinct from an admin cancelling
// one via the Table Editor). body: { reason?: string }. Once
// cancelled, dashboard.html's own filtering removes the card, and
// stats/activity recompute from the remaining enrolments — there's
// nothing else to "sync" since nothing else reads this row's status.
enrolmentsRouter.post('/:id/cancel', requireAuth, async (req, res) => {
  const { reason } = req.body;

  const { data: enrolment, error: fetchError } = await supabase
    .from('enrolments')
    .select('id, status')
    .eq('id', req.params.id)
    .eq('user_id', req.user.id)
    .single();

  if (fetchError || !enrolment) {
    return res.status(404).json({ error: 'Enrolment not found.' });
  }
  if (enrolment.status === 'cancelled') {
    return res.status(400).json({ error: 'This enrolment is already cancelled.' });
  }

  const { data, error } = await supabase
    .from('enrolments')
    .update({
      status: 'cancelled',
      cancellation_reason: reason?.trim() || null,
      cancelled_at: new Date().toISOString(),
    })
    .eq('id', req.params.id)
    .select()
    .single();

  if (error) {
    return sendServerError(res, error, 'enrolments.cancel');
  }
  updateTrainingWaitlistLater(data.workshop_id);

  sendEnrolmentCancelledEmail({
    to: data.email,
    firstName: data.first_name,
    courseName: courseNames[data.course_slug] || data.course_slug,
    reason: data.cancellation_reason,
    cancelledByAdmin: false,
  }).catch((err) => console.error('[email] enrolment cancellation (user) failed:', err.message));

  res.json(data);
});
