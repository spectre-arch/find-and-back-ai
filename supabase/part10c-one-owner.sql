-- =====================================================================
-- Find and Back AI – Part 10c: closing loopholes in claims and the counter
-- ---------------------------------------------------------------------
-- Run this AFTER part10b-reunited.sql (SQL Editor > New query > Run).
-- Safe to run again.
--
-- 1. One item, one owner. Before, a found item that matched several lost
--    reports could be claimed by all of them, and the finder could accept
--    more than one. Now, once a claim is accepted:
--      - neither item can be claimed or accepted again,
--      - every other open match for those two items is closed, and anyone
--        else who claimed that found item is told it went to its owner,
--      - the AI stops suggesting new matches for them.
-- 2. Accepting a claim now needs both reports to still be open (before, a
--    finder could close their report and still accept, leaving the owner
--    with a confirmed match but a chat that was already closed).
-- 3. The "Reunited" counter ignores reunions where the owner and the
--    finder are the same account (possible in the self-match test mode).
-- =====================================================================


-- ---------------------------------------------------------------------
-- Helper: is this report already in an accepted match?
-- ---------------------------------------------------------------------
create or replace function public.report_is_taken(p_report_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.matches m
    where m.status = 'confirmed'
      and p_report_id in (m.lost_report_id, m.found_report_id)
  );
$$;

revoke execute on function public.report_is_taken(uuid) from public, anon, authenticated;
grant execute on function public.report_is_taken(uuid) to service_role;


-- ---------------------------------------------------------------------
-- 1a. Claiming: refuse items that already went to someone
-- ---------------------------------------------------------------------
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
  if public.report_is_taken(f.id) then
    raise exception 'This item has already been confirmed as someone else''s.';
  end if;
  if public.report_is_taken(l.id) then
    raise exception 'You''ve already got a confirmed match for this item.';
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

revoke execute on function public.claim_match(uuid, text) from public, anon;
grant execute on function public.claim_match(uuid, text) to authenticated;


-- ---------------------------------------------------------------------
-- 1b + 2. Deciding: both reports open, one owner only, close the rest
-- ---------------------------------------------------------------------
create or replace function public.decide_claim(p_match_id uuid, p_accept boolean)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare m public.matches; l public.reports; f public.reports; c public.claims; o record;
begin
  select * into m from public.matches where id = p_match_id for update;
  if m.id is null then raise exception 'This match no longer exists.'; end if;
  select * into l from public.reports where id = m.lost_report_id;
  select * into f from public.reports where id = m.found_report_id;
  if f.user_id is distinct from auth.uid() then
    raise exception 'Only the person who found the item can decide.';
  end if;
  select * into c from public.claims where match_id = m.id and status = 'pending' for update;
  if c.id is null then raise exception 'There''s no claim waiting for this match.'; end if;

  if p_accept then
    if l.status <> 'open' or f.status <> 'open' then
      raise exception 'One of these reports is already closed, so this claim can''t be accepted.';
    end if;
    if public.report_is_taken(f.id) then
      raise exception 'You''ve already given this item to someone else.';
    end if;
    if public.report_is_taken(l.id) then
      raise exception 'This person has already got a confirmed match for their item.';
    end if;
  end if;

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

  if p_accept then
    -- Close every other open match for these two items.
    for o in
      select om.id, om.found_report_id
      from public.matches om
      where om.id <> m.id
        and om.status in ('suggested', 'claimed')
        and (om.lost_report_id = m.lost_report_id or om.found_report_id = m.found_report_id)
      for update
    loop
      -- Someone else claimed this same found item: tell them it went to its owner.
      if o.found_report_id = m.found_report_id then
        insert into public.notifications (user_id, kind, match_id, message)
        select cl.claimant_id, 'claim_rejected', o.id,
               format('The "%s" you claimed has been confirmed as someone else''s.', f.name)
        from public.claims cl
        where cl.match_id = o.id and cl.status = 'pending';
      end if;
      update public.claims set status = 'rejected', decided_at = now()
        where match_id = o.id and status = 'pending';
      update public.matches set status = 'dismissed', updated_at = now() where id = o.id;
    end loop;
  end if;

  return case when p_accept then 'confirmed' else 'rejected' end;
end;
$$;

revoke execute on function public.decide_claim(uuid, boolean) from public, anon;
grant execute on function public.decide_claim(uuid, boolean) to authenticated;


-- ---------------------------------------------------------------------
-- 1c. The AI stops suggesting matches for items that already went to someone
-- ---------------------------------------------------------------------
create or replace function public.match_candidates(p_report_id uuid, p_allow_self boolean default false,
                                                   p_max_gap_m double precision default 30000,
                                                   p_max_days integer default 60)
returns table(candidate_id uuid, lost_id uuid, found_id uuid, image_image double precision,
              losttext_image double precision, foundtext_image double precision,
              text_text double precision, gap_m double precision, days_after integer)
language sql
stable
set search_path = ''
as $$
  select
    o.id,
    l.id, f.id,
    1 - (l.image_embedding operator(extensions.<=>) f.image_embedding),
    1 - (l.text_embedding  operator(extensions.<=>) f.image_embedding),
    1 - (f.text_embedding  operator(extensions.<=>) l.image_embedding),
    1 - (l.text_embedding  operator(extensions.<=>) f.text_embedding),
    greatest(0, public.distance_m(l.lat, l.lng, f.lat, f.lng) - l.radius_m - f.radius_m),
    greatest(0, f.date_from - l.date_to)
  from public.reports me
  join public.reports o
    on o.type <> me.type
   and o.status = 'open'
   and o.embedded_at is not null
   and (p_allow_self or o.user_id <> me.user_id)
   and (o.category = me.category or 'Other' in (o.category, me.category))
   and not public.report_is_taken(o.id)
  join public.reports l on l.id = case when me.type = 'lost' then me.id else o.id end
  join public.reports f on f.id = case when me.type = 'lost' then o.id else me.id end
  where me.id = p_report_id
    and me.embedded_at is not null
    and not public.report_is_taken(me.id)
    and f.date_to >= l.date_from - 1
    and f.date_from <= l.date_to + p_max_days
    and public.distance_m(l.lat, l.lng, f.lat, f.lng)
        - l.radius_m - f.radius_m <= p_max_gap_m;
$$;

revoke execute on function public.match_candidates(uuid, boolean, double precision, integer) from public, anon, authenticated;
grant execute on function public.match_candidates(uuid, boolean, double precision, integer) to service_role;


-- ---------------------------------------------------------------------
-- 3. The counter ignores reunions with yourself
-- ---------------------------------------------------------------------
create or replace function public.reunited_count()
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(distinct m.lost_report_id)::integer
  from public.matches m
  join public.reports l on l.id = m.lost_report_id
  join public.reports f on f.id = m.found_report_id
  where m.status = 'confirmed'
    and l.status = 'returned'
    and l.user_id <> f.user_id;
$$;

revoke execute on function public.reunited_count() from public;
grant execute on function public.reunited_count() to anon, authenticated;
