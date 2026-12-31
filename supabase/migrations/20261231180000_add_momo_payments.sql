-- 1. Where students pay by MTN MoMo and the exchange rate used to turn
--    US dollar prices into francs. One row; set in the admin panel.
create table public.payment_settings (
  id integer primary key default 1 check (id = 1),
  momo_code text,
  momo_name text,
  rwf_per_usd integer check (rwf_per_usd > 0),
  updated_at timestamptz not null default now()
);

insert into public.payment_settings (id) values (1);

alter table public.payment_settings enable row level security;

grant select, insert, update, delete on public.payment_settings to service_role;

create trigger payment_settings_set_updated_at
  before update on public.payment_settings
  for each row execute function public.set_updated_at();

-- 2. The transaction ID a student gives after paying, the amount per
--    person they were asked for, and when the team confirmed the money
--    arrived (empty = not paid).
alter table public.enrolments
  add column payment_reference text,
  add column payment_amount_rwf integer check (payment_amount_rwf > 0),
  add column payment_submitted_at timestamptz,
  add column paid_at timestamptz;
