import { supabase } from '../config/supabaseClient.js';
import { courseNames } from './courseNames.js';
import { getCoursePrices } from './coursePrices.js';
import { trainingDates } from './trainingInfo.js';

const MIN_RATE = 100;
const MAX_RATE = 10_000;

// { momoCode, momoName, rwfPerUsd } — all null until an admin sets them.
export async function getPaymentSettings() {
  const { data, error } = await supabase
    .from('payment_settings')
    .select('momo_code, momo_name, rwf_per_usd')
    .eq('id', 1)
    .single();
  if (error) throw error;
  return { momoCode: data.momo_code, momoName: data.momo_name, rwfPerUsd: data.rwf_per_usd };
}

// Checks settings in the shape above and returns them as a table row, or
// null if invalid. All three are needed, or all empty to stop payments.
export function toSettingsRow(body) {
  const code = String(body?.momoCode ?? '').replace(/\s/g, '');
  const name = String(body?.momoName ?? '').trim();
  const rate = body?.rwfPerUsd ?? null;
  if (!code && !name && rate === null) {
    return { momo_code: null, momo_name: null, rwf_per_usd: null };
  }
  if (!/^\d{3,12}$/.test(code) || !name || name.length > 100) return null;
  if (!Number.isInteger(rate) || rate < MIN_RATE || rate > MAX_RATE) return null;
  return { momo_code: code, momo_name: name, rwf_per_usd: rate };
}

export async function savePaymentSettings(row) {
  const { error } = await supabase.from('payment_settings').upsert({ id: 1, ...row });
  if (error) throw error;
}

// A training's fee is free text. Only a plain amount in dollars or
// francs is understood; anything else gives null rather than a guess.
export function feeInFrancs(fee, rwfPerUsd) {
  const match = String(fee ?? '').trim()
    .match(/^(US\$|USD|\$|RWF|FRW)?\s*(\d{1,3}(?:,\d{3})+|\d+)\s*(US\$|USD|\$|RWF|FRW)?$/i);
  if (!match || !match[1] === !match[3]) return null;
  const amount = Number(match[2].replace(/,/g, ''));
  const isFrancs = /RWF|FRW/i.test(match[1] || match[3]);
  return (isFrancs ? amount : amount * rwfPerUsd) || null;
}

// The receipt for a paid enrolment (which includes its workshop) as
// labelled lines, used in the email and the PDF. Null for one marked as
// paid before amounts were recorded.
export function describeReceipt(enrolment) {
  const { workshop, mode } = enrolment;
  if (!enrolment.paid_at || !enrolment.paid_amount_rwf || !enrolment.receipt_number) return null;
  const number = `RBC-${enrolment.receipt_number}`;
  return {
    number,
    lines: [
      ['Receipt number', number],
      ['Date', new Date(enrolment.paid_at).toLocaleDateString('en-GB', {
        day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Kigali',
      })],
      ['Received from', [`${enrolment.first_name} ${enrolment.last_name}`, enrolment.organisation].filter(Boolean).join(', ')],
      ['For', `${courseNames[enrolment.course_slug] || enrolment.course_slug} (${mode === 'Online' ? 'online course' : 'in-person training'})`],
      ['Training date', workshop && trainingDates(workshop)],
      ['Venue', workshop?.venue],
      ['Transaction ID', enrolment.payment_reference],
      ['Amount received', `RWF ${enrolment.paid_amount_rwf.toLocaleString('en-US')}`],
    ].filter(([, value]) => value),
  };
}

// What a student sees on their Payment tab. `enrolment` includes its
// workshop. The MoMo code is only given once their place is confirmed.
export function describePayment(enrolment, settings, prices) {
  const info = {
    reference: enrolment.payment_reference,
    amountRwf: enrolment.payment_amount_rwf,
    isGroup: enrolment.category !== 'Individual',
  };
  if (enrolment.paid_at) {
    // Cancelled after paying: the team still has to sort out the refund.
    const state = enrolment.status === 'cancelled' ? 'cancelledPaid' : 'paid';
    return { ...info, state, paidAt: enrolment.paid_at, receipt: describeReceipt(enrolment) };
  }
  if (enrolment.status !== 'confirmed') return { ...info, state: enrolment.status };

  const { momoCode, momoName, rwfPerUsd } = settings;
  if (!momoCode || !momoName || !rwfPerUsd) return { ...info, state: 'unavailable' };

  // Someone who already sent an ID keeps the amount they were asked for,
  // even if the rate has changed since.
  if (!info.amountRwf) {
    const price = prices[enrolment.course_slug]?.[enrolment.mode === 'Online' ? 'online' : 'inPerson'];
    const coursePrice = price ? price * rwfPerUsd : null;
    info.amountRwf = enrolment.workshop
      ? feeInFrancs(enrolment.workshop.fee, rwfPerUsd)
      : coursePrice;
  }
  if (!info.amountRwf) return { ...info, state: 'unavailable' };
  return { ...info, state: info.reference ? 'submitted' : 'due', momoCode, momoName };
}

export async function getPayment(enrolment) {
  const [settings, prices] = await Promise.all([getPaymentSettings(), getCoursePrices()]);
  return describePayment(enrolment, settings, prices);
}

// The ID from the MoMo message, tidied, or null if it can't be one.
export function toReference(value) {
  const reference = String(value ?? '').replace(/\s/g, '').toUpperCase();
  return /^(?=.*\d)[A-Z0-9.]{6,40}$/.test(reference) ? reference : null;
}

// Returns false if the enrolment was paid or cancelled in the meantime.
export async function saveReference(enrolmentId, reference, amountRwf) {
  const { data, error } = await supabase
    .from('enrolments')
    .update({
      payment_reference: reference,
      payment_amount_rwf: amountRwf,
      payment_submitted_at: new Date().toISOString(),
    })
    .eq('id', enrolmentId)
    .eq('status', 'confirmed')
    .is('paid_at', null)
    .select('id');
  if (error) throw error;
  return data.length > 0;
}

// IDs used on more than one enrolment: one payment for several people,
// or somebody reusing an ID. The team decides which.
export async function getRepeatedReferences() {
  const { data, error } = await supabase
    .from('enrolments')
    .select('payment_reference')
    .not('payment_reference', 'is', null);
  if (error) throw error;
  const seen = new Set();
  const repeated = new Set();
  for (const { payment_reference: reference } of data) {
    (seen.has(reference) ? repeated : seen).add(reference);
  }
  return repeated;
}
