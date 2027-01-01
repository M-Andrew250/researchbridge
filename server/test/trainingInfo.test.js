// How a training is worded, its calendar entry, and its link preview.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { calendarFile, googleCalendarUrl, mapUrl, trainingDates, trainingTime } from '../src/lib/trainingInfo.js';
import preview, { DEFAULT_DESCRIPTION, DEFAULT_TITLE } from '../../netlify/edge-functions/training-preview.js';

const day = {
  id: 'a2b0c1d2-0000-4000-8000-000000000000', course_name: 'Excel <b>', start_date: '2027-02-06', end_date: null, start_time: '09:00:00', end_time: '17:30:00',
  venue: 'Office, 2nd floor', address: 'KG 1 Ave', fee: 'US$ 35', updated_at: '2027-01-01T10:00:00Z',
};

test('dates, times and the map are worded plainly', () => {
  assert.equal(trainingDates(day), 'Saturday, 6 February 2027');
  assert.equal(trainingDates({ ...day, end_date: '2027-02-06' }), 'Saturday, 6 February 2027');
  assert.equal(trainingDates({ ...day, end_date: '2027-02-27' }), '6 February 2027 to 27 February 2027');
  assert.equal(trainingTime(day), '9:00 AM to 5:30 PM');
  assert.equal(trainingTime({ start_time: '12:00', end_time: null }), '12:00 PM');
  assert.equal(trainingTime({ start_time: null, end_time: null }), '');
  assert.ok(mapUrl(day).includes('KG+1+Ave'));
  assert.equal(mapUrl({ ...day, address: null }), null);
});

test('calendar entries use Kigali time, and only the first day of a long course', () => {
  const file = calendarFile(day, 'Excel');
  assert.ok(file.includes('DTSTART:20270206T070000Z\r\nDTEND:20270206T153000Z'));
  assert.ok(file.includes('LOCATION:Office\\, 2nd floor\\, KG 1 Ave'));
  assert.ok(file.split('\r\n').every((line) => line.length <= 75));
  assert.ok(calendarFile({ ...day, start_time: null, end_time: null }, 'Excel')
    .includes('DTSTART;VALUE=DATE:20270206\r\nDTEND;VALUE=DATE:20270207'));
  const long = new URL(googleCalendarUrl({ ...day, end_date: '2027-02-27', end_time: null }, 'Excel')).searchParams;
  assert.equal(long.get('text'), 'Excel training (first day)');
  assert.equal(long.get('dates'), '20270206T070000Z/20270206T080000Z');
});

test('a shared link shows the training, or the plain page if anything fails', async () => {
  const html = await readFile(new URL('../../pages/training.html', import.meta.url), 'utf8');
  const realFetch = globalThis.fetch;
  const open = async (id, api) => {
    globalThis.fetch = api;
    try {
      const res = await preview(new Request(`https://example.org/pages/training?id=${id}`), {
        next: async () => new Response(html, { headers: { 'content-type': 'text/html', etag: 'x' } }),
      });
      return await res.text();
    } finally {
      globalThis.fetch = realFetch;
    }
  };

  const found = await open(day.id, async () => Response.json(day));
  const meta = (name) => found.match(new RegExp(`"${name}" content="([^"]*)"`))[1];
  assert.equal(meta('og:title'), 'Excel &lt;b&gt;: in-person training, 6 February 2027');
  assert.equal(meta('og:description'), 'Office, 2nd floor. Fee: US$ 35. See the details and reserve your seat.');
  assert.ok(meta('og:url').endsWith(`/pages/training?id=${day.id}`));
  assert.ok(!found.includes(DEFAULT_TITLE) && !found.includes(DEFAULT_DESCRIPTION));

  assert.equal(await open(day.id, async () => new Response('{}', { status: 404 })), html);
  assert.equal(await open(day.id, async () => { throw new Error('asleep'); }), html);
  assert.equal(await open('x', async () => assert.fail('not asked')), html);
});
