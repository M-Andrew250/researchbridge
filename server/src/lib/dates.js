// Today's date in Kigali as YYYY-MM-DD, to compare with date columns
// such as workshops.start_date.
export function todayInKigali() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Kigali' });
}
