-- =====================================================================
-- Find and Back AI – Part 10b: "Reunited" counter on the home page
-- ---------------------------------------------------------------------
-- Run this AFTER part10-hardening.sql. Safe to run again.
--
-- Returns ONE number: how many lost items have been handed back to their
-- owners through the site (an accepted match whose lost report was then
-- marked "returned"). Anyone, even signed-out visitors, can call it, but
-- it only ever gives the total: no names, items, places or people.
-- =====================================================================

create or replace function public.reunited_count()
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(distinct m.lost_report_id)::integer
  from public.matches m
  join public.reports r on r.id = m.lost_report_id
  where m.status = 'confirmed'
    and r.status = 'returned';
$$;

revoke execute on function public.reunited_count() from public;
grant execute on function public.reunited_count() to anon, authenticated;
