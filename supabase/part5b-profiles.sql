-- =====================================================================
-- Find and Back AI – Part 5b: profiles (display name + photo choice)
-- ---------------------------------------------------------------------
-- Run this AFTER part5-accounts.sql (SQL Editor > New query > Run).
-- Safe to run again.
--
-- Each account gets one profile:
--   display_name  the name shown on the site (2-40 characters)
--   show_photo    show the Google profile photo, or just an initial
-- A profile is created automatically at first sign-in, using the
-- Google name. People can read and change only their OWN profile.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (
                 char_length(btrim(display_name)) between 2 and 40
                 and display_name = btrim(display_name)          -- no spaces at the ends
                 and display_name !~ '[[:cntrl:]<>]'),            -- no hidden characters or < >
  show_photo   boolean not null default true,
  created_at   timestamptz not null default now()
);


-- ---------------------------------------------------------------------
-- 2. Make a profile automatically when someone signs in the first time
-- ---------------------------------------------------------------------
-- Picks the Google name, cleans it up and fits it into the 2-40 limit.
create or replace function public.default_display_name(meta jsonb, email text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when char_length(n) >= 2 then n
    else 'Friend'
  end
  from (
    select left(btrim(regexp_replace(
             coalesce(meta->>'full_name', meta->>'name', split_part(email, '@', 1), ''),
             '[[:cntrl:]<>]', '', 'g')), 40) as n
  ) cleaned;
$$;

-- Runs inside the sign-in system, so it needs extra rights ("security
-- definer"). Nobody can call it directly (see the revokes below).
create or replace function public.create_profile_for_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, public.default_display_name(new.raw_user_meta_data, new.email))
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke execute on function public.create_profile_for_new_user() from public, anon, authenticated;
revoke execute on function public.default_display_name(jsonb, text) from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.create_profile_for_new_user();

-- People who signed up before this existed get a profile now
insert into public.profiles (id, display_name)
select u.id, public.default_display_name(u.raw_user_meta_data, u.email)
from auth.users u
on conflict (id) do nothing;


-- ---------------------------------------------------------------------
-- 3. Who may do what
-- ---------------------------------------------------------------------
alter table public.profiles enable row level security;

revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (display_name, show_photo) on public.profiles to authenticated;   -- not the id

drop policy if exists "Users see their own profile" on public.profiles;
drop policy if exists "Users edit their own profile" on public.profiles;

create policy "Users see their own profile"
  on public.profiles for select
  to authenticated
  using (id = (select auth.uid()));

create policy "Users edit their own profile"
  on public.profiles for update
  to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));
