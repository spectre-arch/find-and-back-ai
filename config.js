/* =====================================================================
   Find and Back AI – settings
   ---------------------------------------------------------------------
   Paste your Supabase project's details here.
   Find them in Supabase: Project Settings > API Keys (and Data API for the URL).

   The PUBLISHABLE key (starts with sb_publishable_) is meant to be public,
   so it's fine in this file and on GitHub. The database rules in
   supabase/setup.sql decide what it can do (only add reports).

   NEVER put the SECRET key (sb_secret_...) here or anywhere in the website.
   ===================================================================== */

const SUPABASE_URL = "https://lbnwxqzwdoogquaenlve.supabase.co";   // FindBack.AI project (Mumbai)
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_GhpvPkLAjDFjOK5tcxFBTA_NWNrbZyE";

// Part 7: where the AI service runs (start it with ai/start-ai.command).
// After a report is saved, the website asks it to process the photo.
const AI_SERVICE_URL = "http://localhost:8001";
