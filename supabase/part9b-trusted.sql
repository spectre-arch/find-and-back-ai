-- =====================================================================
-- Find and Back AI – Part 9b: adjustable limits and trusted accounts
-- ---------------------------------------------------------------------
-- Run this AFTER part9-claims.sql (SQL Editor > New query > Run).
-- Safe to run again.
--
-- 1. app_settings: the anti-spam limits, editable in the Supabase
--    dashboard (Table Editor > app_settings) without changing code.
-- 2. Trusted accounts: tick profiles.is_trusted for an organisation such
--    as a campus security desk, and give it a trusted_label. Trusted
--    accounts get the "trusted_" limits, and people matched with them see
--    "Verified: <label>". Nobody can mark themselves as trusted: the
--    website may only change display_name and show_photo.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. The settings table
-- ---------------------------------------------------------------------
create table if not exists public.app_settings (
  key         text primary key,
  value       integer not null check (value >= 0),
  description text
);

insert into public.app_settings (key, value, description) values
  ('reports_per_day',            10,  'Reports one person may add in 24 hours'),
  ('claims_per_day',             5,   'Claims ("this is mine") one person may make in 24 hours'),
  ('messages_per_10min',         30,  'Chat messages one person may send in 10 minutes'),
  ('trusted_reports_per_day',    500, 'Same, for trusted accounts (e.g. a security desk)'),
  ('trusted_claims_per_day',     100, 'Same, for trusted accounts'),
  ('trusted_messages_per_10min', 300, 'Same, for trusted accounts')
on conflict (key) do nothing;     -- keeps any numbers you've already changed

-- Only the dashboard (and the functions below) can read or change it
alter table public.app_settings enable row level security;
revoke all on public.app_settings from anon, authenticated;


-- ---------------------------------------------------------------------
-- 2. Trusted accounts
-- ---------------------------------------------------------------------
alter table public.profiles
  add column if not exists is_trusted    boolean not null default false,
  add column if not exists trusted_label text check (trusted_label is null or char_length(trusted_label) between 2 and 60);
-- The website's update permission stays limited to (display_name, show_photo),
-- so people can't tick is_trusted themselves.


-- ---------------------------------------------------------------------
-- 3. "What's my limit for X?"
-- ---------------------------------------------------------------------
create or replace function public.my_limit(p_key text)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select s.value from public.app_settings s
      where s.key = case when coalesce((select p.is_trusted from public.profiles p where p.id = auth.uid()), false)
                         then 'trusted_' || p_key else p_key end),
    (select s.value from public.app_settings s where s.key = p_key),
    0);
$$;
revoke execute on function public.my_limit(text) from public, anon;
grant execute on function public.my_limit(text) to authenticated;


-- ---------------------------------------------------------------------
-- 4. Use the settings in the existing rules
-- ---------------------------------------------------------------------
-- Reports (was a fixed 10)
drop policy if exists "Signed-in users add their own reports" on public.reports;
create policy "Signed-in users add their own reports"
  on public.reports for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and status = 'open'
    and (select public.my_reports_today()) < (select public.my_limit('reports_per_day'))
  );

-- Chat messages (was a fixed 30 per 10 minutes)
drop policy if exists "People in the match write in its chat" on public.messages;
create policy "People in the match write in its chat" on public.messages
  for insert to authenticated with check (
    sender_id = (select auth.uid())
    and public.in_confirmed_match(match_id)
    and (select count(*) from public.messages x
         where x.sender_id = (select auth.uid()) and x.created_at > now() - interval '10 minutes')
        < (select public.my_limit('messages_per_10min'))
  );

-- Claims (was a fixed 5)
create or replace function public.claim_match(p_match_id uuid, p_proof text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare m public.matches; l public.reports; f public.reports; lim integer;
begin
  select * into m from public.matches where id = p_match_id for update;
  if m.id is null then raise exception 'This match no longer exists.'; end if;
  select * into l from public.reports where id = m.lost_report_id;
  select * into f from public.reports where id = m.found_report_id;
  if l.user_id is distinct from auth.uid() then
    raise exception 'Only the person who lost the item can claim it.';
  end if;
  if m.status <> 'suggested' or l.status <> 'open' or f.status <> 'open' then
    raise exception 'This match can''t be claimed any more.';
  end if;
  if char_length(btrim(coalesce(p_proof, ''))) not between 10 and 500 then
    raise exception 'Please describe something only the owner would know (10 to 500 characters).';
  end if;
  lim := public.my_limit('claims_per_day');
  if (select count(*) from public.claims where claimant_id = auth.uid()
        and created_at > now() - interval '1 day') >= lim then
    raise exception 'You''ve reached today''s limit of % claims. Please try again tomorrow.', lim;
  end if;
  insert into public.claims (match_id, claimant_id, proof) values (m.id, auth.uid(), btrim(p_proof));
  update public.matches set status = 'claimed', updated_at = now() where id = m.id;
  insert into public.notifications (user_id, kind, match_id, message) values
    (f.user_id, 'claim_received', m.id,
     format('Someone says the "%s" you found is theirs. Check their answer.', f.name));
  return 'claimed';
end;
$$;


-- ---------------------------------------------------------------------
-- 5. my_matches(): also say when the other side is a verified account
-- ---------------------------------------------------------------------
drop function if exists public.my_matches();
create function public.my_matches()
returns table (
  match_id          uuid,
  my_report_id      uuid,
  my_role           text,
  score             real,
  status            text,
  other_type        text,
  other_name        text,
  other_category    text,
  other_description text,
  other_date_from   date,
  other_date_to     date,
  other_place       text,
  distance_km       numeric,
  other_photo_path  text,
  photo_is_preview  boolean,
  claim_status      text,
  claim_proof       text,
  my_secret         text,
  contact_name      text,
  other_verified    text,     -- e.g. 'Campus Security Desk' if the other account is trusted
  created_at        timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    m.id,
    mine.id,
    case when mine.type = 'lost' then 'owner' else 'finder' end,
    m.score,
    m.status,
    other.type, other.name, other.category, other.description,
    other.date_from, other.date_to,
    other.place,
    round((public.distance_m(mine.lat, mine.lng, other.lat, other.lng) / 1000)::numeric, 1),
    case when m.status = 'confirmed' then other.photo_path else other.preview_path end,
    m.status <> 'confirmed',
    c.status,
    c.proof,
    case when mine.type = 'found' then mine.secret end,
    case when m.status = 'confirmed' then coalesce(p.display_name, 'The other person') end,
    case when p.is_trusted then coalesce(p.trusted_label, 'Verified organisation') end,
    m.created_at
  from public.matches m
  join public.reports mine  on mine.id in (m.lost_report_id, m.found_report_id)
  join public.reports other on other.id in (m.lost_report_id, m.found_report_id) and other.id <> mine.id
  left join public.claims c on c.match_id = m.id
  left join public.profiles p on p.id = other.user_id
  where mine.user_id = auth.uid()
    and m.status <> 'dismissed'
    and mine.status = 'open' and other.status = 'open'
  order by (m.status = 'confirmed') desc, (m.status = 'claimed') desc, m.score desc;
$$;
revoke execute on function public.my_matches() from public, anon;
grant execute on function public.my_matches() to authenticated;
