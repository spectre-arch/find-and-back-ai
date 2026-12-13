-- =====================================================================
-- Find and Back AI – Part 4: database setup
-- ---------------------------------------------------------------------
-- Run this once in Supabase: Dashboard > SQL Editor > New query >
-- paste everything > Run. It's safe to run again.
--
-- What it creates:
--   1. A "reports" table, one row per lost or found report
--   2. A private "report-photos" storage bucket for the photos
--   3. Security rules (Row Level Security):
--        visitors can ADD reports and photos, but can NOT read, change
--        or delete anyone's report. That keeps emails, locations and the
--        "only the owner would know" detail private. The AI matching
--        (Part 7) will read reports from a server using the secret key.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. The reports table
-- ---------------------------------------------------------------------
create table if not exists public.reports (
  -- The id is made in the browser, so the photo can be named after it
  id            uuid primary key,
  type          text not null check (type in ('lost', 'found')),
  name          text not null check (char_length(name) between 2 and 120),
  category      text not null check (category in (
                  'Phone', 'Wallet or purse', 'Keys', 'Bag', 'ID or documents',
                  'Jewellery or watch', 'Electronics', 'Other')),
  description   text not null default '' check (char_length(description) <= 2000),
  secret        text not null default '' check (char_length(secret) <= 300),

  -- Lost reports have a range ("lost between"), found reports one day
  date_from     date not null,
  date_to       date not null,

  contact_email text not null check (
                  char_length(contact_email) <= 254
                  and contact_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),

  -- Where it happened, from the map
  lat           double precision not null check (lat between -90 and 90),
  lng           double precision not null check (lng between -180 and 180),
  radius_m      integer not null default 0 check (radius_m between 0 and 5000),
  place         text not null default '' check (char_length(place) <= 300),

  -- Path of the photo inside the storage bucket, e.g. reports/<id>.jpg
  photo_path    text check (photo_path is null or photo_path = 'reports/' || id::text || '.jpg'),

  status        text not null default 'open' check (status in ('open', 'matched', 'returned', 'closed')),
  created_at    timestamptz not null default now(),

  constraint dates_in_order   check (date_to >= date_from),
  constraint found_needs_photo check (type = 'lost' or photo_path is not null)
);

-- Speeds up the matching later: "open reports of this type and category"
create index if not exists reports_open_idx on public.reports (type, category, date_to) where status = 'open';


-- ---------------------------------------------------------------------
-- 2. Security rules for the table
-- ---------------------------------------------------------------------
alter table public.reports enable row level security;

-- The website (publishable key = role "anon") may only INSERT.
-- Supabase gives new tables every permission by default (even TRUNCATE,
-- which wipes a table and isn't covered by the rules below), so take
-- them all away first, then give back just INSERT.
revoke all on public.reports from anon, authenticated;
grant insert on public.reports to anon, authenticated;

drop policy if exists "Anyone can submit a report" on public.reports;
create policy "Anyone can submit a report"
  on public.reports for insert
  to anon, authenticated
  with check (status = 'open');

-- There is deliberately NO select, update or delete policy, so nobody
-- can read or change reports through the website's key.


-- ---------------------------------------------------------------------
-- 3. Photo storage
-- ---------------------------------------------------------------------
-- Private bucket, JPEG only, max 5 MB per photo.
-- (The website shrinks photos to about 0.3-1 MB before uploading.)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('report-photos', 'report-photos', false, 5242880, array['image/jpeg'])
on conflict (id) do update
  set public = false, file_size_limit = 5242880, allowed_mime_types = array['image/jpeg'];

-- The website may only upload new photos into the reports/ folder as .jpg
drop policy if exists "Anyone can upload a report photo" on storage.objects;
create policy "Anyone can upload a report photo"
  on storage.objects for insert
  to anon, authenticated
  with check (
    bucket_id = 'report-photos'
    and (storage.foldername(name))[1] = 'reports'
    and storage.extension(name) = 'jpg'
  );
