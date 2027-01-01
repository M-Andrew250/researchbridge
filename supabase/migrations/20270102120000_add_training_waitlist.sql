-- People waiting for a seat in a full training. notified_at is when they
-- were told a seat opened; it is emptied when the training fills up
-- again, so they are told about the next one too.
create table public.workshop_waitlist (
  id uuid primary key default gen_random_uuid(),
  workshop_id uuid not null references public.workshops (id) on delete cascade,
  first_name text not null,
  last_name text not null,
  email text not null check (email = lower(email)),
  created_at timestamptz not null default now(),
  notified_at timestamptz,
  unique (workshop_id, email)
);

alter table public.workshop_waitlist enable row level security;

grant select, insert, update, delete on public.workshop_waitlist to service_role;
