-- Admin-editable course prices, in RWF per person, shown on the course
-- cards and pages. One row per course; an empty price isn't shown.
create table public.course_prices (
  course_slug text primary key,
  in_person_rwf integer check (in_person_rwf > 0),
  online_rwf integer check (online_rwf > 0),
  updated_at timestamptz not null default now()
);

alter table public.course_prices enable row level security;

create trigger course_prices_set_updated_at
  before update on public.course_prices
  for each row execute function public.set_updated_at();
