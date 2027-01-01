import { supabase } from '../config/supabaseClient.js';
import { todayInKigali } from './dates.js';

// Workshops along with how many applications hold a seat in each (every
// one that isn't cancelled) and how many people are waiting for one.
// Pass the rows through countSeats.
export const selectWithSeats = () => supabase
  .from('workshops')
  .select('*, enrolments(count), workshop_waitlist(count)')
  .neq('enrolments.status', 'cancelled');

export function countSeats({ enrolments, workshop_waitlist: waitlist, ...workshop }) {
  const taken = enrolments[0]?.count ?? 0;
  return {
    ...workshop,
    seats_taken: taken,
    waiting: waitlist[0]?.count ?? 0,
    // null = no limit
    seats_left: workshop.seats ? Math.max(workshop.seats - taken, 0) : null,
  };
}

export const isFull = (workshop) => workshop.seats_left === 0;

// What anyone may see: how many have applied or are waiting is the
// team's business, and seats_left is enough.
export function publicView({ seats_taken: _taken, waiting: _waiting, ...workshop }) {
  return workshop;
}

// Upcoming trainings, soonest first, including full ones.
export async function getUpcomingWorkshops({ courseSlug } = {}) {
  let query = selectWithSeats()
    .eq('status', 'upcoming')
    .gte('start_date', todayInKigali())
    .order('start_date', { ascending: true });
  if (courseSlug) query = query.eq('course_slug', courseSlug);

  const { data, error } = await query;
  if (error) throw error;
  return data.map((row) => publicView(countSeats(row)));
}

// The database refuses an application that would go over the limit (see
// check_workshop_seats in the migrations).
export const isFullError = (error) => error.message.includes('workshop_full');
