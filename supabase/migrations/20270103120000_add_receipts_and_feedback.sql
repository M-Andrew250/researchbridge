-- 1. Receipts. What the team received (which for a group differs from the
--    fee per person), and a number given the first time an enrolment is
--    marked as paid. The number is kept if that is undone and redone.
alter table public.enrolments
  add column paid_amount_rwf integer check (paid_amount_rwf > 0),
  add column receipt_number integer unique;

create sequence public.receipt_numbers start 1001;
grant usage on sequence public.receipt_numbers to service_role;

create function public.set_receipt_number() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.receipt_number := nextval('public.receipt_numbers');
  return new;
end;
$$;

create trigger enrolments_set_receipt_number
  before update on public.enrolments
  for each row when (new.paid_at is not null and new.receipt_number is null)
  execute function public.set_receipt_number();

-- 2. Feedback after a training, at most once per enrolment. It can only be
--    shown on the website if the person allowed it.
create table public.training_feedback (
  id uuid primary key default gen_random_uuid(),
  enrolment_id uuid not null unique references public.enrolments (id) on delete cascade,
  rating smallint not null check (rating between 1 and 5),
  liked text check (length(liked) <= 1000),
  improve text check (length(improve) <= 1000),
  may_publish boolean not null default false,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  check (published_at is null or (may_publish and liked is not null))
);

alter table public.training_feedback enable row level security;

grant select, insert, update, delete on public.training_feedback to service_role;

-- When they were asked for it.
alter table public.enrolments add column feedback_requested_at timestamptz;
