# Find and Back AI

A lost-and-found website where people upload photos of things they lost or found, and AI matches them.

## How it works

1. **Report it:** add a photo or description, the date, and where it was lost or found on the map.
2. **AI finds matches:** photos and descriptions are compared with nearby reports from around the same time.
3. **Prove it and get it back:** the owner answers a question only they would know, then both people arrange a safe handover.

## Run it

Open `index.html` in any browser. No install needed yet. Keep `form.js` in the same folder.

## Build plan

The site is being built part by part:

- [x] **Part 1:** Page layout, Lost / Found report forms, pixel borders and radar background (HTML, CSS, JavaScript)
- [x] **Part 2:** Photo preview and form handling (JavaScript, in `form.js`)
- [ ] **Part 3:** Map with current location and pin drop (Leaflet)
- [ ] **Part 4:** Save reports and photos (Supabase)
- [ ] **Part 5:** User accounts
- [ ] **Part 6:** Image embeddings with SigLIP 2 (Python)
- [ ] **Part 7:** AI service connected to the site (FastAPI)
- [ ] **Part 8:** Matching by category, distance, date and image similarity (pgvector)
- [ ] **Part 9:** Owner verification, notifications, privacy blurring
- [ ] **Part 10:** Deploy

## Tech stack

HTML, CSS, JavaScript → Leaflet → Supabase (Postgres + pgvector) → Python FastAPI + SigLIP 2
