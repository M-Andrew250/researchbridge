import { Router } from 'express';
import { supabase } from '../config/supabaseClient.js';
import { sendServerError } from '../lib/errors.js';
import { sendNewContactAdminNotification } from '../lib/email.js';
import { strictLimiter } from '../middleware/rateLimiters.js';

export const contactRouter = Router();

// POST /api/contact — the contact form on index.html. Always public,
// no login required.
contactRouter.post('/', strictLimiter, async (req, res) => {
  const { firstName, lastName, email, category, serviceInterest, message } = req.body;

  const required = { firstName, lastName, email, message };
  const missing = Object.entries(required).filter(([, v]) => !v || !String(v).trim());
  if (missing.length > 0) {
    return res.status(400).json({
      error: `Missing required field(s): ${missing.map(([k]) => k).join(', ')}`,
    });
  }

  const { data, error } = await supabase
    .from('contact_messages')
    .insert({
      first_name: firstName,
      last_name: lastName,
      email,
      category: category || null,
      service_interest: serviceInterest || null,
      message,
    })
    .select()
    .single();

  if (error) {
    return sendServerError(res, error, 'contact.create');
  }

  // Not awaited: the message is already saved, so an email hiccup
  // must not delay or fail the response.
  sendNewContactAdminNotification({ firstName, lastName, email, category, serviceInterest, message })
    .catch((err) => console.error('[email] new contact admin notification failed:', err.message));

  res.status(201).json(data);
});
