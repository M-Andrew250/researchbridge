// Puts a training's course, date and place in the head of
// pages/training.html before it is sent. WhatsApp and other apps read
// link previews from there, without running the page's own script.
// Whenever anything goes wrong the page is sent as it is.
const API = 'https://api.researchbridgeconsulting.com/api/workshops';
const TIMEOUT_MS = 4000; // the API may be asleep

// Must match pages/training.html (checked by trainingPreview.test.js).
export const DEFAULT_TITLE = 'In-Person Training | ResearchBridge Consulting';
export const DEFAULT_DESCRIPTION = 'Join an in-person data skills training with ResearchBridge Consulting. See the date, place and fee, and reserve your seat.';
export const DEFAULT_URL = 'https://researchbridgeconsulting.com/pages/training';

const escape = (value) => String(value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function addPreview(html, training) {
  const date = (value) => new Date(value)
    .toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const { start_date: start, end_date: end } = training;
  const dates = end && end !== start ? `${date(start)} to ${date(end)}` : date(start);
  const title = `${training.course_name}: in-person training, ${dates}`;
  const description = `${training.venue}. Fee: ${training.fee}. See the details and reserve your seat.`;
  // Functions, because "$" in a replacement text has a special meaning.
  return html
    .replaceAll(DEFAULT_TITLE, () => escape(title))
    .replaceAll(DEFAULT_DESCRIPTION, () => escape(description))
    .replaceAll(`"${DEFAULT_URL}"`, () => `"${DEFAULT_URL}?id=${training.id}"`);
}

export default async (request, context) => {
  const response = await context.next();
  const id = new URL(request.url).searchParams.get('id') ?? '';
  if (response.status !== 200 || !/^[0-9a-f-]{36}$/i.test(id)) return response;

  const page = response.clone();
  try {
    const res = await fetch(`${API}/${id}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return response;
    const html = addPreview(await page.text(), await res.json());
    const headers = new Headers(response.headers);
    // These described the page before it was changed.
    headers.delete('content-length');
    headers.delete('etag');
    return new Response(html, { status: 200, headers });
  } catch (err) {
    console.error('training preview failed:', err.message);
    return response;
  }
};

export const config = { path: '/pages/training' };
