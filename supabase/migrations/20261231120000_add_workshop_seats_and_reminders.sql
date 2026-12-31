-- 1. A seat limit per training (empty = no limit), enforced here so two
--    people applying at the same moment can't both take the last seat.
-- 2. When each student was reminded of their training, so nobody is
--    emailed twice.
alter table public.workshops
  add column seats integer check (seats > 0);

alter table public.enrolments
  add column week_reminder_at timestamptz,
  add column day_reminder_at timestamptz;

create function public.check_workshop_seats()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  seat_limit integer;
begin
  -- Only when an application takes a seat it didn't already hold.
  if new.workshop_id is null or new.status = 'cancelled' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status <> 'cancelled'
     and old.workshop_id is not distinct from new.workshop_id then
    return new;
  end if;

  -- The lock makes applications for the same training wait their turn.
  select seats into seat_limit
    from public.workshops where id = new.workshop_id for update;

  if seat_limit is not null and (
    select count(*) from public.enrolments
      where workshop_id = new.workshop_id and status <> 'cancelled'
  ) >= seat_limit then
    raise exception 'workshop_full';
  end if;
  return new;
end;
$$;

create trigger enrolments_check_workshop_seats
  before insert or update of workshop_id, status on public.enrolments
  for each row execute function public.check_workshop_seats();
