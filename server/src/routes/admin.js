import { Router } from 'express';
import multer from 'multer';
import { supabase } from '../config/supabaseClient.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { requireAdmin } from '../middleware/requireAdmin.js';
import { sendServerError } from '../lib/errors.js';
import {
  sendAttemptsResetEmail, sendCourseCompletedEmail, sendEnrolmentApprovedEmail, sendEnrolmentCancelledEmail,
  sendGroupEmail, sendPaymentReceivedEmail, sendThesisStatusEmail,
} from '../lib/email.js';
import { courseNames, NON_COURSE_SLUGS } from '../lib/courseNames.js';
import { countSeats, isFullError, selectWithSeats } from '../lib/workshops.js';
import { saveCoursePrices, toPriceRows } from '../lib/coursePrices.js';
import {
  describeReceipt, getPaymentSettings, getRepeatedReferences, savePaymentSettings, toSettingsRow,
} from '../lib/payments.js';
import { getAllFeedback, setPublished } from '../lib/feedback.js';
import { getOpenOnlineCourses } from '../lib/onlineCourses.js';
import { countWaiting, emailWaitlist } from '../lib/waitlist.js';
import { cancelTraining, moveTraining } from '../lib/trainingChanges.js';
import { updateTrainingWaitlistLater } from '../lib/trainingWaitlist.js';
import { MAX_QUIZ_ATTEMPTS } from '../lib/enrolmentProgress.js';

export const adminRouter = Router();

adminRouter.use(requireAuth, requireAdmin);

const STATUSES = ['pending', 'confirmed', 'cancelled'];

// GET /api/admin/enrolments — every enrolment (guest or logged-in),
// with its workshop attached, plus any quizzes the student has run out
// of attempts on (stuckQuizzes) and whether its payment ID is also on
// another enrolment, for the admin enrolment-management page. Optional
// ?status=/&mode=/&workshop= filters; unfiltered = everything, newest first.
adminRouter.get('/enrolments', async (req, res) => {
  const { status, mode, workshop } = req.query;
  if (workshop && !UUID.test(workshop)) {
    return res.status(400).json({ error: 'That is not a valid workshop.' });
  }

  let query = supabase
    .from('enrolments')
    .select('*, workshop:workshops(*)')
    .order('created_at', { ascending: false });

  if (status) query = query.eq('status', status);
  if (mode) query = query.eq('mode', mode);
  if (workshop) query = query.eq('workshop_id', workshop);

  const { data, error } = await query;

  if (error) {
    return sendServerError(res, error, 'admin.enrolments.list');
  }

  const { data: stuck, error: stuckError } = await supabase
    .from('lesson_progress')
    .select('enrolment_id, lesson_id, quiz_score, lesson:lessons(title)')
    .eq('quiz_passed', false)
    .gte('quiz_attempts', MAX_QUIZ_ATTEMPTS);

  if (stuckError) {
    return sendServerError(res, stuckError, 'admin.enrolments.stuckQuizzes');
  }

  let repeated;
  try {
    repeated = await getRepeatedReferences();
  } catch (err) {
    return sendServerError(res, err, 'admin.enrolments.repeatedReferences');
  }

  res.json(data.map((enrolment) => ({
    ...enrolment,
    referenceRepeated: repeated.has(enrolment.payment_reference),
    stuckQuizzes: stuck
      .filter((row) => row.enrolment_id === enrolment.id)
      .map((row) => ({ lessonId: row.lesson_id, title: row.lesson.title, bestScore: row.quiz_score })),
  })));
});

const MAX_GROUP_EMAIL = 50;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// POST /api/admin/enrolments/email — sends one message to the people
// behind the chosen enrolments. Someone with several gets it once.
// `requestId` identifies this message, so sending the same request again
// can't email anyone twice (see sendGroupEmail).
adminRouter.post('/enrolments/email', async (req, res) => {
  const { ids, requestId } = req.body;
  const subject = String(req.body.subject ?? '').trim();
  const message = String(req.body.message ?? '').trim();

  if (!Array.isArray(ids) || ids.length === 0 || ![...ids, requestId].every((id) => UUID.test(id))) {
    return res.status(400).json({ error: 'Choose at least one enrolment.' });
  }
  if (ids.length > MAX_GROUP_EMAIL) {
    return res.status(400).json({ error: `Choose at most ${MAX_GROUP_EMAIL} enrolments at a time.` });
  }
  if (!subject || subject.length > 150 || !message || message.length > 5000) {
    return res.status(400).json({ error: 'Write a subject (up to 150 characters) and a message (up to 5,000).' });
  }

  const { data, error } = await supabase
    .from('enrolments')
    .select('id, first_name, email, course_slug')
    .in('id', ids)
    .order('id'); // a repeated request must be identical to be recognised
  if (error) {
    return sendServerError(res, error, 'admin.enrolments.email');
  }
  if (data.length === 0) {
    return res.status(404).json({ error: 'Those enrolments no longer exist.' });
  }

  const people = new Map();
  for (const row of data) {
    const key = row.email.trim().toLowerCase();
    if (!people.has(key)) people.set(key, { email: row.email.trim(), firstName: row.first_name, courses: [] });
    const { courses } = people.get(key);
    const course = NON_COURSE_SLUGS.includes(row.course_slug)
      ? 'data analysis training'
      : courseNames[row.course_slug] || row.course_slug;
    if (!courses.includes(course)) courses.push(course);
  }

  const failed = await sendGroupEmail({
    people: [...people.values()], subject, message, idempotencyKey: `group-email/${requestId}`,
  });
  if (!failed) {
    return res.status(502).json({ error: 'The emails could not be sent. Please try again in a minute.' });
  }
  res.json({ sent: people.size - failed.length, failed });
});

// POST /api/admin/enrolments/:id/lessons/:lessonId/reset-attempts —
// gives a student who has run out of attempts a fresh set. Only touches
// a quiz they're actually stuck on; their best score is kept.
// Emails them, unless the enrolment isn't confirmed (they couldn't open it).
adminRouter.post('/enrolments/:id/lessons/:lessonId/reset-attempts', async (req, res) => {
  const { data, error } = await supabase
    .from('lesson_progress')
    .update({ quiz_attempts: 0 })
    .eq('enrolment_id', req.params.id)
    .eq('lesson_id', req.params.lessonId)
    .eq('quiz_passed', false)
    .gte('quiz_attempts', MAX_QUIZ_ATTEMPTS)
    .select('lesson:lessons(title), enrolment:enrolments(id, email, first_name, course_slug, status)');

  if (error) {
    return sendServerError(res, error, 'admin.enrolments.resetAttempts');
  }
  if (data.length === 0) {
    return res.status(404).json({ error: 'This student is not out of attempts on this quiz.' });
  }

  const [{ lesson, enrolment }] = data;
  if (enrolment.status === 'confirmed') {
    sendAttemptsResetEmail({
      to: enrolment.email,
      firstName: enrolment.first_name,
      courseName: courseNames[enrolment.course_slug] || enrolment.course_slug,
      quizTitle: lesson.title,
      attempts: MAX_QUIZ_ATTEMPTS,
      enrolmentId: enrolment.id,
    }).catch((err) => console.error('[email] attempts reset failed:', err.message));
  }

  res.json({ attemptsAllowed: MAX_QUIZ_ATTEMPTS });
});

// PATCH /api/admin/enrolments/:id/status — confirm/cancel/reset a
// single enrolment. body: { status: 'pending' | 'confirmed' | 'cancelled' }
adminRouter.patch('/enrolments/:id/status', async (req, res) => {
  const { status } = req.body;

  if (!STATUSES.includes(status)) {
    return res.status(400).json({ error: `Status must be one of: ${STATUSES.join(', ')}` });
  }

  // Needed to tell a genuine transition apart from an admin re-saving
  // a row that's already in that status, so confirmed_at doesn't move
  // and the emails below only ever fire once per enrolment.
  const { data: existing } = await supabase
    .from('enrolments')
    .select('status')
    .eq('id', req.params.id)
    .single();

  const { data, error } = await supabase
    .from('enrolments')
    .update({
      status,
      // Payment reminders count from here.
      ...(status === 'confirmed' && existing?.status !== 'confirmed' && { confirmed_at: new Date().toISOString() }),
      cancelled_at: status === 'cancelled' ? new Date().toISOString() : null,
      cancellation_reason: status === 'cancelled' ? req.body.reason || null : null,
    })
    .eq('id', req.params.id)
    .select('*, workshop:workshops(*)')
    .single();

  if (error && isFullError(error)) {
    return res.status(409).json({ error: 'That training is full. Raise its seat limit in the Workshops tab first.' });
  }
  if (error) {
    return res.status(404).json({ error: 'Enrolment not found.' });
  }
  // A seat may have opened, or the last one been taken.
  if (status !== existing?.status) updateTrainingWaitlistLater(data.workshop_id);

  if (status === 'confirmed' && existing?.status !== 'confirmed') {
    sendEnrolmentApprovedEmail({
      to: data.email,
      firstName: data.first_name,
      courseName: courseNames[data.course_slug] || data.course_slug,
      mode: data.mode,
      enrolmentId: data.id,
      workshop: data.workshop,
    }).catch((err) => console.error('[email] enrolment approved failed:', err.message));
  }

  if (status === 'cancelled' && existing?.status !== 'cancelled') {
    sendEnrolmentCancelledEmail({
      to: data.email,
      firstName: data.first_name,
      courseName: courseNames[data.course_slug] || data.course_slug,
      reason: data.cancellation_reason,
      cancelledByAdmin: true,
    }).catch((err) => console.error('[email] enrolment cancellation (admin) failed:', err.message));
  }

  res.json(data);
});

// PATCH /api/admin/enrolments/:id/completed — body: { completed: boolean }.
// In-person courses have no lessons to track, so an admin says when a
// student has finished. That unlocks their certificate and emails them;
// completed: false takes it back. Online courses complete themselves.
adminRouter.patch('/enrolments/:id/completed', async (req, res) => {
  const { completed } = req.body;
  if (typeof completed !== 'boolean') {
    return res.status(400).json({ error: 'completed must be true or false.' });
  }

  let query = supabase
    .from('enrolments')
    .update({ completed_at: completed ? new Date().toISOString() : null })
    .eq('id', req.params.id)
    .eq('mode', 'In-Person')
    .eq('status', 'confirmed')
    .not('course_slug', 'in', `(${NON_COURSE_SLUGS.join(',')})`);
  // Skips one that's already completed, so its date never moves and the
  // student is emailed once.
  if (completed) query = query.is('completed_at', null);

  const { data, error } = await query.select('id, email, first_name, course_slug, completed_at');

  if (error) {
    return sendServerError(res, error, 'admin.enrolments.completed');
  }
  if (data.length === 0) {
    return res.status(404).json({ error: 'Only a confirmed in-person enrolment that is not already completed can be marked as completed.' });
  }

  const [enrolment] = data;
  if (completed) {
    sendCourseCompletedEmail({
      to: enrolment.email,
      firstName: enrolment.first_name,
      courseName: courseNames[enrolment.course_slug] || enrolment.course_slug,
    }).catch((err) => console.error('[email] course completed failed:', err.message));
  }

  res.json({ completedAt: enrolment.completed_at });
});

const MAX_PAYMENT_RWF = 100_000_000;

// PATCH /api/admin/enrolments/:id/paid — body: { paid: boolean,
// amountRwf }. Says the money has arrived (by MoMo or any other way) and
// how much, and emails the student a receipt; paid: false takes it back,
// without an email.
adminRouter.patch('/enrolments/:id/paid', async (req, res) => {
  const { paid, amountRwf } = req.body;
  if (typeof paid !== 'boolean') {
    return res.status(400).json({ error: 'paid must be true or false.' });
  }
  if (paid && (!Number.isInteger(amountRwf) || amountRwf < 1 || amountRwf > MAX_PAYMENT_RWF)) {
    return res.status(400).json({ error: 'Enter the amount received, as a whole number of francs.' });
  }

  let query = supabase
    .from('enrolments')
    .update({ paid_at: paid ? new Date().toISOString() : null, paid_amount_rwf: paid ? amountRwf : null })
    .eq('id', req.params.id);
  // Skips one that's already paid, so the student is emailed once.
  query = paid
    ? query.eq('status', 'confirmed').is('paid_at', null)
    : query.not('paid_at', 'is', null);

  const { data, error } = await query.select('*, workshop:workshops(*)');
  if (error) {
    return sendServerError(res, error, 'admin.enrolments.paid');
  }
  if (data.length === 0) {
    return res.status(404).json({ error: 'Only a confirmed enrolment that is not already paid can be marked as paid.' });
  }

  const [enrolment] = data;
  if (paid) {
    sendPaymentReceivedEmail({
      to: enrolment.email,
      firstName: enrolment.first_name,
      courseName: courseNames[enrolment.course_slug] || enrolment.course_slug,
      enrolmentId: enrolment.id,
      receipt: describeReceipt(enrolment),
    }).catch((err) => console.error('[email] payment received failed:', err.message));
  }
  res.json({ paidAt: enrolment.paid_at });
});

// GET /api/admin/feedback — what students said about their training.
adminRouter.get('/feedback', async (req, res) => {
  try {
    res.json(await getAllFeedback());
  } catch (err) {
    sendServerError(res, err, 'admin.feedback.list');
  }
});

// PATCH /api/admin/feedback/:id/published — body: { published: boolean }.
// Shows a comment on the homepage or takes it down.
adminRouter.patch('/feedback/:id/published', async (req, res) => {
  const { published } = req.body;
  if (typeof published !== 'boolean' || !UUID.test(req.params.id)) {
    return res.status(400).json({ error: 'Invalid request.' });
  }
  try {
    if (!(await setPublished(req.params.id, published))) {
      return res.status(409).json({ error: 'This comment can only be shown if its writer allowed it.' });
    }
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, err, 'admin.feedback.publish');
  }
});

// GET /api/admin/payment-settings — where students pay by MoMo, and the
// exchange rate, for the Course Prices tab.
adminRouter.get('/payment-settings', async (req, res) => {
  try {
    res.json(await getPaymentSettings());
  } catch (err) {
    sendServerError(res, err, 'admin.paymentSettings.get');
  }
});

// PATCH /api/admin/payment-settings — body: { momoCode, momoName,
// rwfPerUsd }, all set, or all empty to stop taking MoMo payments.
adminRouter.patch('/payment-settings', async (req, res) => {
  const row = toSettingsRow(req.body);
  if (!row) {
    return res.status(400).json({
      error: 'Fill in all three: a MoMo code or number (digits only), the account name, and a whole number of francs from 100 to 10,000.',
    });
  }
  try {
    await savePaymentSettings(row);
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, err, 'admin.paymentSettings.save');
  }
});

const MESSAGE_STATUSES = ['new', 'read', 'responded'];

// GET /api/admin/contact-messages — every message submitted via the
// site's contact form. Optional ?status= filter; unfiltered =
// everything, newest first.
adminRouter.get('/contact-messages', async (req, res) => {
  const { status } = req.query;

  let query = supabase
    .from('contact_messages')
    .select('*')
    .order('created_at', { ascending: false });

  if (status) query = query.eq('status', status);

  const { data, error } = await query;

  if (error) {
    return sendServerError(res, error, 'admin.contactMessages.list');
  }

  res.json(data);
});

// PATCH /api/admin/contact-messages/:id/status — mark a message
// new/read/responded. body: { status: 'new' | 'read' | 'responded' }
adminRouter.patch('/contact-messages/:id/status', async (req, res) => {
  const { status } = req.body;

  if (!MESSAGE_STATUSES.includes(status)) {
    return res.status(400).json({ error: `Status must be one of: ${MESSAGE_STATUSES.join(', ')}` });
  }

  const { data, error } = await supabase
    .from('contact_messages')
    .update({ status })
    .eq('id', req.params.id)
    .select()
    .single();

  if (error) {
    return res.status(404).json({ error: 'Message not found.' });
  }

  res.json(data);
});

const THESIS_STATUSES = ['new', 'in_progress', 'completed', 'cancelled'];
const THESIS_SIGNED_URL_TTL_SECONDS = 60 * 60; // 1 hour

// GET /api/admin/thesis-requests — every thesis editing/proofreading
// request, with signed download URLs for its uploaded file(s).
// Optional ?status= filter; unfiltered = everything, newest first.
adminRouter.get('/thesis-requests', async (req, res) => {
  const { status } = req.query;

  let query = supabase
    .from('thesis_requests')
    .select('*')
    .order('created_at', { ascending: false });

  if (status) query = query.eq('status', status);

  const { data, error } = await query;

  if (error) {
    return sendServerError(res, error, 'admin.thesisRequests.list');
  }

  const withFiles = await Promise.all(data.map(async (r) => {
    const files = await Promise.all((r.file_paths || []).map(async (path) => {
      const { data: signed, error: signError } = await supabase.storage
        .from('thesis-submissions')
        .createSignedUrl(path, THESIS_SIGNED_URL_TTL_SECONDS);
      return { path, name: path.split('/').pop(), url: signError ? null : signed.signedUrl };
    }));
    return { ...r, files };
  }));

  res.json(withFiles);
});

// PATCH /api/admin/thesis-requests/:id — update status and/or private
// admin notes on a request. body: { status?, adminNotes? }
adminRouter.patch('/thesis-requests/:id', async (req, res) => {
  const { status, adminNotes } = req.body;

  if (status !== undefined && !THESIS_STATUSES.includes(status)) {
    return res.status(400).json({ error: `Status must be one of: ${THESIS_STATUSES.join(', ')}` });
  }

  const update = {};
  if (status !== undefined) update.status = status;
  if (adminNotes !== undefined) update.admin_notes = adminNotes;

  if (Object.keys(update).length === 0) {
    return res.status(400).json({ error: 'Nothing to update.' });
  }

  // Needed to email the client only on a real status change, not when
  // the same status (or just a private note) is saved.
  const { data: existing } = await supabase
    .from('thesis_requests')
    .select('status')
    .eq('id', req.params.id)
    .maybeSingle();

  const { data, error } = await supabase
    .from('thesis_requests')
    .update(update)
    .eq('id', req.params.id)
    .select()
    .single();

  if (error) {
    return res.status(404).json({ error: 'Thesis request not found.' });
  }

  if (existing && existing.status !== data.status) {
    sendThesisStatusEmail({
      to: data.email,
      firstName: data.first_name,
      documentType: data.document_type,
      status: data.status,
    }).catch((err) => console.error('[email] thesis status failed:', err.message));
  }

  res.json(data);
});

const THESIS_PRICING_FIELDS = [
  'price_per_page_rwf', 'undergrad_multiplier', 'masters_multiplier', 'phd_multiplier',
  'deadline_30_multiplier', 'deadline_14_multiplier', 'deadline_7_multiplier',
  'deadline_3_multiplier', 'deadline_24h_multiplier',
];

// GET /api/admin/thesis-pricing — the current rates, for the admin
// dashboard's Pricing tab to pre-fill its form.
adminRouter.get('/thesis-pricing', async (req, res) => {
  const { data, error } = await supabase
    .from('thesis_pricing_settings')
    .select('*')
    .eq('id', 1)
    .single();

  if (error) {
    return sendServerError(res, error, 'admin.thesisPricing.get');
  }

  res.json(data);
});

// PATCH /api/admin/thesis-pricing — update any subset of the rate
// fields. All are positive numbers; price_per_page_rwf is whole
// RWF, the rest are multipliers applied on top of it.
adminRouter.patch('/thesis-pricing', async (req, res) => {
  const update = {};

  for (const field of THESIS_PRICING_FIELDS) {
    if (req.body[field] === undefined) continue;
    const value = Number(req.body[field]);
    if (!Number.isFinite(value) || value <= 0) {
      return res.status(400).json({ error: `${field} must be a positive number.` });
    }
    update[field] = value;
  }

  if (Object.keys(update).length === 0) {
    return res.status(400).json({ error: 'Nothing to update.' });
  }

  const { data, error } = await supabase
    .from('thesis_pricing_settings')
    .update(update)
    .eq('id', 1)
    .select()
    .single();

  if (error) {
    return sendServerError(res, error, 'admin.thesisPricing.update');
  }

  res.json(data);
});

// GET /api/admin/certificate-settings — the current signer/logo/
// wording, for the admin dashboard's Certificate tab to pre-fill.
adminRouter.get('/certificate-settings', async (req, res) => {
  const { data, error } = await supabase
    .from('certificate_settings')
    .select('*')
    .eq('id', 1)
    .single();

  if (error) {
    return sendServerError(res, error, 'admin.certificateSettings.get');
  }

  res.json(data);
});

const CERTIFICATE_SETTINGS_TEXT_FIELDS = [
  'signer_name', 'signer_title', 'signer_company', 'credential_wording', 'level_span',
];

// PATCH /api/admin/certificate-settings — update any subset of the
// text fields (logo_url/signature_url are set only by the upload
// endpoint below, not editable as raw text).
adminRouter.patch('/certificate-settings', async (req, res) => {
  const update = {};

  for (const field of CERTIFICATE_SETTINGS_TEXT_FIELDS) {
    if (req.body[field] === undefined) continue;
    const value = String(req.body[field]).trim();
    if (!value) {
      return res.status(400).json({ error: `${field} cannot be empty.` });
    }
    update[field] = value;
  }

  if (Object.keys(update).length === 0) {
    return res.status(400).json({ error: 'Nothing to update.' });
  }

  const { data, error } = await supabase
    .from('certificate_settings')
    .update(update)
    .eq('id', 1)
    .select()
    .single();

  if (error) {
    return sendServerError(res, error, 'admin.certificateSettings.update');
  }

  res.json(data);
});

// ── CERTIFICATE ASSET UPLOADS (logo, signature) ──
// Public bucket (unlike course-materials) since the certificate is
// drawn client-side in every visitor's browser and needs to load
// these images directly, with no per-user access control needed.

const CERT_ASSET_BUCKET = 'site-assets';
const certAssetUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB — these are small logo/signature images
  fileFilter: (req, file, cb) => {
    cb(null, ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(file.mimetype));
  },
});

// POST /api/admin/uploads/certificate-asset — multipart form:
// { file, kind } where kind is "logo" or "signature". Uploads to the
// public site-assets bucket and immediately saves the resulting
// public URL onto certificate_settings, so it takes effect right away.
adminRouter.post('/uploads/certificate-asset', (req, res, next) => {
  certAssetUpload.single('file')(req, res, (err) => {
    if (err) {
      return res.status(400).json({
        error: err.code === 'LIMIT_FILE_SIZE' ? 'File is too large (max 5MB).' : 'Could not process the upload.',
      });
    }
    next();
  });
}, async (req, res) => {
  const { kind } = req.body;
  if (!req.file) {
    return res.status(400).json({ error: 'Missing file, or its type/size is not allowed (PNG/JPEG/WebP/SVG, up to 5MB).' });
  }
  if (!['logo', 'signature'].includes(kind)) {
    return res.status(400).json({ error: 'kind must be "logo" or "signature".' });
  }

  const ext = (req.file.originalname.split('.').pop() || 'png').replace(/[^a-zA-Z0-9]/g, '') || 'png';
  const path = `certificate/${kind}-${Date.now()}.${ext}`;

  const { error: uploadError } = await supabase.storage
    .from(CERT_ASSET_BUCKET)
    .upload(path, req.file.buffer, { contentType: req.file.mimetype, upsert: true });

  if (uploadError) {
    return sendServerError(res, uploadError, 'admin.uploads.certificateAsset');
  }

  const { data: { publicUrl } } = supabase.storage.from(CERT_ASSET_BUCKET).getPublicUrl(path);
  const column = kind === 'logo' ? 'logo_url' : 'signature_url';

  const { data, error } = await supabase
    .from('certificate_settings')
    .update({ [column]: publicUrl })
    .eq('id', 1)
    .select()
    .single();

  if (error) {
    return sendServerError(res, error, 'admin.uploads.certificateAsset.save');
  }

  res.status(201).json(data);
});

// The columns an admin can set. One left out of an edit keeps its value.
function toWorkshopRow({
  course_slug, venue, start_date, trainer_name, fee, seats, status,
  end_date, start_time, end_time, address, details,
}) {
  return {
    course_slug, venue, start_date, trainer_name, fee, seats, status: status || 'upcoming',
    end_date, start_time, end_time, address, details,
  };
}

const WORKSHOP_STATUSES = ['upcoming', 'closed'];
const WORKSHOP_REQUIRED_FIELDS = ['course_slug', 'venue', 'start_date', 'trainer_name', 'fee'];

function validateTrainingDates(body) {
  const { start_date: startDate, end_date: endDate, start_time: startTime, end_time: endTime } = body;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
    return 'The start date is not valid.';
  }
  if (endDate != null && !(/^\d{4}-\d{2}-\d{2}$/.test(endDate) && endDate >= startDate)) {
    return 'The end date must not be before the start date.';
  }
  if ([startTime, endTime].some((time) => time != null && !/^\d{2}:\d{2}(:\d{2})?$/.test(time))) {
    return 'Times must look like 09:00.';
  }
  if (endTime != null && !(startTime != null && endTime > startTime)) {
    return 'The end time must be after the start time.';
  }
  return null;
}

function validateWorkshopBody(body) {
  const missing = WORKSHOP_REQUIRED_FIELDS.filter(field => !String(body[field] ?? '').trim());
  if (missing.length > 0) {
    return `Missing required field(s): ${missing.join(', ')}`;
  }
  if (body.status !== undefined && !WORKSHOP_STATUSES.includes(body.status)) {
    return `Status must be one of: ${WORKSHOP_STATUSES.join(', ')}`;
  }
  // Empty (null) = no limit.
  if (body.seats != null && !(Number.isInteger(body.seats) && body.seats > 0 && body.seats <= 10_000)) {
    return 'Seats must be a whole number above 0, or left empty.';
  }
  const datesError = validateTrainingDates(body);
  if (datesError) return datesError;
  if (String(body.address ?? '').length > 200 || String(body.details ?? '').length > 3000) {
    return 'The address can be up to 200 characters, and the details up to 3,000.';
  }
  return null;
}

// GET /api/admin/workshops — every workshop session, for the admin
// scheduling page. Optional ?course=/&status= filters; unfiltered =
// everything, soonest first.
adminRouter.get('/workshops', async (req, res) => {
  const { course, status } = req.query;

  let query = selectWithSeats()
    .order('start_date', { ascending: true });

  if (course) query = query.eq('course_slug', course);
  if (status) query = query.eq('status', status);

  const { data, error } = await query;

  if (error) {
    return sendServerError(res, error, 'admin.workshops.list');
  }

  res.json(data.map(countSeats));
});

// POST /api/admin/workshops — create a new workshop session.
// body: { course_slug, venue, start_date, trainer_name, fee, seats?,
// end_date?, start_time?, end_time?, address?, details?, status? }
adminRouter.post('/workshops', async (req, res) => {
  const validationError = validateWorkshopBody(req.body);
  if (validationError) {
    return res.status(400).json({ error: validationError });
  }

  const { data, error } = await supabase
    .from('workshops')
    .insert(toWorkshopRow(req.body))
    .select()
    .single();

  if (error) {
    return sendServerError(res, error, 'admin.workshops.create');
  }

  res.status(201).json(data);
});

// PATCH /api/admin/workshops/:id — edit an existing workshop session.
// Same body shape as POST.
adminRouter.patch('/workshops/:id', async (req, res) => {
  const validationError = validateWorkshopBody(req.body);
  if (validationError) {
    return res.status(400).json({ error: validationError });
  }

  const { data, error } = await supabase
    .from('workshops')
    .update(toWorkshopRow(req.body))
    .eq('id', req.params.id)
    .select()
    .single();

  if (error) {
    return res.status(404).json({ error: 'Workshop not found.' });
  }

  updateTrainingWaitlistLater(data.id); // the seat limit may have changed
  res.json(data);
});

// GET /api/admin/workshops/:id/waitlist — who is waiting for a seat,
// longest first.
adminRouter.get('/workshops/:id/waitlist', async (req, res) => {
  if (!UUID.test(req.params.id)) {
    return res.status(400).json({ error: 'That is not a valid workshop.' });
  }
  const { data, error } = await supabase
    .from('workshop_waitlist')
    .select('id, first_name, last_name, email, created_at, notified_at')
    .eq('workshop_id', req.params.id)
    .order('created_at');
  if (error) {
    return sendServerError(res, error, 'admin.workshops.waitlist');
  }
  res.json(data);
});

// Answers for the two routes below.
function sendTrainingChange(res, result) {
  if (result.refused) return res.status(409).json({ error: result.refused });
  if (result.unsent) {
    return res.status(502).json({ error: 'The emails could not be sent, so the dates and applications were not changed. Please try again in a minute.' });
  }
  return res.json(result);
}

// POST /api/admin/workshops/:id/move — body: { start_date, end_date,
// start_time, end_time, message, requestId }. Gives a training a new date
// and tells everyone who applied or is waiting.
adminRouter.post('/workshops/:id/move', async (req, res) => {
  const { requestId, start_date, end_date = null, start_time = null, end_time = null } = req.body;
  const message = String(req.body.message ?? '').trim();
  const dates = { start_date, end_date, start_time, end_time };
  const validationError = validateTrainingDates(dates);
  if (validationError || message.length > 2000 || ![req.params.id, requestId].every((id) => UUID.test(id))) {
    return res.status(400).json({ error: validationError || 'Keep the message under 2,000 characters.' });
  }
  try {
    sendTrainingChange(res, await moveTraining(req.params.id, { dates, message, requestId }));
  } catch (err) {
    sendServerError(res, err, 'admin.workshops.move');
  }
});

// POST /api/admin/workshops/:id/cancel — body: { reason, requestId }.
// Closes a training, tells everyone who applied or is waiting, and cancels
// their applications. Refunds are made by hand.
adminRouter.post('/workshops/:id/cancel', async (req, res) => {
  const { requestId } = req.body;
  const reason = String(req.body.reason ?? '').trim();
  if (!reason || reason.length > 2000 || ![req.params.id, requestId].every((id) => UUID.test(id))) {
    return res.status(400).json({ error: 'Write a short reason, up to 2,000 characters.' });
  }
  try {
    sendTrainingChange(res, await cancelTraining(req.params.id, { reason, requestId }));
  } catch (err) {
    sendServerError(res, err, 'admin.workshops.cancel');
  }
});

// DELETE /api/admin/workshops/:id — remove a training nobody has applied
// for. Otherwise it would take the waitlist with it, and the record of who
// was in it.
adminRouter.delete('/workshops/:id', async (req, res) => {
  const counts = await Promise.all(['enrolments', 'workshop_waitlist'].map((table) => supabase
    .from(table).select('id', { count: 'exact', head: true }).eq('workshop_id', req.params.id)));
  const countError = counts.find((result) => result.error)?.error;
  if (countError) {
    return sendServerError(res, countError, 'admin.workshops.deleteCheck');
  }
  if (counts.some(({ count }) => count > 0)) {
    return res.status(409).json({
      error: 'People have applied for this training, so it cannot be deleted. If it will not take place, use "Cancel training". Once closed, it no longer shows on the website.',
    });
  }

  const { error } = await supabase
    .from('workshops')
    .delete()
    .eq('id', req.params.id);

  if (error) {
    return sendServerError(res, error, 'admin.workshops.delete');
  }

  res.status(204).end();
});

// ── COURSE PRICES ──

// PATCH /api/admin/course-prices — sets the prices of the courses given;
// others keep theirs. Read them from the public GET /api/course-prices.
adminRouter.patch('/course-prices', async (req, res) => {
  const rows = toPriceRows(req.body.prices);
  if (!rows) {
    return res.status(400).json({ error: 'Prices must be whole US dollars from 1 to 9,999, or left empty.' });
  }
  try {
    await saveCoursePrices(rows);
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, err, 'admin.coursePrices.save');
  }
});

// ── ONLINE COURSE WAITLIST ──

adminRouter.param('waitlistCourse', (req, res, next, slug) => {
  if (!Object.hasOwn(courseNames, slug) || NON_COURSE_SLUGS.includes(slug)) {
    return res.status(404).json({ error: 'Course not found.' });
  }
  next();
});

// GET /api/admin/waitlist/:waitlistCourse — how many people are waiting,
// and whether the course is open so they can be told.
adminRouter.get('/waitlist/:waitlistCourse', async (req, res) => {
  const { waitlistCourse } = req.params;
  try {
    const [open, waiting] = await Promise.all([getOpenOnlineCourses(), countWaiting(waitlistCourse)]);
    res.json({ open: open.includes(waitlistCourse), waiting });
  } catch (err) {
    sendServerError(res, err, 'admin.waitlist.get');
  }
});

// POST /api/admin/waitlist/:waitlistCourse/email — tell them it's open.
adminRouter.post('/waitlist/:waitlistCourse/email', async (req, res) => {
  const { waitlistCourse } = req.params;
  try {
    if (!(await getOpenOnlineCourses()).includes(waitlistCourse)) {
      return res.status(409).json({ error: 'Add a lesson first — this course is not open online yet.' });
    }
    res.json(await emailWaitlist(waitlistCourse));
  } catch (err) {
    sendServerError(res, err, 'admin.waitlist.email');
  }
});

// ── COURSE CONTENT (modules + lessons) ──
// Quiz question/option authoring for exercise/exam lessons is a
// separate follow-up; these routes only manage course structure.

const LESSON_TYPES = ['document', 'video', 'exercise', 'exam'];

// GET /api/admin/course-modules?course=<slug> — every module for a
// course, each with its lessons nested, ordered for display.
adminRouter.get('/course-modules', async (req, res) => {
  const { course } = req.query;
  if (!course) {
    return res.status(400).json({ error: 'Missing course query parameter.' });
  }

  const { data, error } = await supabase
    .from('course_modules')
    .select('*, lessons(*)')
    .eq('course_slug', course)
    .order('order_index', { ascending: true })
    .order('order_index', { referencedTable: 'lessons', ascending: true });

  if (error) {
    return sendServerError(res, error, 'admin.courseModules.list');
  }

  res.json(data);
});

// POST /api/admin/course-modules — body: { course_slug, title, order_index? }
adminRouter.post('/course-modules', async (req, res) => {
  const { course_slug, title, order_index } = req.body;
  if (!String(course_slug ?? '').trim() || !String(title ?? '').trim()) {
    return res.status(400).json({ error: 'Missing required field(s): course_slug, title' });
  }

  const { data, error } = await supabase
    .from('course_modules')
    .insert({ course_slug, title: title.trim(), order_index: Number(order_index) || 0 })
    .select()
    .single();

  if (error) {
    return sendServerError(res, error, 'admin.courseModules.create');
  }

  res.status(201).json(data);
});

// PATCH /api/admin/course-modules/:id — body: { title, order_index? }
adminRouter.patch('/course-modules/:id', async (req, res) => {
  const { title, order_index } = req.body;
  if (!String(title ?? '').trim()) {
    return res.status(400).json({ error: 'Missing required field(s): title' });
  }

  const { data, error } = await supabase
    .from('course_modules')
    .update({ title: title.trim(), order_index: Number(order_index) || 0 })
    .eq('id', req.params.id)
    .select()
    .single();

  if (error) {
    return res.status(404).json({ error: 'Module not found.' });
  }

  res.json(data);
});

// DELETE /api/admin/course-modules/:id — cascades to its lessons
// (and their quiz questions/options) via ON DELETE CASCADE.
adminRouter.delete('/course-modules/:id', async (req, res) => {
  const { error } = await supabase
    .from('course_modules')
    .delete()
    .eq('id', req.params.id);

  if (error) {
    return sendServerError(res, error, 'admin.courseModules.delete');
  }

  res.status(204).end();
});

// POST /api/admin/lessons — body: { module_id, title, type, order_index?, pass_threshold? }
// A lesson's content lives in lesson_materials (see below), not here.
adminRouter.post('/lessons', async (req, res) => {
  const { module_id, title, type, order_index, pass_threshold } = req.body;

  if (!String(module_id ?? '').trim() || !String(title ?? '').trim()) {
    return res.status(400).json({ error: 'Missing required field(s): module_id, title' });
  }
  if (!LESSON_TYPES.includes(type)) {
    return res.status(400).json({ error: `type must be one of: ${LESSON_TYPES.join(', ')}` });
  }

  const { data, error } = await supabase
    .from('lessons')
    .insert({
      module_id,
      title: title.trim(),
      type,
      order_index: Number(order_index) || 0,
      pass_threshold: Number(pass_threshold) || 70,
    })
    .select()
    .single();

  if (error) {
    return sendServerError(res, error, 'admin.lessons.create');
  }

  res.status(201).json(data);
});

// PATCH /api/admin/lessons/:id — same body shape as POST (minus module_id, which doesn't move).
adminRouter.patch('/lessons/:id', async (req, res) => {
  const { title, type, order_index, pass_threshold } = req.body;

  if (!String(title ?? '').trim()) {
    return res.status(400).json({ error: 'Missing required field(s): title' });
  }
  if (!LESSON_TYPES.includes(type)) {
    return res.status(400).json({ error: `type must be one of: ${LESSON_TYPES.join(', ')}` });
  }

  const { data, error } = await supabase
    .from('lessons')
    .update({
      title: title.trim(),
      type,
      order_index: Number(order_index) || 0,
      pass_threshold: Number(pass_threshold) || 70,
    })
    .eq('id', req.params.id)
    .select()
    .single();

  if (error) {
    return res.status(404).json({ error: 'Lesson not found.' });
  }

  res.json(data);
});

// DELETE /api/admin/lessons/:id — cascades to its materials and quiz questions/options.
adminRouter.delete('/lessons/:id', async (req, res) => {
  const { error } = await supabase
    .from('lessons')
    .delete()
    .eq('id', req.params.id);

  if (error) {
    return sendServerError(res, error, 'admin.lessons.delete');
  }

  res.status(204).end();
});

// ── LESSON MATERIALS ──
// A lesson's content: an ordered list of document/video/image/text
// items, rather than a single content_url/content_body on the lesson
// itself — one lesson can hold a video, a PDF, an image, and a text
// note together.

const MATERIAL_TYPES = ['document', 'video', 'image', 'text'];

// GET /api/admin/lessons/:id/materials
adminRouter.get('/lessons/:id/materials', async (req, res) => {
  const { data, error } = await supabase
    .from('lesson_materials')
    .select('*')
    .eq('lesson_id', req.params.id)
    .order('order_index', { ascending: true });

  if (error) {
    return sendServerError(res, error, 'admin.materials.list');
  }

  res.json(data);
});

function validateMaterialBody(body) {
  if (!MATERIAL_TYPES.includes(body.type)) {
    return `type must be one of: ${MATERIAL_TYPES.join(', ')}`;
  }
  if (body.type === 'text' && !String(body.content_body ?? '').trim()) {
    return 'A text material needs content_body.';
  }
  if (body.type !== 'text' && !String(body.content_url ?? '').trim()) {
    return `A ${body.type} material needs content_url.`;
  }
  return null;
}

// POST /api/admin/lessons/:id/materials
// body: { title?, type, content_url?, content_body?, order_index? }
adminRouter.post('/lessons/:id/materials', async (req, res) => {
  const validationError = validateMaterialBody(req.body);
  if (validationError) {
    return res.status(400).json({ error: validationError });
  }

  const { title, type, content_url, content_body, order_index } = req.body;

  const { count } = await supabase
    .from('lesson_materials')
    .select('id', { count: 'exact', head: true })
    .eq('lesson_id', req.params.id);

  const { data, error } = await supabase
    .from('lesson_materials')
    .insert({
      lesson_id: req.params.id,
      title: title || null,
      type,
      content_url: content_url || null,
      content_body: content_body || null,
      order_index: order_index !== undefined ? Number(order_index) || 0 : (count ?? 0),
    })
    .select()
    .single();

  if (error) {
    return sendServerError(res, error, 'admin.materials.create');
  }

  res.status(201).json(data);
});

// PATCH /api/admin/materials/:id — same body shape as POST.
adminRouter.patch('/materials/:id', async (req, res) => {
  const validationError = validateMaterialBody(req.body);
  if (validationError) {
    return res.status(400).json({ error: validationError });
  }

  const { title, type, content_url, content_body, order_index } = req.body;

  const { data, error } = await supabase
    .from('lesson_materials')
    .update({
      title: title || null,
      type,
      content_url: content_url || null,
      content_body: content_body || null,
      order_index: Number(order_index) || 0,
    })
    .eq('id', req.params.id)
    .select()
    .single();

  if (error) {
    return res.status(404).json({ error: 'Material not found.' });
  }

  res.json(data);
});

// DELETE /api/admin/materials/:id
adminRouter.delete('/materials/:id', async (req, res) => {
  const { error } = await supabase
    .from('lesson_materials')
    .delete()
    .eq('id', req.params.id);

  if (error) {
    return sendServerError(res, error, 'admin.materials.delete');
  }

  res.status(204).end();
});

// ── COURSE MATERIAL UPLOADS ──
// Feeds a material's content_url (document/image types): learning.js's
// resolveMaterialUrl treats a non-"http" content_url as a path inside
// this private bucket and signs a short-lived URL to it on each request.

const UPLOAD_BUCKET = 'course-materials';
const ALLOWED_UPLOAD_TYPES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/svg+xml',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 }, // 20MB
  fileFilter: (req, file, cb) => {
    cb(null, ALLOWED_UPLOAD_TYPES.has(file.mimetype));
  },
});

// POST /api/admin/uploads/course-material — multipart form: { file, course_slug }
// Returns { path } to paste into a lesson material's Content URL field
// (document/image type materials — see lesson_materials below).
adminRouter.post('/uploads/course-material', (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      return res.status(400).json({
        error: err.code === 'LIMIT_FILE_SIZE' ? 'File is too large (max 20MB).' : 'Could not process the upload.',
      });
    }
    next();
  });
}, async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'Missing file, or its type/size is not allowed (PDF/Word/PowerPoint/Excel/image, up to 20MB).' });
  }
  if (!String(req.body.course_slug ?? '').trim()) {
    return res.status(400).json({ error: 'Missing required field: course_slug' });
  }

  const safeName = req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
  const path = `${req.body.course_slug}/${Date.now()}-${safeName}`;

  const { error } = await supabase.storage
    .from(UPLOAD_BUCKET)
    .upload(path, req.file.buffer, { contentType: req.file.mimetype });

  if (error) {
    return sendServerError(res, error, 'admin.uploads.courseMaterial');
  }

  res.status(201).json({ path });
});

// ── QUIZ QUESTIONS & OPTIONS (exercise/exam lessons) ──
// Options are fully replaced on every question save (delete existing,
// insert submitted) rather than diffed by id — this is a low-volume
// admin action and it keeps the frontend's "one form, N option rows"
// UX simple.

// GET /api/admin/lessons/:id/questions — questions with their options,
// including is_correct (unlike the learner-facing route — this IS
// the answer key, for the admin authoring panel).
adminRouter.get('/lessons/:id/questions', async (req, res) => {
  const { data, error } = await supabase
    .from('quiz_questions')
    .select('*, quiz_options(*)')
    .eq('lesson_id', req.params.id)
    .order('order_index', { ascending: true })
    .order('order_index', { referencedTable: 'quiz_options', ascending: true });

  if (error) {
    return sendServerError(res, error, 'admin.questions.list');
  }

  res.json(data);
});

function parseQuestionBody(body) {
  const questionText = String(body.questionText ?? '').trim();
  if (!questionText) {
    return { error: 'Missing required field: questionText' };
  }

  const rawOptions = Array.isArray(body.options) ? body.options : [];
  if (rawOptions.length < 2) {
    return { error: 'A question needs at least 2 options.' };
  }

  const options = rawOptions.map((o, i) => ({
    option_text: String(o.optionText ?? '').trim(),
    is_correct: !!o.isCorrect,
    order_index: i,
  }));

  if (options.some(o => !o.option_text)) {
    return { error: 'Every option needs text.' };
  }
  if (options.filter(o => o.is_correct).length < 1) {
    return { error: 'At least one option must be marked correct.' };
  }

  return { questionText, options };
}

// POST /api/admin/lessons/:id/questions
// body: { questionText, options: [{ optionText, isCorrect }, ...] }
adminRouter.post('/lessons/:id/questions', async (req, res) => {
  const parsed = parseQuestionBody(req.body);
  if (parsed.error) {
    return res.status(400).json({ error: parsed.error });
  }

  const { count } = await supabase
    .from('quiz_questions')
    .select('id', { count: 'exact', head: true })
    .eq('lesson_id', req.params.id);

  const { data: question, error: qError } = await supabase
    .from('quiz_questions')
    .insert({
      lesson_id: req.params.id,
      question_text: parsed.questionText,
      order_index: count ?? 0,
    })
    .select()
    .single();

  if (qError) {
    return sendServerError(res, qError, 'admin.questions.create');
  }

  const { error: oError } = await supabase
    .from('quiz_options')
    .insert(parsed.options.map(o => ({ ...o, question_id: question.id })));

  if (oError) {
    return sendServerError(res, oError, 'admin.questions.create.options');
  }

  const { data: full } = await supabase
    .from('quiz_questions')
    .select('*, quiz_options(*)')
    .eq('id', question.id)
    .single();

  res.status(201).json(full);
});

// PATCH /api/admin/questions/:id — same body shape as POST.
adminRouter.patch('/questions/:id', async (req, res) => {
  const parsed = parseQuestionBody(req.body);
  if (parsed.error) {
    return res.status(400).json({ error: parsed.error });
  }

  const { data: question, error: qError } = await supabase
    .from('quiz_questions')
    .update({ question_text: parsed.questionText })
    .eq('id', req.params.id)
    .select()
    .single();

  if (qError) {
    return res.status(404).json({ error: 'Question not found.' });
  }

  const { error: deleteError } = await supabase
    .from('quiz_options')
    .delete()
    .eq('question_id', question.id);

  if (deleteError) {
    return sendServerError(res, deleteError, 'admin.questions.update.clearOptions');
  }

  const { error: oError } = await supabase
    .from('quiz_options')
    .insert(parsed.options.map(o => ({ ...o, question_id: question.id })));

  if (oError) {
    return sendServerError(res, oError, 'admin.questions.update.options');
  }

  const { data: full } = await supabase
    .from('quiz_questions')
    .select('*, quiz_options(*)')
    .eq('id', question.id)
    .single();

  res.json(full);
});

// DELETE /api/admin/questions/:id — cascades its options.
adminRouter.delete('/questions/:id', async (req, res) => {
  const { error } = await supabase
    .from('quiz_questions')
    .delete()
    .eq('id', req.params.id);

  if (error) {
    return sendServerError(res, error, 'admin.questions.delete');
  }

  res.status(204).end();
});
