import { Resend } from 'resend';
import { mapUrl, trainingDates, trainingTime } from './trainingInfo.js';

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;
const FROM = process.env.EMAIL_FROM || 'ResearchBridge Consulting <onboarding@resend.dev>';

// Base URL for links inside emails (dashboard, course pages, etc.).
// Emails have no notion of "current origin" the way a browser page
// does, so this has to be an absolute, configured URL rather than
// the relative paths used elsewhere on the site.
const SITE_URL = (process.env.SITE_URL || 'https://researchbridgeconsulting.com').replace(/\/$/, '');

// Only for links a student opens, such as calendar files.
const API_URL = (process.env.API_URL || 'https://api.researchbridgeconsulting.com').replace(/\/$/, '');

// Where new-enrolment alerts go — separate from RESEND_API_KEY so a
// site that sends student-facing email just fine can still choose not
// to wire up team alerts.
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || null;

// Every value that came from a form (names, comments, organisation,
// etc.) must go through this before landing in an email's HTML —
// otherwise anyone submitting a public form could inject links or
// markup into an email sent from our own address. Subjects are plain
// text, not HTML, so they're left unescaped.
function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Shared wrapper so every call site handles a missing/misconfigured
// API key or a delivery failure the same way: log it, never throw.
// Email is a nice-to-have on top of an already-successful action
// (signup, enrolment) — it should never be the reason that action
// fails for the user. Returns whether the email was accepted, for the
// few callers whose whole job is the email.
async function sendEmail({ to, subject, html, idempotencyKey }) {
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipped "${subject}" to ${to}`);
    return false;
  }
  try {
    const { error } = await resend.emails.send({ from: FROM, to, subject, html }, { idempotencyKey });
    if (error) console.error(`[email] Failed to send "${subject}" to ${to}:`, error);
    return !error;
  } catch (err) {
    console.error(`[email] Failed to send "${subject}" to ${to}:`, err.message);
    return false;
  }
}

const brandHeader = `
  <div style="background:#0A1F44; padding:24px 32px;">
    <span style="font-family:Georgia,serif; font-size:20px; font-weight:700; color:#ffffff;">
      Research<span style="color:#3B9EE8;">Bridge</span> Consulting
    </span>
  </div>
`;

const brandFooter = `
  <div style="padding:24px 32px; color:#5A6A85; font-size:12px; border-top:1px solid #C8D9EF;">
    ResearchBridge Consulting · Kigali, Rwanda<br/>
    <a href="mailto:info@researchbridgeconsulting.com" style="color:#1E5EBC;">info@researchbridgeconsulting.com</a>
  </div>
`;

function wrap(bodyHtml) {
  return `
    <div style="font-family:Arial,sans-serif; max-width:560px; margin:0 auto; border:1px solid #C8D9EF; border-radius:12px; overflow:hidden;">
      ${brandHeader}
      <div style="padding:32px; color:#1A1A2E; line-height:1.6;">
        ${bodyHtml}
      </div>
      ${brandFooter}
    </div>
  `;
}

export async function sendWelcomeEmail({ to, fullName }) {
  const firstName = fullName?.split(' ')[0] || 'there';
  await sendEmail({
    to,
    subject: 'Welcome to ResearchBridge Consulting!',
    html: wrap(`
      <h2 style="color:#0A1F44;">Welcome, ${esc(firstName)}! 🎉</h2>
      <p>You've successfully logged in to your ResearchBridge account. We're glad to have you here.</p>
      <p>From your dashboard you can enrol in courses, track your learning progress, and manage your training applications — all in one place.</p>
      <p style="margin-top:24px;">
        <a href="${SITE_URL}/pages/dashboard" style="background:#3B9EE8; color:#ffffff; padding:12px 24px; border-radius:8px; text-decoration:none; font-weight:600;">
          Go to My Dashboard
        </a>
      </p>
      <p style="margin-top:24px; color:#5A6A85; font-size:14px;">If you have any questions, just reply to this email — we're happy to help.</p>
    `),
  });
}

export async function sendEnrolmentConfirmationEmail({ to, firstName, courseSlug, courseName, mode, category, level, workshop, nextWorkshop }) {
  // These two aren't real courses — no curriculum/mode/level summary
  // makes sense for them, so they get their own short, honest
  // messaging instead of the usual "here's what you enrolled in" receipt.
  if (courseSlug === 'data-analysis-general') {
    await sendEmail({
      to,
      subject: 'Thanks for Your Interest in Data Analysis Training',
      html: wrap(`
        <h2 style="color:#0A1F44;">Thanks for your interest, ${esc(firstName)}! 🙌</h2>
        <p>We've received your interest in data analysis training. You don't need to know exactly which tool you want yet — we'll notify you as soon as a course related to data analysis opens for enrolment.</p>
        <p style="margin-top:24px;">
          <a href="${SITE_URL}/#courses" style="background:#3B9EE8; color:#ffffff; padding:12px 24px; border-radius:8px; text-decoration:none; font-weight:600; display:inline-block;">
            Browse Our Courses
          </a>
        </p>
      `),
    });
    return;
  }

  if (courseSlug === 'other') {
    await sendEmail({
      to,
      subject: "We've Received Your Request",
      html: wrap(`
        <h2 style="color:#0A1F44;">Thanks, ${esc(firstName)}! We've got your request. 📨</h2>
        <p>Our team will carefully assess what you're looking for and come back to you as soon as possible.</p>
        <p style="margin-top:24px;">
          <a href="${SITE_URL}/#courses" style="background:#3B9EE8; color:#ffffff; padding:12px 24px; border-radius:8px; text-decoration:none; font-weight:600; display:inline-block;">
            Browse Our Courses
          </a>
        </p>
      `),
    });
    return;
  }

  const workshopBlock = workshop ? detailRows([...trainingRows(workshop), ['Fee', workshop.fee]]) : '';

  const nextWorkshopBlock = nextWorkshop ? `
    <div style="margin-top:28px; padding:20px; background:#F0F6FF; border-radius:10px; border:1px solid #C8D9EF;">
      <p style="margin:0 0 10px; font-weight:700; color:#0A1F44;">📅 Next In-Person Training</p>
      <p style="margin:0 0 4px; font-weight:600;">${esc(nextWorkshop.courseName)}</p>
      <p style="margin:0 0 16px; color:#5A6A85; font-size:14px;">
        ${trainingDates(nextWorkshop)} · ${esc(nextWorkshop.venue)}
      </p>
      <a href="${SITE_URL}/pages/enrol?course=${nextWorkshop.courseSlug}&mode=In-Person&workshop=${nextWorkshop.id}" style="background:#3B9EE8; color:#ffffff; padding:10px 20px; border-radius:8px; text-decoration:none; font-weight:600; display:inline-block;">
        Reserve Your Seat →
      </a>
    </div>
  ` : '';

  await sendEmail({
    to,
    subject: `Enrolment Received — ${courseName}`,
    html: wrap(`
      <h2 style="color:#0A1F44;">Thanks, ${esc(firstName)}! Your enrolment is in. ✅</h2>
      <p>We've received your enrolment for <strong>${esc(courseName)}</strong>. Here's a summary:</p>
      <table style="width:100%; border-collapse:collapse; margin:16px 0;">
        <tr><td style="padding:6px 0; color:#5A6A85;">Course</td><td style="padding:6px 0; font-weight:600;">${esc(courseName)}</td></tr>
        <tr><td style="padding:6px 0; color:#5A6A85;">Mode</td><td style="padding:6px 0; font-weight:600;">${esc(mode)}</td></tr>
        <tr><td style="padding:6px 0; color:#5A6A85;">Category</td><td style="padding:6px 0; font-weight:600;">${esc(category)}</td></tr>
        <tr><td style="padding:6px 0; color:#5A6A85;">Level</td><td style="padding:6px 0; font-weight:600;">${esc(level)}</td></tr>
        ${workshopBlock}
      </table>
      <p>Our team will review your enrolment and confirm it shortly. You'll be able to see its status any time from your dashboard.</p>
      <p style="margin-top:24px;">
        <a href="${SITE_URL}/#courses" style="background:#ffffff; color:#1E5EBC; padding:12px 24px; border-radius:8px; text-decoration:none; font-weight:600; border:1.5px solid #3B9EE8; display:inline-block;">
          Explore Other Courses
        </a>
      </p>
      ${nextWorkshopBlock}
    `),
  });
}

// Internal alert to the team, fired alongside the student-facing
// receipt above — so a new request doesn't just sit unnoticed in the
// admin panel until someone happens to check it.
export async function sendNewEnrolmentAdminNotification({
  firstName, lastName, email, phone, courseName, mode, category, level, organisation, workshop, comments,
}) {
  if (!ADMIN_EMAIL) {
    console.warn('[email] ADMIN_EMAIL not set — skipped new-enrolment admin notification.');
    return;
  }

  const workshopBlock = workshop ? detailRows([['Venue', workshop.venue], ['Date', trainingDates(workshop)]]) : '';

  // Surfaced separately (not just in the table) since this is where a
  // "Course of Interest: Other" submission's actual free-text
  // description lives — the one case where this field isn't just a
  // nice-to-have extra note but the whole reason the request needs a
  // human to look at it.
  const commentsBlock = comments ? `
    <div style="margin-top:16px; padding:16px; background:#F0F6FF; border-radius:10px; border:1px solid #C8D9EF;">
      <p style="margin:0; color:#5A6A85; font-size:14px;"><strong style="color:#0A1F44;">Comments:</strong> ${esc(comments)}</p>
    </div>
  ` : '';

  await sendEmail({
    to: ADMIN_EMAIL,
    subject: `New enrolment request — ${courseName} (${mode})`,
    html: wrap(`
      <h2 style="color:#0A1F44;">📥 New Enrolment Request</h2>
      <p><strong>${esc(firstName)} ${esc(lastName)}</strong> just applied for <strong>${esc(courseName)}</strong>.</p>
      <table style="width:100%; border-collapse:collapse; margin:16px 0;">
        <tr><td style="padding:6px 0; color:#5A6A85;">Course</td><td style="padding:6px 0; font-weight:600;">${esc(courseName)}</td></tr>
        <tr><td style="padding:6px 0; color:#5A6A85;">Mode</td><td style="padding:6px 0; font-weight:600;">${esc(mode)}</td></tr>
        <tr><td style="padding:6px 0; color:#5A6A85;">Category</td><td style="padding:6px 0; font-weight:600;">${esc(category)}</td></tr>
        <tr><td style="padding:6px 0; color:#5A6A85;">Level</td><td style="padding:6px 0; font-weight:600;">${esc(level)}</td></tr>
        ${workshopBlock}
        <tr><td style="padding:6px 0; color:#5A6A85;">Email</td><td style="padding:6px 0; font-weight:600;">${esc(email)}</td></tr>
        <tr><td style="padding:6px 0; color:#5A6A85;">Phone</td><td style="padding:6px 0; font-weight:600;">${esc(phone)}</td></tr>
        ${organisation ? `<tr><td style="padding:6px 0; color:#5A6A85;">Organisation</td><td style="padding:6px 0; font-weight:600;">${esc(organisation)}</td></tr>` : ''}
      </table>
      ${commentsBlock}
      <p style="margin-top:24px;">
        <a href="${SITE_URL}/pages/admin" style="background:#3B9EE8; color:#ffffff; padding:12px 24px; border-radius:8px; text-decoration:none; font-weight:600; display:inline-block;">
          Review in Admin Panel →
        </a>
      </p>
    `),
  });
}

// Tidies a form value for a subject line: one line, sensible length.
function subjectText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
}

// Rows with an empty value are left out.
function detailRows(rows) {
  return rows.filter(([, value]) => value).map(([label, value]) => `
        <tr><td style="padding:6px 0; color:#5A6A85;">${label}</td><td style="padding:6px 0; font-weight:600;">${esc(value)}</td></tr>`).join('');
}

// When and where a training is, for detailRows.
const trainingRows = (workshop) => [
  ['Date', trainingDates(workshop)],
  ['Time', trainingTime(workshop)],
  ['Venue', workshop.venue],
  ['Address', workshop.address],
  ['Trainer', workshop.trainer_name],
];

// For people who have a seat.
function trainingLinks(workshop) {
  const calendar = `${API_URL}/api/workshops/${workshop.id}/calendar`;
  return [
    [mapUrl(workshop), 'Open the map'],
    [`${calendar}?to=google`, 'Add to Google Calendar'],
    [calendar, 'Add to iPhone or Outlook calendar'],
  ].filter(([url]) => url)
    .map(([url, label]) => `<p style="margin:0 0 8px;"><a href="${esc(url)}" style="color:#1E5EBC; font-weight:600;">${label}</a></p>`)
    .join('');
}

// A longer free-text answer, keeping the sender's own line breaks.
function textBlock(label, text) {
  return text ? `
    <div style="margin-top:16px; padding:16px; background:#F0F6FF; border-radius:10px; border:1px solid #C8D9EF;">
      <p style="margin:0 0 6px; color:#0A1F44; font-size:14px; font-weight:700;">${label}</p>
      <p style="margin:0; color:#5A6A85; font-size:14px; white-space:pre-wrap;">${esc(text)}</p>
    </div>
  ` : '';
}

const adminPanelButton = `
  <p style="margin-top:24px;">
    <a href="${SITE_URL}/pages/admin" style="background:#3B9EE8; color:#ffffff; padding:12px 24px; border-radius:8px; text-decoration:none; font-weight:600; display:inline-block;">
      Review in Admin Panel →
    </a>
  </p>
`;

// Team alert for the contact form — the site promises a reply within
// 24 hours, so a message can't wait for someone to open the panel.
export async function sendNewContactAdminNotification({ firstName, lastName, email, category, serviceInterest, message }) {
  if (!ADMIN_EMAIL) {
    console.warn('[email] ADMIN_EMAIL not set — skipped new-contact admin notification.');
    return;
  }

  await sendEmail({
    to: ADMIN_EMAIL,
    subject: `New contact message — ${subjectText(`${firstName} ${lastName}`)}`,
    html: wrap(`
      <h2 style="color:#0A1F44;">✉️ New Contact Message</h2>
      <p><strong>${esc(firstName)} ${esc(lastName)}</strong> sent a message through the website.</p>
      <table style="width:100%; border-collapse:collapse; margin:16px 0;">${detailRows([
        ['Email', email],
        ['Category', category],
        ['Service', serviceInterest],
      ])}
      </table>
      ${textBlock('Message', message)}
      ${adminPanelButton}
    `),
  });
}

// Team alert for a thesis editing request. The documents themselves are
// never attached or linked — they stay in private storage, reachable
// only through the admin panel.
export async function sendNewThesisRequestAdminNotification({
  firstName, lastName, email, phone, documentType, serviceType, wordCount, pageCount,
  citationStyle, deadline, paymentMethod, instructions, fileCount,
}) {
  if (!ADMIN_EMAIL) {
    console.warn('[email] ADMIN_EMAIL not set — skipped new-thesis-request admin notification.');
    return;
  }

  await sendEmail({
    to: ADMIN_EMAIL,
    subject: `New thesis request — ${subjectText(documentType)} (${subjectText(serviceType)})`,
    html: wrap(`
      <h2 style="color:#0A1F44;">📄 New Thesis Request</h2>
      <p><strong>${esc(firstName)} ${esc(lastName)}</strong> asked for a quote.</p>
      <table style="width:100%; border-collapse:collapse; margin:16px 0;">${detailRows([
        ['Document Type', documentType],
        ['Service', serviceType],
        ['Deadline', deadline],
        ['Word Count', wordCount],
        ['Page Count', pageCount],
        ['Citation Style', citationStyle],
        ['Payment Method', paymentMethod],
        ['Files', fileCount],
        ['Email', email],
        ['Phone', phone],
      ])}
      </table>
      ${textBlock('Instructions', instructions)}
      ${adminPanelButton}
    `),
  });
}

// Sent when an admin flips an enrolment's status to "confirmed" —
// distinct from sendEnrolmentConfirmationEmail above, which fires
// immediately on submission and just acknowledges receipt. This is
// the "you're actually in" moment, so it's the one that should
// congratulate and drive the learner into the course itself. Online
// enrolments unlock the e-learning platform at this exact point (see
// verifyOnlineEnrolment.js), so the CTA sends them straight there;
// in-person enrolments have no e-learning content to open, so it
// points at their enrolment details (venue/date/trainer) instead.
export async function sendEnrolmentApprovedEmail({ to, firstName, courseName, mode, enrolmentId, workshop }) {
  const isOnline = mode === 'Online';

  const cta = isOnline ? `
    <p style="margin-top:28px;">
      <a href="${SITE_URL}/pages/learn?enrolment=${enrolmentId}" style="background:#3B9EE8; color:#ffffff; padding:14px 28px; border-radius:8px; text-decoration:none; font-weight:700; font-size:16px; display:inline-block;">
        Start Learning →
      </a>
    </p>
    <p style="margin-top:20px; color:#5A6A85; font-size:14px;">You can pick up right where you left off any time from your dashboard.</p>
  ` : `
    <table style="width:100%; border-collapse:collapse; margin:16px 0;">${detailRows(workshop
        ? trainingRows(workshop)
        : ['Venue', 'Date', 'Trainer'].map((label) => [label, 'To be confirmed']))}
    </table>
    ${workshop ? trainingLinks(workshop) : ''}
    <p style="margin-top:24px;">
      <a href="${SITE_URL}/pages/enrolment-detail?id=${enrolmentId}" style="background:#3B9EE8; color:#ffffff; padding:14px 28px; border-radius:8px; text-decoration:none; font-weight:700; font-size:16px; display:inline-block;">
        View Enrolment Details →
      </a>
    </p>
    <p style="margin-top:20px; color:#5A6A85; font-size:14px;">Open the <strong>Payment Details</strong> tab there for how to pay. You'll need to be logged in as <strong>${esc(to)}</strong>; if you don't have an account yet, sign up with this email address and your enrolment will be there.</p>
  `;

  await sendEmail({
    to,
    subject: isOnline
      ? `🎉 You're confirmed — start learning ${courseName} now!`
      : `🎉 You're confirmed for ${courseName}!`,
    html: wrap(`
      <h2 style="color:#0A1F44;">Congratulations, ${esc(firstName)}! 🎉</h2>
      <p>Your enrolment for <strong>${esc(courseName)}</strong> has been confirmed${isOnline ? " — you're all set to start learning right now." : ', and we\'re looking forward to having you.'}</p>
      ${cta}
    `),
  });
}

// Covers both cancellation paths — a user stopping their own
// enrolment from the dashboard, and an admin cancelling one from the
// admin panel — since the only real difference is who did it and
// (for the admin path) an optional reason. cancelledByAdmin controls
// the wording; both still land the same "come back any time" CTA.
// The team checks the ID against the MoMo account, then marks the
// enrolment as paid in the admin panel.
export async function sendPaymentToCheckAdminNotification({
  firstName, lastName, email, phone, courseName, category, amountRwf, reference,
}) {
  if (!ADMIN_EMAIL) {
    console.warn('[email] ADMIN_EMAIL not set — skipped payment admin notification.');
    return;
  }
  await sendEmail({
    to: ADMIN_EMAIL,
    subject: `Payment to check — ${subjectText(`${firstName} ${lastName}`)} (${courseName})`,
    html: wrap(`
      <h2 style="color:#0A1F44;">Payment to check</h2>
      <p>A student says they have paid by MTN MoMo. Find this transaction in the MoMo account before marking them as paid.</p>
      <table style="width:100%; border-collapse:collapse; margin:16px 0;">${detailRows([
        ['Transaction ID', reference],
        ['Fee per person', `RWF ${amountRwf.toLocaleString('en-US')}`],
        ['Category', category],
        ['Name', `${firstName} ${lastName}`],
        ['Course', courseName],
        ['Email', email],
        ['Phone', phone],
      ])}
      </table>
      ${adminPanelButton}
    `),
  });
}

// `receipt` comes from describeReceipt (see payments.js).
export async function sendPaymentReceivedEmail({ to, firstName, courseName, receipt, enrolmentId }) {
  await sendEmail({
    to,
    subject: `Your receipt ${receipt.number} — ${courseName}`,
    html: wrap(`
      <h2 style="color:#0A1F44;">Thank you, ${esc(firstName)}!</h2>
      <p>We have received your payment for <strong>${esc(courseName)}</strong>, and your place is secured.</p>
      <table style="width:100%; border-collapse:collapse; margin:16px 0;">${detailRows(receipt.lines)}
      </table>
      <p style="margin-top:24px;">
        <a href="${SITE_URL}/pages/enrolment-detail?id=${enrolmentId}#payment" style="background:#3B9EE8; color:#ffffff; padding:12px 24px; border-radius:8px; text-decoration:none; font-weight:600; display:inline-block;">
          Download as PDF
        </a>
      </p>
      <p style="color:#5A6A85; font-size:14px;">Log in as <strong>${esc(to)}</strong> to download it.</p>
      <p>Any questions? Just email
      <a href="mailto:info@researchbridgeconsulting.com" style="color:#1E5EBC;">info@researchbridgeconsulting.com</a>.</p>
    `),
  });
}

export async function sendEnrolmentCancelledEmail({ to, firstName, courseName, reason, cancelledByAdmin }) {
  const reasonBlock = reason ? `
    <div style="margin-top:16px; padding:16px; background:#F0F6FF; border-radius:10px; border:1px solid #C8D9EF;">
      <p style="margin:0; color:#5A6A85; font-size:14px;"><strong style="color:#0A1F44;">Reason given:</strong> ${esc(reason)}</p>
    </div>
  ` : '';

  await sendEmail({
    to,
    subject: `Your enrolment for ${courseName} has been cancelled`,
    html: wrap(`
      <h2 style="color:#0A1F44;">Hi ${esc(firstName)},</h2>
      ${cancelledByAdmin
        ? `<p>Your enrolment for <strong>${esc(courseName)}</strong> has been cancelled by our team.</p>`
        : `<p>As requested, we've cancelled your enrolment for <strong>${esc(courseName)}</strong>.</p>`}
      ${reasonBlock}
      ${cancelledByAdmin ? `<p style="margin-top:16px; color:#5A6A85; font-size:14px;">If you think this was a mistake or have any questions, just reply to this email — we're happy to help.</p>` : ''}
      <p style="margin-top:24px;">
        <a href="${SITE_URL}/#courses" style="background:#3B9EE8; color:#ffffff; padding:12px 24px; border-radius:8px; text-decoration:none; font-weight:600; display:inline-block;">
          Explore Courses
        </a>
      </p>
    `),
  });
}

export async function sendThesisRequestConfirmationEmail({ to, firstName, documentType, serviceType, deadline, fileCount }) {
  await sendEmail({
    to,
    subject: 'We’ve received your document — ResearchBridge Editing',
    html: wrap(`
      <h2 style="color:#0A1F44;">Thanks, ${esc(firstName)}! Your document is with us. ✅</h2>
      <p>We've received your submission for editing and proofreading. Here's a summary:</p>
      <table style="width:100%; border-collapse:collapse; margin:16px 0;">
        <tr><td style="padding:6px 0; color:#5A6A85;">Document Type</td><td style="padding:6px 0; font-weight:600;">${esc(documentType)}</td></tr>
        <tr><td style="padding:6px 0; color:#5A6A85;">Service</td><td style="padding:6px 0; font-weight:600;">${esc(serviceType)}</td></tr>
        <tr><td style="padding:6px 0; color:#5A6A85;">File(s) Received</td><td style="padding:6px 0; font-weight:600;">${esc(fileCount)}</td></tr>
        ${deadline ? `<tr><td style="padding:6px 0; color:#5A6A85;">Your Deadline</td><td style="padding:6px 0; font-weight:600;">${new Date(deadline).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}</td></tr>` : ''}
      </table>
      <p>Our editing team will review your document and reach out with a quote, payment instructions, and turnaround time shortly.</p>
    `),
  });
}

const THESIS_STATUS_EMAILS = {
  in_progress: {
    subject: 'We’ve started work on your document',
    heading: 'Your document is in progress ✏️',
    text: 'Our editing team has started work on it. We’ll let you know when it’s finished.',
  },
  completed: {
    subject: 'Your document is finished',
    heading: 'Your document is finished ✅',
    text: 'We’ve completed the work you asked for. If you haven’t received your finished document yet, please get in touch and we’ll help.',
  },
  cancelled: {
    subject: 'Your editing request has been cancelled',
    heading: 'Your request has been cancelled',
    text: 'If you think this was a mistake or have any questions, please get in touch.',
  },
};

// Sent when an admin changes a thesis request's status. Moving it back
// to "new" is an internal correction, so that sends nothing.
export async function sendThesisStatusEmail({ to, firstName, documentType, status }) {
  const content = THESIS_STATUS_EMAILS[status];
  if (!content) return;

  await sendEmail({
    to,
    subject: `${content.subject} — ResearchBridge Editing`,
    html: wrap(`
      <h2 style="color:#0A1F44;">${content.heading}</h2>
      <p>Hi ${esc(firstName)}, this is an update on your request (<strong>${esc(documentType)}</strong>).</p>
      <p>${content.text}</p>
      <p style="margin-top:24px;">
        <a href="${SITE_URL}/pages/contact" style="background:#3B9EE8; color:#ffffff; padding:12px 24px; border-radius:8px; text-decoration:none; font-weight:600; display:inline-block;">
          Contact Us
        </a>
      </p>
    `),
  });
}

// Sent to everyone on a course's waitlist when an admin announces that
// it's open (see waitlist.js).
export async function sendCourseOpenEmail({ to, firstName, courseSlug, courseName }) {
  return sendEmail({
    to,
    subject: `${courseName} is now open online`,
    html: wrap(`
      <h2 style="color:#0A1F44;">Good news, ${esc(firstName)}! 🎉</h2>
      <p>You asked us to tell you when <strong>${esc(courseName)}</strong> opens online. It's open now.</p>
      <p>To enrol, log in or create a free account, then fill in the short enrolment form.</p>
      <p style="margin-top:24px;">
        <a href="${SITE_URL}/pages/enrol?course=${encodeURIComponent(courseSlug)}&mode=Online" style="background:#3B9EE8; color:#ffffff; padding:12px 24px; border-radius:8px; text-decoration:none; font-weight:600; display:inline-block;">
          Enrol Now
        </a>
      </p>
      <p style="margin-top:24px; color:#5A6A85; font-size:14px;">You're receiving this one-off email because you joined the waitlist on our website.</p>
    `),
  });
}

// Sent when an admin gives a student a fresh set of quiz attempts.
export async function sendAttemptsResetEmail({ to, firstName, courseName, quizTitle, attempts, enrolmentId }) {
  await sendEmail({
    to,
    subject: `You can retake your quiz — ${courseName}`,
    html: wrap(`
      <h2 style="color:#0A1F44;">You can try again, ${esc(firstName)}</h2>
      <p>We've given you ${attempts} new attempts at <strong>${esc(quizTitle)}</strong> in <strong>${esc(courseName)}</strong>. Your best score so far is kept.</p>
      <p>It may help to go over the lessons before you retake it.</p>
      <p style="margin-top:24px;">
        <a href="${SITE_URL}/pages/learn?enrolment=${enrolmentId}" style="background:#3B9EE8; color:#ffffff; padding:12px 24px; border-radius:8px; text-decoration:none; font-weight:600; display:inline-block;">
          Go to My Course
        </a>
      </p>
    `),
  });
}

// Sent when an admin marks an in-person enrolment as completed. Many of
// these students enrolled without an account, hence the login note.
export async function sendCourseCompletedEmail({ to, firstName, courseName }) {
  await sendEmail({
    to,
    subject: `Your certificate is ready — ${courseName}`,
    html: wrap(`
      <h2 style="color:#0A1F44;">Congratulations, ${esc(firstName)}! 🎓</h2>
      <p>You've completed <strong>${esc(courseName)}</strong>, and your certificate is ready to download from your dashboard.</p>
      <p>Log in with this email address (<strong>${esc(to)}</strong>). If you don't have an account yet, sign up for free with the same address and your certificate will be waiting for you.</p>
      <p style="margin-top:24px;">
        <a href="${SITE_URL}/pages/dashboard" style="background:#3B9EE8; color:#ffffff; padding:12px 24px; border-radius:8px; text-decoration:none; font-weight:600; display:inline-block;">
          Get My Certificate
        </a>
      </p>
    `),
  });
}

// Sent to a confirmed student a week before their training and again the
// day before (see trainingReminders.js).
export async function sendTrainingReminderEmail({ to, firstName, courseName, workshop, isTomorrow }) {
  return sendEmail({
    to,
    subject: isTomorrow
      ? `Tomorrow: your ${courseName} training`
      : `Your ${courseName} training starts on ${trainingDates({ start_date: workshop.start_date })}`,
    html: wrap(`
      <h2 style="color:#0A1F44;">${isTomorrow ? 'See you tomorrow' : 'Your training is coming up'}, ${esc(firstName)}!</h2>
      <p>This is a reminder of your in-person training:</p>
      <table style="width:100%; border-collapse:collapse; margin:16px 0;">${detailRows([
        ['Course', courseName],
        ...trainingRows(workshop),
      ])}
      </table>
      ${trainingLinks(workshop)}
      <p>Any questions, or can't make it? Please email
      <a href="mailto:info@researchbridgeconsulting.com" style="color:#1E5EBC;">info@researchbridgeconsulting.com</a>
      as soon as you can.</p>
    `),
  });
}

// Sent the day after a training ends (see feedback.js). The link needs no
// login.
export async function sendFeedbackRequestEmail({ to, firstName, courseName, enrolmentId }) {
  return sendEmail({
    to,
    subject: `How was your ${courseName} training?`,
    html: wrap(`
      <h2 style="color:#0A1F44;">Thank you for learning with us, ${esc(firstName)}!</h2>
      <p>Your <strong>${esc(courseName)}</strong> training is over. How was it? Your answers take about a minute and help us improve the next one.</p>
      <p style="margin-top:24px;">
        <a href="${SITE_URL}/pages/feedback?id=${enrolmentId}" style="background:#3B9EE8; color:#ffffff; padding:12px 24px; border-radius:8px; text-decoration:none; font-weight:600; display:inline-block;">
          Give Feedback
        </a>
      </p>
      <p style="margin-top:24px; color:#5A6A85; font-size:14px;">This link is personal, so please don't forward it. If you couldn't come, you can ignore this email.</p>
    `),
  });
}

// Team alert for new feedback.
export async function sendNewFeedbackAdminNotification({
  firstName, lastName, courseName, dates, rating, liked, improve, may_publish: mayPublish,
}) {
  if (!ADMIN_EMAIL) {
    console.warn('[email] ADMIN_EMAIL not set — skipped feedback admin notification.');
    return;
  }
  await sendEmail({
    to: ADMIN_EMAIL,
    subject: `Training feedback: ${rating} out of 5 — ${courseName}`,
    html: wrap(`
      <h2 style="color:#0A1F44;">New training feedback</h2>
      <table style="width:100%; border-collapse:collapse; margin:16px 0;">${detailRows([
        ['Rating', `${rating} out of 5`],
        ['From', `${firstName} ${lastName}`],
        ['Course', courseName],
        ['Date', dates],
        ['May be shown on the website', mayPublish ? 'Yes' : 'No'],
      ])}
      </table>
      ${textBlock('What they liked', liked)}
      ${textBlock('What could be better', improve)}
      ${adminPanelButton}
    `),
  });
}

// Sent to everyone waiting for a full training when a seat opens (see
// trainingWaitlist.js).
export async function sendSeatOpenEmail({ to, firstName, courseName, workshop }) {
  return sendEmail({
    to,
    subject: `A seat has opened — ${courseName}`,
    html: wrap(`
      <h2 style="color:#0A1F44;">Good news, ${esc(firstName)}!</h2>
      <p>A seat has opened in the training you are waiting for:</p>
      <table style="width:100%; border-collapse:collapse; margin:16px 0;">${detailRows([
        ['Course', courseName],
        ...trainingRows(workshop),
        ['Fee', workshop.fee],
      ])}
      </table>
      <p>We can't hold it for you: everyone on the waitlist gets this email, and the first to apply gets the seat.</p>
      <p style="margin-top:24px;">
        <a href="${SITE_URL}/pages/enrol?course=${encodeURIComponent(workshop.course_slug)}&mode=In-Person&workshop=${workshop.id}" style="background:#3B9EE8; color:#ffffff; padding:12px 24px; border-radius:8px; text-decoration:none; font-weight:600; display:inline-block;">
          Apply for the Seat
        </a>
      </p>
      <p style="margin-top:24px; color:#5A6A85; font-size:14px;">If someone else gets it first, you stay on the waitlist and we will email you if another seat opens. To leave the waitlist, email
      <a href="mailto:info@researchbridgeconsulting.com" style="color:#1E5EBC;">info@researchbridgeconsulting.com</a>.</p>
    `),
  });
}

// Sent to a confirmed student who hasn't paid for their training (see
// paymentReminders.js). How to pay stays on the site, where they must be
// logged in, so a fake copy of this email can't pass off another number
// as ours.
export async function sendPaymentReminderEmail({
  to, firstName, courseName, workshop, amountRwf, isGroup, enrolmentId, isLast,
}) {
  return sendEmail({
    to,
    subject: isLast
      ? `Please pay before your ${courseName} training`
      : `Payment reminder — ${courseName}`,
    html: wrap(`
      <h2 style="color:#0A1F44;">${isLast ? 'Your training is almost here' : 'A reminder about your payment'}, ${esc(firstName)}</h2>
      <p>Your place is confirmed, but we haven't received your payment yet.</p>
      <table style="width:100%; border-collapse:collapse; margin:16px 0;">${detailRows([
        ['Course', courseName],
        ['Date', trainingDates(workshop)],
        [isGroup ? 'Fee per person' : 'Fee', `RWF ${amountRwf.toLocaleString('en-US')}`],
      ])}
      </table>
      <p style="margin-top:24px;">
        <a href="${SITE_URL}/pages/enrolment-detail?id=${enrolmentId}" style="background:#3B9EE8; color:#ffffff; padding:12px 24px; border-radius:8px; text-decoration:none; font-weight:600; display:inline-block;">
          See How to Pay
        </a>
      </p>
      <p style="margin-top:20px; color:#5A6A85; font-size:14px;">Open the <strong>Payment Details</strong> tab there, logged in as <strong>${esc(to)}</strong>. If you don't have an account yet, sign up with this email address.</p>
      <p>Already paid by MoMo, or did someone pay for you? Enter the transaction ID on that same tab.
      If you paid another way, or can no longer come, please email
      <a href="mailto:info@researchbridgeconsulting.com" style="color:#1E5EBC;">info@researchbridgeconsulting.com</a>.</p>
    `),
  });
}

const MAX_BATCH = 100; // Resend's limit per request

// Sends several emails ({ to, subject, html }) with replies going to the
// team. Repeating it with the same emails and idempotencyKey within 24
// hours sends nothing new, so a retry after a failure is safe. Returns the
// addresses that were refused, or null if it failed (`label` is logged).
async function sendBatch(emails, { label, idempotencyKey }) {
  const failed = [];
  if (emails.length === 0) return failed;
  if (!resend) {
    console.warn(`[email] RESEND_API_KEY not set — skipped ${label}`);
    return null;
  }
  for (let start = 0; start < emails.length; start += MAX_BATCH) {
    const part = emails.slice(start, start + MAX_BATCH);
    try {
      // "permissive": one bad address doesn't hold back the others.
      const { data, error } = await resend.batch.send(
        part.map((email) => ({ from: FROM, replyTo: ADMIN_EMAIL || undefined, ...email })),
        { idempotencyKey: start ? `${idempotencyKey}/${start}` : idempotencyKey, batchValidation: 'permissive' },
      );
      if (error) throw new Error(error.message);
      failed.push(...(data.errors || []).map(({ index }) => part[index].to));
    } catch (err) {
      console.error(`[email] Failed to send ${label}:`, err.message);
      return null;
    }
  }
  return failed.filter((address) => address !== ADMIN_EMAIL);
}

// One message to several students, written by an admin. Everyone gets
// their own email, and the team gets a copy listing who it went to.
// Returns the addresses that were refused, or null if nothing was sent.
export async function sendGroupEmail({ people, subject, message, idempotencyKey }) {
  const line = String(subject).replace(/\s+/g, ' ').trim();
  const text = `<p style="white-space:pre-wrap;">${esc(message)}</p>`;
  const emails = people.map((person) => ({
    to: person.email,
    subject: line,
    html: wrap(`
      <p>Hi ${esc(person.firstName)},</p>
      ${text}
      <p style="margin-top:24px; color:#5A6A85; font-size:14px;">You're receiving this because you enrolled on our website for ${esc(person.courses.join(', '))}.</p>
    `),
  }));
  if (ADMIN_EMAIL) {
    emails.push({
      to: ADMIN_EMAIL,
      subject: `Copy: ${line}`,
      html: wrap(`
        <p>This was sent from the admin panel to:</p>
        <p>${people.map((person) => esc(person.email)).join('<br/>')}</p>
        ${text}
      `),
    });
  }

  return sendBatch(emails, { label: `"${line}" to ${people.length} people`, idempotencyKey });
}

// ── A TRAINING IS MOVED OR CANCELLED (see trainingChanges.js) ──
// `people` are enrolments and waitlist entries (isWaiting). Both return
// what sendBatch does.

const francs = (amount) => `RWF ${amount.toLocaleString('en-US')}`;

export async function sendTrainingMovedEmails({
  people, courseName, message, oldWorkshop, workshop, idempotencyKey,
}) {
  const subject = `New date for the ${courseName} training`;
  const details = `
      <table style="width:100%; border-collapse:collapse; margin:16px 0;">${detailRows([
        ['Course', courseName],
        ['Old date', trainingDates(oldWorkshop)],
        ['New date', trainingDates(workshop)],
        ...trainingRows(workshop).slice(1),
      ])}
      </table>
      ${textBlock('A message from our team', message)}`;
  const emails = people.map((person) => ({
    to: person.email,
    subject,
    html: wrap(`
      <h2 style="color:#0A1F44;">The date has changed</h2>
      <p>Hi ${esc(person.first_name)}, the training you ${person.isWaiting ? 'are waiting' : 'applied'} for will take place on a new date. We are sorry for the change.</p>
      ${details}
      ${person.isWaiting
        ? '<p style="margin-top:20px;">You are still on the waitlist, and we will email you if a seat opens.</p>'
        : `<p style="margin-top:20px;">You don't need to apply again: your application moves to the new date. <strong>If you can't come on the new date, please reply to this email</strong> as soon as you can.</p>
      <p>If you saved the old date in your calendar, please remove it and add the new one:</p>
      ${trainingLinks(workshop)}`}
    `),
  }));
  if (ADMIN_EMAIL && people.length) {
    emails.push({
      to: ADMIN_EMAIL,
      subject: `Copy: ${subject}`,
      html: wrap(`
        <p>This was sent from the admin panel to:</p>
        <p>${people.map((person) => esc(person.email)).join('<br/>')}</p>
        ${details}
      `),
    });
  }
  return sendBatch(emails, { label: `"${subject}" to ${people.length} people`, idempotencyKey });
}

export async function sendTrainingCancelledEmails({ people, courseName, reason, workshop, idempotencyKey }) {
  const subject = `Cancelled: ${courseName} training`;
  const aboutPayment = (person) => {
    if (person.isWaiting) return '';
    if (person.paid_at) {
      return `<p>We received your payment${person.paid_amount_rwf ? ` of <strong>${francs(person.paid_amount_rwf)}</strong>` : ''}. Our team will contact you about your refund.</p>`;
    }
    if (person.payment_reference) return '<p>You told us that you had paid. We will check this and contact you about your refund.</p>';
    return '<p>Your application is cancelled too, so <strong>please do not pay</strong> for this training.</p>';
  };
  const details = `
      <table style="width:100%; border-collapse:collapse; margin:16px 0;">${detailRows([
        ['Course', courseName],
        ['Date', trainingDates(workshop)],
        ['Venue', workshop.venue],
      ])}
      </table>
      ${textBlock('Why', reason)}`;
  const emails = people.map((person) => ({
    to: person.email,
    subject,
    html: wrap(`
      <h2 style="color:#0A1F44;">This training is cancelled</h2>
      <p>Hi ${esc(person.first_name)}, we are sorry: the training you ${person.isWaiting ? 'are waiting' : 'applied'} for will not take place.</p>
      ${details}
      <div style="margin-top:20px;">${aboutPayment(person)}</div>
      <p>Would another date suit you? Have a look, or reply to this email with any questions.</p>
      <p style="margin-top:24px;">
        <a href="${SITE_URL}/pages/enrol?course=${encodeURIComponent(workshop.course_slug)}&mode=In-Person" style="background:#3B9EE8; color:#ffffff; padding:12px 24px; border-radius:8px; text-decoration:none; font-weight:600; display:inline-block;">
          See Other Dates
        </a>
      </p>
    `),
  }));
  if (ADMIN_EMAIL && people.length) {
    const refunds = people.filter((person) => person.paid_at || person.payment_reference);
    emails.push({
      to: ADMIN_EMAIL,
      subject: `Copy: ${subject}`,
      html: wrap(`
        <p>This was sent from the admin panel to:</p>
        <p>${people.map((person) => esc(person.email)).join('<br/>')}</p>
        ${details}
        <h3 style="color:#0A1F44; margin-top:24px;">${refunds.length ? 'People to refund' : 'Nobody had paid'}</h3>
        ${refunds.map((person) => `<p>${esc(`${person.first_name} ${person.last_name}`)}, ${esc(person.phone)}: ${
          person.paid_at ? (person.paid_amount_rwf ? francs(person.paid_amount_rwf) : 'paid') : 'says they paid, please check'
        }${person.payment_reference ? ` (ID ${esc(person.payment_reference)})` : ''}</p>`).join('')}
      `),
    });
  }
  return sendBatch(emails, { label: `"${subject}" to ${people.length} people`, idempotencyKey });
}

// Tells the team that something broke on the server (see errorAlerts.js,
// which limits how often).
export async function sendErrorAlert({ context, message, idempotencyKey }) {
  if (!ADMIN_EMAIL) {
    console.warn('[email] ADMIN_EMAIL not set — skipped error alert.');
    return false;
  }
  return sendEmail({
    to: ADMIN_EMAIL,
    subject: `Website error — ${subjectText(context)}`,
    idempotencyKey,
    html: wrap(`
      <h2 style="color:#0A1F44;">⚠️ Something went wrong on the server</h2>
      <p>A visitor or team member may have seen an error message.</p>
      <table style="width:100%; border-collapse:collapse; margin:16px 0;">${detailRows([
        ['Where', context],
        ['Error', message],
        ['When', `${new Date().toLocaleString('en-GB', { timeZone: 'Africa/Kigali' })} (Kigali)`],
      ])}
      </table>
      <p style="color:#5A6A85; font-size:14px;">You get at most one email an hour about the same problem. The full details are in the server log on Render.</p>
    `),
  });
}

const MAX_REMINDER_ROWS = 50;

// Weekly nudge to the team: every enrolment still pending, longest
// wait first.
export async function sendPendingEnrolmentsReminder(enrolments) {
  if (!ADMIN_EMAIL) {
    console.warn('[email] ADMIN_EMAIL not set — skipped pending-enrolments reminder.');
    return false;
  }

  const total = enrolments.length;
  const heading = `${total} enrolment${total === 1 ? '' : 's'} waiting for a reply`;
  const waited = (days) => (days < 1 ? 'Today' : `${days} day${days === 1 ? '' : 's'}`);
  const cell = 'padding:8px 6px; border-top:1px solid #C8D9EF; font-size:14px; vertical-align:top;';
  const rows = enrolments.slice(0, MAX_REMINDER_ROWS).map((e) => `
        <tr>
          <td style="${cell} font-weight:600;">${esc(e.name)}</td>
          <td style="${cell}">${esc(e.courseName)}<br/><span style="color:#5A6A85;">${esc(e.mode)}</span></td>
          <td style="${cell} white-space:nowrap;">${waited(e.daysWaiting)}</td>
        </tr>`).join('');

  return sendEmail({
    to: ADMIN_EMAIL,
    subject: heading,
    html: wrap(`
      <h2 style="color:#0A1F44;">⏳ ${heading}</h2>
      <p>These are still marked Pending. Confirm or cancel each one to take it off this weekly list.</p>
      <table style="width:100%; border-collapse:collapse; margin:16px 0; text-align:left;">
        <tr style="color:#5A6A85; font-size:13px;"><th style="padding:6px;">Name</th><th style="padding:6px;">Course</th><th style="padding:6px;">Waiting</th></tr>${rows}
      </table>
      ${total > MAX_REMINDER_ROWS ? `<p>…and ${total - MAX_REMINDER_ROWS} more in the admin panel.</p>` : ''}
      ${adminPanelButton}
    `),
  });
}

export async function sendMotivationalEmail({ to, firstName, courseName, progressPercent, enrolmentId }) {
  await sendEmail({
    to,
    subject: `Keep going, ${firstName} — you're ${progressPercent}% through ${courseName}!`,
    html: wrap(`
      <h2 style="color:#0A1F44;">You're making progress! 💪</h2>
      <p>Hi ${esc(firstName)}, you're currently <strong>${progressPercent}%</strong> of the way through <strong>${esc(courseName)}</strong>.</p>
      <p>Every lesson you complete brings you closer to finishing the course. Why not pick up where you left off today?</p>
      <p style="margin-top:24px;">
        <a href="${SITE_URL}/pages/learn?enrolment=${enrolmentId}" style="background:#3B9EE8; color:#ffffff; padding:12px 24px; border-radius:8px; text-decoration:none; font-weight:600; display:inline-block;">
          Continue Learning
        </a>
      </p>
    `),
  });
}
