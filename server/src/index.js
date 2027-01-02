import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { healthRouter } from './routes/health.js';
import { enrolmentsRouter } from './routes/enrolments.js';
import { contactRouter } from './routes/contact.js';
import { onlineCoursesRouter } from './routes/onlineCourses.js';
import { thesisRequestsRouter } from './routes/thesisRequests.js';
import { thesisPricingRouter } from './routes/thesisPricing.js';
import { coursePricesRouter } from './routes/coursePrices.js';
import { workshopsRouter } from './routes/workshops.js';
import { learningRouter } from './routes/learning.js';
import { notificationsRouter } from './routes/notifications.js';
import { remindersRouter } from './routes/reminders.js';
import { authRouter } from './routes/auth.js';
import { feedbackRouter } from './routes/feedback.js';
import { adminRouter } from './routes/admin.js';
import { certificatesRouter } from './routes/certificates.js';
import { reportError } from './lib/errorAlerts.js';
import { sendServerError } from './lib/errors.js';
import { generalLimiter } from './middleware/rateLimiters.js';

// Fail loudly rather than silently falling back to a wildcard ('*')
// CORS policy if this gets forgotten during deployment — an open
// CORS policy on an API that reads/writes user data is a real risk,
// not something that should happen by accident.
if (!process.env.CORS_ORIGIN) {
  console.error(
    'FATAL: CORS_ORIGIN is not set in server/.env. Set it to the exact ' +
    'origin(s) allowed to call this API (comma-separated) — refusing to ' +
    'start with an open CORS policy.'
  );
  process.exit(1);
}

const app = express();

// Behind a hosting proxy (Render, etc.) every request arrives from the
// proxy's IP, so without this the rate limiters would lump all
// visitors into one shared bucket. TRUST_PROXY is the number of proxy
// hops in front of the app (1 on Render); set it to 0 if the server
// is ever exposed directly, or clients could spoof X-Forwarded-For.
app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 1));

app.use(cors({ origin: process.env.CORS_ORIGIN.split(',') }));
app.use(express.json());
app.use('/api', generalLimiter);

app.use('/api/health', healthRouter);
app.use('/api/enrolments', enrolmentsRouter);
app.use('/api/enrolments', learningRouter);
app.use('/api/contact', contactRouter);
app.use('/api/online-courses', onlineCoursesRouter);
app.use('/api/thesis-requests', thesisRequestsRouter);
app.use('/api/thesis-pricing', thesisPricingRouter);
app.use('/api/course-prices', coursePricesRouter);
app.use('/api/workshops', workshopsRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/reminders', remindersRouter);
app.use('/api/feedback', feedbackRouter);
app.use('/api/auth', authRouter);
app.use('/api/admin', adminRouter);
app.use('/api/certificates', certificatesRouter);

// Anything a route didn't handle itself. Bad requests (e.g. broken JSON)
// are the caller's mistake; the rest is ours, so the team hears about it.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode;
  if (status >= 400 && status < 500) {
    return res.status(status).json({ error: 'Invalid request.' });
  }
  const path = req.path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, ':id');
  sendServerError(res, err, `${req.method} ${path}`);
});

const port = process.env.PORT || 4000;
app.listen(port, () => {
  console.log(`ResearchBridge API listening on http://localhost:${port}`);

  // Still stops the server, as Node does by default (the host restarts
  // it), but tells the team first. Also covers unhandled rejections.
  process.once('uncaughtException', async (err) => {
    console.error('FATAL:', err);
    await Promise.race([
      reportError('server crashed and restarted', err),
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);
    process.exit(1);
  });
});