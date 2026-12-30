import { supabase } from '../config/supabaseClient.js';

// A course is open for online enrolment once it has at least one
// lesson; until then the site offers a waitlist instead. Adding lessons
// in the admin panel is therefore all it takes to open a course.
export async function getOpenOnlineCourses() {
  const { data, error } = await supabase
    .from('course_modules')
    .select('course_slug, lessons!inner(id)');
  if (error) throw error;
  return [...new Set(data.map((m) => m.course_slug))];
}
