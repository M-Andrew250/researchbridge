import { supabase } from '../config/supabaseClient.js';
import { courseNames, NON_COURSE_SLUGS } from './courseNames.js';

// Low enough to refuse most prices typed in RWF by mistake.
const MAX_PRICE_USD = 9_999;

// { excel: { inPerson: 40, online: null }, … } in US dollars — null = no
// price set.
export async function getCoursePrices() {
  const { data, error } = await supabase
    .from('course_prices')
    .select('course_slug, in_person_usd, online_usd');
  if (error) throw error;
  return Object.fromEntries(data.map((row) => [
    row.course_slug, { inPerson: row.in_person_usd, online: row.online_usd },
  ]));
}

// Checks prices in the same shape as above and returns them as table
// rows, or null if anything in them is invalid.
export function toPriceRows(prices) {
  if (!prices || typeof prices !== 'object' || Array.isArray(prices)) return null;
  const isPrice = (value) => value === null
    || (Number.isInteger(value) && value > 0 && value <= MAX_PRICE_USD);

  const rows = [];
  for (const [slug, price] of Object.entries(prices)) {
    if (!Object.hasOwn(courseNames, slug) || NON_COURSE_SLUGS.includes(slug)) return null;
    if (!isPrice(price?.inPerson) || !isPrice(price?.online)) return null;
    rows.push({ course_slug: slug, in_person_usd: price.inPerson, online_usd: price.online });
  }
  return rows.length ? rows : null;
}

export async function saveCoursePrices(rows) {
  const { error } = await supabase.from('course_prices').upsert(rows);
  if (error) throw error;
}
