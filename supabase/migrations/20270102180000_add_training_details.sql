-- When and where a training takes place, and what it covers. All
-- optional; times are Kigali time.
alter table public.workshops
  add column end_date date,
  add column start_time time,
  add column end_time time,
  add column address text,
  add column details text,
  add constraint workshops_end_date_check check (end_date >= start_date),
  add constraint workshops_end_time_check check (end_time is null or (start_time is not null and end_time > start_time));
