-- =====================================================================
-- Find and Back AI – Part 8: matching lost and found reports
-- ---------------------------------------------------------------------
-- Run this AFTER part7-embeddings.sql (SQL Editor > New query > Run).
-- Safe to run again.
--
--   matches                  one row per (lost report, found report) pair
--                            the AI thinks might be the same item
--   match_candidates(...)    used by the AI service: finds plausible
--                            pairs and measures how alike they look
--   my_matches()             used by the website: your matches, showing
--                            only safe details about the other report
--   can_view_report_photo()  lets you see the photo of a report that was
--                            matched with one of yours
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. Distance between two map points, in metres ("haversine" formula)
-- ---------------------------------------------------------------------
create or replace function public.distance_m(lat1 float8, lng1 float8, lat2 float8, lng2 float8)
returns float8
language sql
immutable
set search_path = ''
as $$
  select 2 * 6371000 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)
  ));
$$;


-- ---------------------------------------------------------------------
-- 2. The matches table
-- ---------------------------------------------------------------------
create table if not exists public.matches (
  id              uuid primary key default gen_random_uuid(),
  lost_report_id  uuid not null references public.reports (id) on delete cascade,
  found_report_id uuid not null references public.reports (id) on delete cascade,
  score           real not null check (score between 0 and 1),   -- overall 0-1
  appearance      real,          -- how alike they look (0-1)
  place           real,          -- how close they are (0-1)
  timing          real,          -- how well the dates fit (0-1)
  details         jsonb,         -- the raw numbers, for tuning
  status          text not null default 'suggested'
                  check (status in ('suggested', 'dismissed', 'claimed', 'confirmed')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (lost_report_id, found_report_id)
);

create index if not exists matches_found_idx on public.matches (found_report_id);

-- Nobody reads or writes this table directly from the website: the AI
-- service (secret key) writes it, people read it through my_matches().
alter table public.matches enable row level security;
revoke all on public.matches from anon, authenticated;


-- ---------------------------------------------------------------------
-- 3. Finding candidates (AI service only)
-- ---------------------------------------------------------------------
-- For one report, returns open reports of the opposite type that could
-- plausibly be the same item, with "how alike" numbers from pgvector.
-- (<=> is pgvector's cosine distance, so 1 - (a <=> b) is similarity.)
create or replace function public.match_candidates(
  p_report_id uuid,
  p_allow_self boolean default false,   -- true only for testing with one account
  p_max_gap_m float8 default 30000,     -- max distance between the areas, metres
  p_max_days integer default 60         -- found at most this many days after lost
)
returns table (
  candidate_id    uuid,
  lost_id         uuid,
  found_id        uuid,
  image_image     float8,   -- lost photo vs found photo
  losttext_image  float8,   -- lost description vs found photo
  foundtext_image float8,   -- found description vs lost photo
  text_text       float8,   -- lost description vs found description
  gap_m           float8,   -- distance between the two areas (0 = overlapping)
  days_after      integer   -- days between the end of "lost between" and the found date
)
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
  -- l = the lost report of the pair, f = the found report
  join public.reports l on l.id = case when me.type = 'lost' then me.id else o.id end
  join public.reports f on f.id = case when me.type = 'lost' then o.id else me.id end
  where me.id = p_report_id
    and me.embedded_at is not null
    and f.date_to >= l.date_from - 1                                   -- not found before it was lost
    and f.date_from <= l.date_to + p_max_days                          -- not found ages later
    and public.distance_m(l.lat, l.lng, f.lat, f.lng)
        - l.radius_m - f.radius_m <= p_max_gap_m;                      -- not too far away
$$;

revoke execute on function public.match_candidates(uuid, boolean, float8, integer) from public, anon, authenticated;
grant execute on function public.match_candidates(uuid, boolean, float8, integer) to service_role;


-- ---------------------------------------------------------------------
-- 4. Your matches, with only safe details about the other report
-- ---------------------------------------------------------------------
-- "security definer" lets it read the other person's report, but it only
-- ever returns rows involving YOUR reports, and never the other person's
-- email, private detail or exact location.
create or replace function public.my_matches()
returns table (
  match_id         uuid,
  my_report_id     uuid,
  score            real,
  status           text,
  other_type       text,
  other_name       text,
  other_category   text,
  other_description text,
  other_date_from  date,
  other_date_to    date,
  other_place      text,
  distance_km      numeric,
  other_photo_path text,
  created_at       timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    m.id,
    mine.id,
    m.score,
    m.status,
    other.type, other.name, other.category, other.description,
    other.date_from, other.date_to,
    other.place,
    round((public.distance_m(mine.lat, mine.lng, other.lat, other.lng) / 1000)::numeric, 1),
    other.photo_path,
    m.created_at
  from public.matches m
  join public.reports mine  on mine.id in (m.lost_report_id, m.found_report_id)
  join public.reports other on other.id in (m.lost_report_id, m.found_report_id) and other.id <> mine.id
  where mine.user_id = auth.uid()
    and m.status <> 'dismissed'
    and mine.status = 'open' and other.status = 'open'
  order by m.score desc;
$$;

revoke execute on function public.my_matches() from public, anon;
grant execute on function public.my_matches() to authenticated;


-- ---------------------------------------------------------------------
-- 5. Seeing the photo of a report matched with yours
-- ---------------------------------------------------------------------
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
    where other.photo_path = p_path
      and mine.user_id = auth.uid()
      and m.status <> 'dismissed'
  );
$$;

revoke execute on function public.can_view_report_photo(text) from public, anon;
grant execute on function public.can_view_report_photo(text) to authenticated;

drop policy if exists "Users view photos of their matches" on storage.objects;
create policy "Users view photos of their matches"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'report-photos' and public.can_view_report_photo(name));

-- distance_m is a helper; the website has no reason to call it directly
revoke execute on function public.distance_m(float8, float8, float8, float8) from public, anon, authenticated;
-- ...but the AI service (match_candidates) does
grant execute on function public.distance_m(float8, float8, float8, float8) to service_role;
