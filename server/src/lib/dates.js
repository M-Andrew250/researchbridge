// Today's date in Kigali as YYYY-MM-DD, to compare with date columns
// such as workshops.start_date.
export const todayInKigali = () => dateInKigali(0);

// The same, a number of days from now.
export function dateInKigali(daysAhead) {
  return new Date(Date.now() + daysAhead * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Africa/Kigali' });
}
