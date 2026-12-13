-- =====================================================================
-- Find and Back AI – Part 5: user accounts (Google sign-in)
-- ---------------------------------------------------------------------
-- Run this AFTER setup.sql (Dashboard > SQL Editor > New query > Run).
-- Safe to run again.
--
-- What changes:
--   - Every report now belongs to the signed-in person who made it.
--   - Only signed-in people can add reports and photos (no more
--     anonymous spam), at most 10 reports per person per day.
--   - People can see their OWN reports and photos, and close their own
--     reports. Nobody can see anyone else's.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. Link each report to its owner
-- ---------------------------------------------------------------------
-- auth.uid() is the id of whoever is signed in. As the default, it fills
-- itself in, so the website never has to send (or fake) it.
alter table public.reports
  add column if not exists user_id uuid not null default auth.uid()
  references auth.users (id) on delete cascade;   -- deleting an account deletes its reports

create index if not exists reports_user_idx on public.reports (user_id, created_at desc);


-- ---------------------------------------------------------------------
-- 2. Counting today's reports (for the daily limit)
-- ---------------------------------------------------------------------
-- Runs with the caller's own permissions ("security invoker"), so it can
-- only ever count the caller's own reports.
create or replace function public.my_reports_today()
returns integer
language sql
stable
security invoker
set search_path = ''
as $$
  select count(*)::integer
  from public.reports
  where user_id = auth.uid()
    and created_at > now() - interval '1 day';
$$;

revoke execute on function public.my_reports_today() from public, anon;
grant execute on function public.my_reports_today() to authenticated;


-- ---------------------------------------------------------------------
-- 3. Who may do what with reports
-- ---------------------------------------------------------------------
-- Start from nothing, then give back exactly what's needed
revoke all on public.reports from anon, authenticated;
grant insert on public.reports to authenticated;
grant select (id, type, name, category, description, secret, date_from, date_to,
              contact_email, lat, lng, radius_m, place, photo_path, status, created_at, user_id)
  on public.reports to authenticated;
grant update (status) on public.reports to authenticated;   -- only the status can be changed

drop policy if exists "Anyone can submit a report" on public.reports;
drop policy if exists "Signed-in users add their own reports" on public.reports;
drop policy if exists "Users see their own reports" on public.reports;
drop policy if exists "Users close their own reports" on public.reports;

create policy "Signed-in users add their own reports"
  on public.reports for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and status = 'open'
    and (select public.my_reports_today()) < 10
  );

create policy "Users see their own reports"
  on public.reports for select
  to authenticated
  using (user_id = (select auth.uid()));

create policy "Users close their own reports"
  on public.reports for update
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and status in ('closed', 'returned'));


-- ---------------------------------------------------------------------
-- 4. Photos: only signed-in uploads, and you can view only your own
-- ---------------------------------------------------------------------
-- Supabase records who uploaded each file in storage.objects.owner_id
drop policy if exists "Anyone can upload a report photo" on storage.objects;
drop policy if exists "Signed-in users upload report photos" on storage.objects;
drop policy if exists "Users view their own report photos" on storage.objects;

create policy "Signed-in users upload report photos"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'report-photos'
    and (storage.foldername(name))[1] = 'reports'
    and storage.extension(name) = 'jpg'
  );

create policy "Users view their own report photos"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'report-photos' and owner_id = (select auth.uid())::text);
