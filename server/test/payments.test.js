// MoMo payments. The real payment settings are never changed here: the
// rules are tested with made-up ones.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import 'dotenv/config';
import { supabase } from '../src/config/supabaseClient.js';
import {
  describePayment, describeReceipt, feeInFrancs, getRepeatedReferences, saveReference, toReference, toSettingsRow,
} from '../src/lib/payments.js';

const settings = { momoCode: '123456', momoName: 'Test Ltd', rwfPerUsd: 1450 };
const prices = { excel: { inPerson: 35, online: 7 } };
const enrolment = {
  status: 'confirmed', category: 'Individual', course_slug: 'excel', mode: 'In-Person', workshop: null,
  payment_reference: null, payment_amount_rwf: null, paid_at: null,
};
const describe = (changes, set = settings) => describePayment({ ...enrolment, ...changes }, set, prices);

const createdIds = [];
after(() => supabase.from('enrolments').delete().in('id', createdIds));

test('a training fee is read as dollars or francs, never guessed', () => {
  for (const [fee, francs] of [
    ['US$ 35', 50750], ['$35', 50750], ['35 USD', 50750], ['45000 FRW', 45000], ['RWF 45,000', 45000],
    ['45000', null], ['0 RWF', null], ['US$ 35.50', null], ['US$ 35 or 45000 FRW', null], ['45,00 FRW', null],
    ['USD 35 RWF', null], ['Free', null], ['', null], [null, null],
  ]) {
    assert.equal(feeInFrancs(fee, 1450), francs, String(fee));
  }
});

test('payment settings are all set or all empty', () => {
  assert.deepEqual(toSettingsRow({ ...settings, momoCode: ' 123 456 ' }),
    { momo_code: '123456', momo_name: 'Test Ltd', rwf_per_usd: 1450 });
  assert.deepEqual(toSettingsRow({ momoCode: '', momoName: '', rwfPerUsd: null }),
    { momo_code: null, momo_name: null, rwf_per_usd: null });
  for (const bad of [
    { momoCode: '' }, { momoCode: '12' }, { momoCode: 'abc123' }, { momoName: ' ' },
    { rwfPerUsd: null }, { rwfPerUsd: 1 }, { rwfPerUsd: 1450.5 }, { rwfPerUsd: '1450' }, { rwfPerUsd: 100000 },
  ]) {
    assert.equal(toSettingsRow({ ...settings, ...bad }), null, JSON.stringify(bad));
  }
});

test('the MoMo code is shown only to a confirmed student with a known amount', () => {
  assert.deepEqual(describe({}), {
    state: 'due', amountRwf: 50750, isGroup: false, reference: null, momoCode: '123456', momoName: 'Test Ltd',
  });
  assert.equal(describe({ mode: 'Online' }).amountRwf, 10150);
  assert.equal(describe({ workshop: { fee: '45000 FRW' } }).amountRwf, 45000);
  assert.equal(describe({ payment_reference: 'A1', payment_amount_rwf: 49000 }).amountRwf, 49000, 'amount is kept');

  for (const [state, info] of [
    ['pending', describe({ status: 'pending' })],
    ['cancelled', describe({ status: 'cancelled' })],
    ['paid', describe({ paid_at: '2027-01-01' })],
    ['cancelledPaid', describe({ paid_at: '2027-01-01', status: 'cancelled' })],
    ['unavailable', describe({ course_slug: 'stata' })],
    ['unavailable', describe({ workshop: { fee: 'Ask us' } })],
    ['unavailable', describe({}, { momoCode: null, momoName: null, rwfPerUsd: null })],
  ]) {
    assert.equal(info.state, state);
    assert.ok(!('momoCode' in info), state);
  }
});

test('a receipt says who paid, how much was received and for what', () => {
  const paid = {
    ...enrolment, first_name: 'Ann', last_name: 'Lee', organisation: 'Org', paid_at: '2027-01-02T23:30:00Z',
    paid_amount_rwf: 150750, receipt_number: 1001, payment_reference: 'A1B2C3', payment_amount_rwf: 50250,
    workshop: { start_date: '2027-02-06', end_date: null, venue: 'Hall' },
  };
  const receipt = describe(paid).receipt;
  assert.equal(receipt.number, 'RBC-1001');
  assert.deepEqual(Object.fromEntries(receipt.lines), {
    'Receipt number': 'RBC-1001', Date: '3 January 2027', 'Received from': 'Ann Lee, Org',
    For: 'Excel for Professionals (in-person training)', 'Training date': 'Saturday, 6 February 2027', Venue: 'Hall',
    'Transaction ID': 'A1B2C3', 'Amount received': 'RWF 150,750',
  });
  const short = describeReceipt({ ...paid, mode: 'Online', workshop: null, payment_reference: null, organisation: null });
  assert.deepEqual(short.lines.map(([label]) => label), ['Receipt number', 'Date', 'Received from', 'For', 'Amount received']);
  assert.equal(describeReceipt({ ...paid, paid_at: null }), null);
  assert.equal(describeReceipt({ ...paid, paid_amount_rwf: null }), null);
});

test('transaction IDs are tidied and checked', () => {
  assert.equal(toReference(' 123 456 78901 '), '12345678901');
  assert.equal(toReference('ab12.cd34'), 'AB12.CD34');
  for (const bad of ['', null, '123', 'I have paid', 'abcdefgh', '<b>123456</b>', '1'.repeat(41)]) {
    assert.equal(toReference(bad), null, String(bad));
  }
});

test('an ID is saved only while confirmed and unpaid, and a repeated one is noticed', async () => {
  const reference = `TEST${Date.now()}`;
  const create = async (changes) => {
    const { data, error } = await supabase.from('enrolments').insert({
      course_slug: 'nvivo', first_name: 'Test', last_name: 'Payment', email: `rbc-pay-${Date.now()}@example.org`,
      phone: '+250700000000', country: 'Rwanda', category: 'Individual', mode: 'In-Person',
      level: 'Intermediate', status: 'confirmed', ...changes,
    }).select('id').single();
    assert.ifError(error);
    createdIds.push(data.id);
    return data.id;
  };
  const [first, second, pending, paid] = await Promise.all([
    create(), create(), create({ status: 'pending' }), create({ paid_at: new Date().toISOString() }),
  ]);

  assert.equal(await saveReference(pending, reference, 100), false);
  assert.equal(await saveReference(paid, reference, 100), false);
  assert.equal(await saveReference(first, reference, 100), true);
  assert.ok(!(await getRepeatedReferences()).has(reference));
  assert.equal(await saveReference(second, reference, 100), true);
  assert.ok((await getRepeatedReferences()).has(reference));
});
