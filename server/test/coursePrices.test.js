// Saves prices for a made-up course in the real database, so no real
// course's price can change.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import 'dotenv/config';
import { supabase } from '../src/config/supabaseClient.js';
import { courseNames } from '../src/lib/courseNames.js';
import { getCoursePrices, saveCoursePrices, toPriceRows } from '../src/lib/coursePrices.js';

const slug = `test-${Date.now()}`;
courseNames[slug] = 'Test Course';

after(() => supabase.from('course_prices').delete().eq('course_slug', slug));

test('invalid prices are refused', () => {
  const ok = { inPerson: 100, online: null };
  assert.ok(toPriceRows({ excel: ok }));
  for (const bad of [
    undefined, null, [], {}, 'x', { excel: null }, { excel: { inPerson: 100 } }, { nope: ok }, { other: ok },
    ...[0, -5, 1.5, '100', NaN, 40000].map((inPerson) => ({ excel: { ...ok, inPerson } })),
  ]) {
    assert.equal(toPriceRows(bad), null, JSON.stringify(bad));
  }
});

test('prices can be set, changed and cleared', async () => {
  for (const price of [{ inPerson: 150, online: 80 }, { inPerson: 160, online: null }, { inPerson: null, online: null }]) {
    await saveCoursePrices(toPriceRows({ [slug]: price }));
    assert.deepEqual((await getCoursePrices())[slug], price);
  }
});
