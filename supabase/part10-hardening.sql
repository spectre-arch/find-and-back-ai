-- =====================================================================
-- Find and Back AI – Part 10: closing gaps found in the code review
-- ---------------------------------------------------------------------
-- Run this AFTER part9c-chat-sides.sql (SQL Editor > New query > Run).
-- Safe to run again.
--
-- 1. Photo uploads: before, a signed-in person could upload any number of
--    5 MB files with any name into reports/ (filling your storage, which
--    you pay for). Now a file must be named exactly reports/<id>.jpg like
--    the website does, and each person gets as many uploads a day as
--    reports (the reports_per_day setting).
-- 2. Chat: "Mark as returned" says the chat closes, but people could still
--    send messages. Now new messages are refused once either report is
--    no longer open. Earlier messages stay readable.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. Photo uploads
-- ---------------------------------------------------------------------
-- Counts the caller's own uploads in the last day. "security definer" so
-- it can count without the caller being allowed to list storage.
create or replace function public.my_uploads_today()
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::integer
  from storage.objects
  where bucket_id = 'report-photos'
    and owner_id = (select auth.uid())::text
    and created_at > now() - interval '1 day';
$$;
revoke execute on function public.my_uploads_today() from public, anon;
grant execute on function public.my_uploads_today() to authenticated;

drop policy if exists "Signed-in users upload report photos" on storage.objects;
create policy "Signed-in users upload report photos"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'report-photos'
    -- exactly reports/<uuid>.jpg (the website names photos after the report id)
    and name ~ '^reports/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$'
    and (select public.my_uploads_today()) < (select public.my_limit('reports_per_day'))
  );


-- ---------------------------------------------------------------------
-- 2. No new chat messages after the item is returned
-- ---------------------------------------------------------------------
create or replace function public.chat_is_open(p_match_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.in_confirmed_match(p_match_id)
     and not exists (
       select 1 from public.matches m
       join public.reports r on r.id in (m.lost_report_id, m.found_report_id)
       where m.id = p_match_id and r.status <> 'open');
$$;
revoke execute on function public.chat_is_open(uuid) from public, anon;
grant execute on function public.chat_is_open(uuid) to authenticated;

drop policy if exists "People in the match write in its chat" on public.messages;
create policy "People in the match write in its chat" on public.messages
  for insert to authenticated with check (
    sender_id = (select auth.uid())
    and public.chat_is_open(match_id)
    and (select count(*) from public.messages x
         where x.sender_id = (select auth.uid()) and x.created_at > now() - interval '10 minutes')
        < (select public.my_limit('messages_per_10min'))
  );
