import { supabase } from '../config/supabaseClient.js';

// Stays within Resend's sending limits.
const PAUSE_MS = 600;

// Marks a row (an enrolment, unless `table` says otherwise) as emailed in
// `column` before calling `send`, so runs at the same time can't email
// anyone twice, and unmarks it if the email fails. `stillDue` can add
// filters, for someone whose situation changed since the list was read.
// Returns 'sent', 'failed' or 'skipped'.
export async function remindOnce(id, column, send, { table = 'enrolments', stillDue = (query) => query } = {}) {
  const { data: claimed, error: claimError } = await stillDue(
    supabase
      .from(table)
      .update({ [column]: new Date().toISOString() })
      .eq('id', id)
      .is(column, null),
  ).select('id');
  if (claimError) throw claimError;
  if (claimed.length === 0) return 'skipped';

  const ok = await send();
  if (!ok) {
    const { error: undoError } = await supabase
      .from(table).update({ [column]: null }).eq('id', id);
    if (undoError) throw undoError;
  }
  await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  return ok ? 'sent' : 'failed';
}
