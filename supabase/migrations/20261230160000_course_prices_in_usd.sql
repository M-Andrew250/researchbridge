-- Course prices are now set in whole US dollars. The RWF columns are no
-- longer used; they stay so the site keeps working until it is updated.
alter table public.course_prices
  add column in_person_usd integer check (in_person_usd > 0),
  add column online_usd integer check (online_usd > 0);
