import { sendErrorAlert } from './email.js';

// A broken database can fail hundreds of requests a minute, and Resend
// limits how many emails can go out, so: one email an hour per problem,
// and at most five an hour altogether.
const HOUR_MS = 60 * 60 * 1000;
const MAX_PER_HOUR = 5;

const lastSent = new Map();

// Emails the team about an unexpected error. Never throws. `context` says
// where it happened; the message is shortened in case it quotes input.
export async function reportError(context, error) {
  const now = Date.now();
  for (const [key, time] of lastSent) {
    if (now - time >= HOUR_MS) lastSent.delete(key);
  }
  if (lastSent.has(context) || lastSent.size >= MAX_PER_HOUR) return;
  lastSent.set(context, now);

  try {
    await sendErrorAlert({
      context,
      message: String(error?.message || error).slice(0, 300),
      // The list above is lost when the server restarts; Resend still
      // recognises this key, so a crash loop can't flood the inbox.
      idempotencyKey: `error-alert/${context.replace(/[^\x21-\x7e]/g, '-').slice(0, 150)}/${Math.floor(now / HOUR_MS)}`,
    });
  } catch (err) {
    console.error('[errorAlerts]', err.message);
  }
}
