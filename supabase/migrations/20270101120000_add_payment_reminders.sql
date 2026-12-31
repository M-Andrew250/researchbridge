-- When a place was confirmed, and when the student was reminded to pay:
-- once a few days after that, and once shortly before the training.
alter table public.enrolments
  add column confirmed_at timestamptz,
  add column payment_reminder_at timestamptz,
  add column last_payment_reminder_at timestamptz;

-- For places confirmed before this was recorded, the wait starts today.
update public.enrolments set confirmed_at = now() where status = 'confirmed';
