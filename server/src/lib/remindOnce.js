import { supabase } from '../config/supabaseClient.js';

// Stays within Resend's sending limits.
const PAUSE_MS = 600;

// Marks an enrolment as reminded (`column`) before calling `send`, so
// runs at the same time can't email anyone twice, and unmarks it if the
// email fails. `stillDue` can add filters, for someone whose situation
// changed since the list was read. Returns 'sent', 'failed' or 'skipped'.
export async function remindOnce(enrolmentId, column, send, stillDue = (query) => query) {
  const { data: claimed, error: claimError } = await stillDue(
    supabase
      .from('enrolments')
      .update({ [column]: new Date().toISOString() })
      .eq('id', enrolmentId)
      .is(column, null),
  ).select('id');
  if (claimError) throw claimError;
  if (claimed.length === 0) return 'skipped';

  const ok = await send();
  if (!ok) {
    const { error: undoError } = await supabase
      .from('enrolments').update({ [column]: null }).eq('id', enrolmentId);
    if (undoError) throw undoError;
  }
  await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
  return ok ? 'sent' : 'failed';
}
