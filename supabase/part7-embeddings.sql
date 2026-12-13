-- =====================================================================
-- Find and Back AI – Part 7: storing the AI's embeddings
-- ---------------------------------------------------------------------
-- Run this AFTER the earlier scripts (SQL Editor > New query > Run).
-- Safe to run again.
--
-- pgvector is a Postgres add-on made for storing embeddings and finding
-- the most similar ones quickly (Part 8 uses that). Each report gets:
--   image_embedding  768 numbers describing the photo (if there is one)
--   text_embedding   768 numbers describing the name + description
--   embedded_at      when the AI processed it
--   embed_model      which AI model made them
-- Only the AI service (using the secret key) writes these. Visitors can't
-- read or change them.
-- =====================================================================

create extension if not exists vector with schema extensions;

alter table public.reports
  add column if not exists image_embedding extensions.vector(768),
  add column if not exists text_embedding  extensions.vector(768),
  add column if not exists embedded_at     timestamptz,
  add column if not exists embed_model     text;

-- Reports still waiting for the AI (so it can catch up on any it missed)
create index if not exists reports_not_embedded_idx
  on public.reports (created_at) where embedded_at is null;

-- Nothing to grant: signed-in people only have column-by-column access to
-- the report fields they need (part5-accounts.sql), which doesn't include
-- these new columns. The AI service uses the secret key, which can.

-- Signed-in people may only fill in the normal report fields, never the
-- AI columns (so nobody can plant fake embeddings to trick the matching).
revoke insert on public.reports from authenticated;
grant insert (id, type, name, category, description, secret, date_from, date_to,
              contact_email, lat, lng, radius_m, place, photo_path)
  on public.reports to authenticated;

-- They may see WHEN the AI processed their report (shown in "My reports"),
-- but not the embeddings themselves.
grant select (embedded_at) on public.reports to authenticated;
