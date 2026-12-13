# Find and Back AI

A lost-and-found website where people upload photos of things they lost or found, and AI matches them.

## How it works

1. **Report it:** add a photo or description, the date, and where it was lost or found on the map.
2. **AI finds matches:** photos and descriptions are compared with nearby reports from around the same time.
3. **Prove it and get it back:** the owner answers a question only they would know, then both people arrange a safe handover.

## Run it

The map needs the site to run on a small local server (OpenStreetMap blocks map tiles for pages opened straight from a file).

```bash
cd ~/Desktop/"Find and Back AI"
python3 -m http.server 8000
```

Then open http://localhost:8000 in your browser. Press `Ctrl + C` in Terminal to stop the server.

Files: `index.html` (page and styles), `form.js` (Part 2), `map.js` (Part 3), `save.js` + `config.js` + `supabase/setup.sql` (Part 4).

## Set up Supabase (Part 4)

Until this is done the site still works, but reports aren't saved.

1. Create a free project at [supabase.com](https://supabase.com) (pick the Mumbai / `ap-south-1` region if you're in India).
2. In the project, open **SQL Editor → New query**, paste everything from `supabase/setup.sql`, and click **Run**.
3. Open **Project Settings → API Keys**. Copy the **Publishable key** (`sb_publishable_...`) and your **Project URL** into `config.js`.
4. Never put the **Secret key** (`sb_secret_...`) in the website or on GitHub.
5. Submit a test report, then check **Table Editor → reports** and **Storage → report-photos**.

What the database allows: the website can only *add* reports and photos. It can't read, change or delete anyone's report, so emails, locations and the private detail stay private.

## Build plan

The site is being built part by part:

- [x] **Part 1:** Page layout, Lost / Found report forms, pixel borders and radar background (HTML, CSS, JavaScript)
- [x] **Part 2:** Photo preview and form handling (JavaScript, in `form.js`)
- [x] **Part 3:** Map with current location, pin drop, place search with suggestions, lost-area radius and a "lost between" date range (Leaflet + OpenStreetMap, in `map.js`)
- [x] **Part 4:** Save reports and photos (Supabase): photos shrunk to 1600 px and stripped of hidden GPS data, add-only database rules
- [ ] **Part 5:** User accounts
- [ ] **Part 6:** Image embeddings with SigLIP 2 (Python)
- [ ] **Part 7:** AI service connected to the site (FastAPI)
- [ ] **Part 8:** Matching by category, distance, date and image similarity (pgvector)
- [ ] **Part 9:** Owner verification, notifications, privacy blurring
- [ ] **Part 10:** Deploy

## Tech stack

HTML, CSS, JavaScript → Leaflet → Supabase (Postgres + pgvector) → Python FastAPI + SigLIP 2

## Map services

- Map tiles: [OpenStreetMap](https://www.openstreetmap.org/copyright) (free, volunteer-run; fine for development, switch to a paid tile provider before heavy public use)
- Place search and address lookup: [Photon](https://photon.komoot.io) by komoot (free, OpenStreetMap data, search-as-you-type with typo tolerance; the public server is for moderate use, so searches wait for a pause in typing)
