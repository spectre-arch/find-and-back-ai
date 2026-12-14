-- =====================================================================
-- Find and Back AI – Part 9: claiming, notifications, privacy previews
-- ---------------------------------------------------------------------
-- Run this AFTER part8-matching.sql (SQL Editor > New query > Run).
-- Safe to run again.
--
--   claims          the owner's "this is mine" + their proof answer
--   messages        a private chat between owner and finder, opened only
--                   once the finder accepts the claim (emails stay hidden)
--   notifications   messages for the bell in the top bar
--   preview_path    a pixelated copy of each photo (made by the AI service)
--
-- Functions the website calls (all check who is calling):
--   claim_match(match, proof)    owner of the lost report claims a match
--   dismiss_match(match)         either side: "not mine" / "not a match"
--   decide_claim(match, yes/no)  finder accepts or rejects the claim
--   mark_returned(match)         either side: item handed back, chat closes
--   my_matches()                 your matches; the other person's display
--                                name and full photo only once accepted
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. New pieces of data
-- ---------------------------------------------------------------------
alter table public.reports add column if not exists preview_path text;   -- written by the AI service only

create table if not exists public.claims (
  id          uuid primary key default gen_random_uuid(),
  match_id    uuid not null unique references public.matches (id) on delete cascade,
  claimant_id uuid not null references auth.users (id) on delete cascade,
  proof       text not null check (char_length(btrim(proof)) between 10 and 500),
  status      text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at  timestamptz not null default now(),
  decided_at  timestamptz
);
create index if not exists claims_claimant_idx on public.claims (claimant_id, created_at);

create table if not exists public.notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  kind       text not null check (kind in ('new_match', 'claim_received', 'claim_approved', 'claim_rejected',
                                           'new_message', 'item_returned')),
  match_id   uuid references public.matches (id) on delete cascade,
  message    text not null,
  read_at    timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);

-- ---------------------------------------------------------------------
-- 1b. The chat
-- ---------------------------------------------------------------------
create table if not exists public.messages (
  id         uuid primary key default gen_random_uuid(),
  match_id   uuid not null references public.matches (id) on delete cascade,
  sender_id  uuid not null default auth.uid() references auth.users (id) on delete cascade,
  body       text not null check (char_length(btrim(body)) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists messages_match_idx on public.messages (match_id, created_at);

-- Is the signed-in person one of the two people in this ACCEPTED match?
create or replace function public.in_confirmed_match(p_match_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.matches m
    join public.reports r on r.id in (m.lost_report_id, m.found_report_id)
    where m.id = p_match_id and m.status = 'confirmed' and r.user_id = auth.uid()
  );
$$;
revoke execute on function public.in_confirmed_match(uuid) from public, anon;
grant execute on function public.in_confirmed_match(uuid) to authenticated;

alter table public.messages enable row level security;
revoke all on public.messages from anon, authenticated;
grant select on public.messages to authenticated;
grant insert (match_id, body) on public.messages to authenticated;   -- sender is filled in automatically

drop policy if exists "People in the match read its chat" on public.messages;
drop policy if exists "People in the match write in its chat" on public.messages;
create policy "People in the match read its chat" on public.messages
  for select to authenticated using (public.in_confirmed_match(match_id));
create policy "People in the match write in its chat" on public.messages
  for insert to authenticated with check (
    sender_id = (select auth.uid())
    and public.in_confirmed_match(match_id)
    -- slow down spam: at most 30 messages in 10 minutes
    and (select count(*) from public.messages x
         where x.sender_id = (select auth.uid()) and x.created_at > now() - interval '10 minutes') < 30
  );

-- Tell the other person about new messages (one unread bell item per chat)
create or replace function public.notify_new_message()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare r record;
begin
  for r in
    select rep.user_id, rep.name
    from public.matches m
    join public.reports rep on rep.id in (m.lost_report_id, m.found_report_id)
    where m.id = new.match_id and rep.user_id <> new.sender_id
  loop
    if not exists (select 1 from public.notifications n
                   where n.user_id = r.user_id and n.match_id = new.match_id
                     and n.kind = 'new_message' and n.read_at is null) then
      insert into public.notifications (user_id, kind, match_id, message)
      values (r.user_id, 'new_message', new.match_id, format('New message about the "%s".', r.name));
    end if;
  end loop;
  return new;
end;
$$;
revoke execute on function public.notify_new_message() from public, anon, authenticated;
drop trigger if exists on_message_created on public.messages;
create trigger on_message_created after insert on public.messages
  for each row execute function public.notify_new_message();

-- Send new messages to open chats instantly (Supabase Realtime).
-- Realtime follows the read rule above, so only the two people get them.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'messages') then
    alter publication supabase_realtime add table public.messages;
  end if;
end $$;

-- Claims: only through the functions below
alter table public.claims enable row level security;
revoke all on public.claims from anon, authenticated;

-- Notifications: you can read yours and mark them as read, nothing else
alter table public.notifications enable row level security;
revoke all on public.notifications from anon, authenticated;
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
drop policy if exists "Users see their notifications" on public.notifications;
drop policy if exists "Users mark their notifications read" on public.notifications;
create policy "Users see their notifications" on public.notifications
  for select to authenticated using (user_id = (select auth.uid()));
create policy "Users mark their notifications read" on public.notifications
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));


-- ---------------------------------------------------------------------
-- 2. A notification for both people when a new match is found
-- ---------------------------------------------------------------------
create or replace function public.notify_new_match()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare l public.reports; f public.reports;
begin
  select * into l from public.reports where id = new.lost_report_id;
  select * into f from public.reports where id = new.found_report_id;
  insert into public.notifications (user_id, kind, match_id, message) values
    (l.user_id, 'new_match', new.id,
     format('Possible match for your lost "%s": someone found a "%s" (%s%%).', l.name, f.name, round(new.score * 100))),
    (f.user_id, 'new_match', new.id,
     format('The "%s" you found may belong to someone who lost a "%s" (%s%%).', f.name, l.name, round(new.score * 100)));
  return new;
end;
$$;
revoke execute on function public.notify_new_match() from public, anon, authenticated;

drop trigger if exists on_match_created on public.matches;
create trigger on_match_created after insert on public.matches
  for each row execute function public.notify_new_match();


-- ---------------------------------------------------------------------
-- 3. Claiming a match (owner of the lost report)
-- ---------------------------------------------------------------------
create or replace function public.claim_match(p_match_id uuid, p_proof text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare m public.matches; l public.reports; f public.reports;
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
  if (select count(*) from public.claims where claimant_id = auth.uid()
        and created_at > now() - interval '1 day') >= 5 then
    raise exception 'You''ve made 5 claims today. Please try again tomorrow.';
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
-- 4. "Not mine" / "Not a match" (either side, before any claim)
-- ---------------------------------------------------------------------
create or replace function public.dismiss_match(p_match_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare m public.matches;
begin
  select * into m from public.matches where id = p_match_id for update;
  if m.id is null or not exists (
       select 1 from public.reports r
       where r.id in (m.lost_report_id, m.found_report_id) and r.user_id = auth.uid()) then
    raise exception 'This match isn''t yours.';
  end if;
  if m.status <> 'suggested' then
    raise exception 'This match has already been claimed.';
  end if;
  update public.matches set status = 'dismissed', updated_at = now() where id = m.id;
  return 'dismissed';
end;
$$;


-- ---------------------------------------------------------------------
-- 5. The finder accepts or rejects a claim
-- ---------------------------------------------------------------------
create or replace function public.decide_claim(p_match_id uuid, p_accept boolean)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare m public.matches; f public.reports; c public.claims;
begin
  select * into m from public.matches where id = p_match_id for update;
  if m.id is null then raise exception 'This match no longer exists.'; end if;
  select * into f from public.reports where id = m.found_report_id;
  if f.user_id is distinct from auth.uid() then
    raise exception 'Only the person who found the item can decide.';
  end if;
  select * into c from public.claims where match_id = m.id and status = 'pending' for update;
  if c.id is null then raise exception 'There''s no claim waiting for this match.'; end if;

  update public.claims set status = case when p_accept then 'approved' else 'rejected' end,
                           decided_at = now() where id = c.id;
  update public.matches set status = case when p_accept then 'confirmed' else 'dismissed' end,
                            updated_at = now() where id = m.id;
  insert into public.notifications (user_id, kind, match_id, message) values
    (c.claimant_id,
     case when p_accept then 'claim_approved' else 'claim_rejected' end,
     m.id,
     case when p_accept
       then format('The finder confirmed the "%s" is yours! You can now chat with them to arrange a meet-up.', f.name)
       else format('The finder didn''t think the "%s" matches your description.', f.name) end);
  return case when p_accept then 'confirmed' else 'rejected' end;
end;
$$;

-- ---------------------------------------------------------------------
-- 5b. "We met, I got it back" (either person, after acceptance)
-- ---------------------------------------------------------------------
create or replace function public.mark_returned(p_match_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare m public.matches; r record;
begin
  select * into m from public.matches where id = p_match_id for update;
  if m.id is null or not public.in_confirmed_match(m.id) then
    raise exception 'Only the two people in an accepted match can do this.';
  end if;
  update public.reports set status = 'returned' where id in (m.lost_report_id, m.found_report_id);
  for r in select user_id, name from public.reports
           where id in (m.lost_report_id, m.found_report_id) and user_id <> auth.uid() loop
    insert into public.notifications (user_id, kind, match_id, message)
    values (r.user_id, 'item_returned', m.id, format('The "%s" was marked as returned. Thanks for using Find and Back!', r.name));
  end loop;
  return 'returned';
end;
$$;
revoke execute on function public.mark_returned(uuid) from public, anon;
grant execute on function public.mark_returned(uuid) to authenticated;

revoke execute on function public.claim_match(uuid, text) from public, anon;
revoke execute on function public.dismiss_match(uuid) from public, anon;
revoke execute on function public.decide_claim(uuid, boolean) from public, anon;
grant execute on function public.claim_match(uuid, text) to authenticated;
grant execute on function public.dismiss_match(uuid) to authenticated;
grant execute on function public.decide_claim(uuid, boolean) to authenticated;


-- ---------------------------------------------------------------------
-- 6. my_matches(), now with roles, claims and contact details
-- ---------------------------------------------------------------------
-- Before a claim is accepted: other person's photo = pixelated preview and
-- no name. After: full photo, their display name, and the chat. Their
-- email is never shown: people talk through the chat.
drop function if exists public.my_matches();
create function public.my_matches()
returns table (
  match_id          uuid,
  my_report_id      uuid,
  my_role           text,     -- 'owner' (my lost report) or 'finder' (my found report)
  score             real,
  status            text,     -- suggested / claimed / confirmed
  other_type        text,
  other_name        text,
  other_category    text,
  other_description text,
  other_date_from   date,
  other_date_to     date,
  other_place       text,
  distance_km       numeric,
  other_photo_path  text,     -- preview until confirmed, then the real photo
  photo_is_preview  boolean,
  claim_status      text,     -- pending / approved / rejected (or null)
  claim_proof       text,     -- the owner's answer (shown to the finder and the owner)
  my_secret         text,     -- finder only: their own private detail, to compare
  contact_name      text,     -- the other person's display name, only once confirmed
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


-- ---------------------------------------------------------------------
-- 7. Which photos of OTHER people's reports you may see
-- ---------------------------------------------------------------------
--   preview  -> if that report is matched with one of yours
--   full     -> only once the match is confirmed
create or replace function public.can_view_report_photo(p_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.reports other
    join public.matches m on other.id in (m.lost_report_id, m.found_report_id)
    join public.reports mine on mine.id in (m.lost_report_id, m.found_report_id) and mine.id <> other.id
    where mine.user_id = auth.uid()
      and m.status <> 'dismissed'
      and (other.preview_path = p_path
           or (other.photo_path = p_path and m.status = 'confirmed'))
  );
$$;
