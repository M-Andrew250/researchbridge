// How a training's date, time and place are written in emails, and its
// calendar entry. js/main.js words them the same way on the website.

const date = (value, options) => new Date(value).toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' });
const longDate = (value) => date(value, { day: 'numeric', month: 'long', year: 'numeric' });

// "Saturday, 6 February 2027" or "6 February 2027 to 27 February 2027"
export function trainingDates({ start_date: start, end_date: end }) {
  if (end && end !== start) return `${longDate(start)} to ${longDate(end)}`;
  return date(start, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

// '14:30:00' → '2:30 PM'
function clock(time) {
  const [hours, minutes] = time.split(':').map(Number);
  return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`;
}

// '' while no time is set.
export function trainingTime({ start_time: start, end_time: end }) {
  if (!start) return '';
  return end ? `${clock(start)} to ${clock(end)}` : clock(start);
}

// Only with an address: a bare venue name could point anywhere.
export function mapUrl({ venue, address }) {
  if (!address) return null;
  return `https://www.google.com/maps/search/?${new URLSearchParams({ api: '1', query: `${venue}, ${address}` })}`;
}

// ── CALENDAR ──
// Only the first day is added: a course over several weeks isn't every day.

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const compact = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, ''); // 20270206T070000Z

function calendarEntry(training, courseName) {
  const { start_date: day, end_date: end, start_time: startTime, end_time: endTime, venue, address } = training;
  const isLong = end && end !== day;
  const at = (time) => Date.parse(`${day}T${time.slice(0, 5)}:00+02:00`); // Kigali, no summer time
  const entry = {
    title: `${courseName} training${isLong ? ' (first day)' : ''}`,
    place: [venue, address].filter(Boolean).join(', '),
    notes: [`In-person training with ResearchBridge Consulting.`, isLong && `It runs ${trainingDates(training)}.`]
      .filter(Boolean).join(' '),
  };
  if (!startTime) {
    const midnight = Date.parse(day);
    return { ...entry, allDay: true, start: compact(midnight).slice(0, 8), end: compact(midnight + DAY_MS).slice(0, 8) };
  }
  // An hour when nobody has said how long it lasts.
  return { ...entry, start: compact(at(startTime)), end: compact(endTime ? at(endTime) : at(startTime) + HOUR_MS) };
}

export function googleCalendarUrl(training, courseName) {
  const { title, place, notes, start, end } = calendarEntry(training, courseName);
  return `https://calendar.google.com/calendar/render?${new URLSearchParams({
    action: 'TEMPLATE', text: title, dates: `${start}/${end}`, location: place, details: notes,
  })}`;
}

// An .ics file, for iPhones and Outlook.
export function calendarFile(training, courseName) {
  const { title, place, notes, start, end, allDay } = calendarEntry(training, courseName);
  const text = (value) => value.replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');
  const type = allDay ? ';VALUE=DATE' : '';
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ResearchBridge Consulting//Training//EN',
    'BEGIN:VEVENT',
    `UID:${training.id}@researchbridgeconsulting.com`,
    `DTSTAMP:${compact(Date.parse(training.updated_at))}`,
    `DTSTART${type}:${start}`, `DTEND${type}:${end}`,
    `SUMMARY:${text(title)}`, `LOCATION:${text(place)}`, `DESCRIPTION:${text(notes)}`,
    'END:VEVENT', 'END:VCALENDAR', '',
  ]
    // Lines over 75 bytes must be split; 35 characters is always fewer.
    .map((line) => (line.length > 70 ? line.match(/.{1,35}/gsu).join('\r\n ') : line))
    .join('\r\n');
}
