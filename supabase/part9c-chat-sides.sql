-- =====================================================================
-- Find and Back AI – Part 9c: which side wrote each chat message
-- ---------------------------------------------------------------------
-- Run this AFTER part9b-trusted.sql. Safe to run again.
--
-- Each message remembers whether it came from the owner (lost report)
-- or the finder (found report), so the chat can show the two sides
-- clearly. The database checks it: you can only write as your own side.
-- (When one account is on both sides, as in ALLOW_SELF_MATCH testing,
-- the website says which side it's writing as.)
-- =====================================================================

alter table public.messages
  add column if not exists sender_role text check (sender_role in ('owner', 'finder'));

create or replace function public.set_message_role()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare owns_lost boolean; owns_found boolean;
begin
  select l.user_id = new.sender_id, f.user_id = new.sender_id
    into owns_lost, owns_found
  from public.matches m
  join public.reports l on l.id = m.lost_report_id
  join public.reports f on f.id = m.found_report_id
  where m.id = new.match_id;

  if new.sender_role is null then
    -- Not given: work it out (only possible when you're on one side)
    if owns_lost and not owns_found then new.sender_role := 'owner';
    elsif owns_found and not owns_lost then new.sender_role := 'finder';
    else raise exception 'Please say whether you are writing as the owner or the finder.';
    end if;
  elsif (new.sender_role = 'owner' and not owns_lost) or (new.sender_role = 'finder' and not owns_found) then
    raise exception 'You can only write as your own side of the match.';
  end if;
  return new;
end;
$$;
revoke execute on function public.set_message_role() from public, anon, authenticated;

drop trigger if exists set_message_role on public.messages;
create trigger set_message_role before insert on public.messages
  for each row execute function public.set_message_role();

grant insert (match_id, body, sender_role) on public.messages to authenticated;
