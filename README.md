# Find and Back AI

A lost-and-found website where people upload photos of things they lost or found, and AI matches them.

## How it works

1. **Report it:** add a photo or description, the date, and where it was lost or found on the map.
2. **AI finds matches:** photos and descriptions are compared with nearby reports from around the same time.
3. **Prove it and get it back:** the owner answers a question only they would know, then both people arrange a safe handover.

## Project overview

### How the pieces fit together

```
 ┌──────────────────────┐        ┌─────────────────────────┐        ┌──────────────────────────┐
 │  WEBSITE (browser)   │ <────> │  SUPABASE (backend)     │ <────> │  AI SERVICE (Python)     │
 │  HTML, CSS, JS       │        │  Google sign-in         │        │  FastAPI web server      │
 │  Report form         │        │  Postgres database      │        │  Google SigLIP 2 model   │
 │  Leaflet map         │        │  + pgvector (AI search) │        │  Makes embeddings,       │
 │  My reports, chat    │        │  Private photo storage  │        │  previews, match scores  │
 └──────────────────────┘        │  Realtime chat          │        └──────────────────────────┘
                                 └─────────────────────────┘
```

The journey of one item: **report it → photo saved → AI reads the photo → matches scored → owner claims → finder approves → private chat → item returned.**

### What each file does

| File / folder | What it is |
|---|---|
| `index.html` | The home page: hero with the Reunited counter, how it works, the report forms and map |
| `my-reports.html` | The My reports page: your reports, their matches, claims and chats |
| `styles.css` | All the styles (dark theme), shared by both pages |
| `bg.js` | The animated background (pixel edges and radar), shared by both pages |
| `form.js` | Report form: photo preview, checks every field before saving |
| `map.js` | Map: place search with suggestions, pin drop, lost-area circle |
| `config.js` | Public Supabase address and key (safe to share; the database rules protect the data) |
| `save.js` | Shrinks the photo, strips GPS data, uploads it and saves the report |
| `auth.js` | Google sign-in, profile editing, the "My reports" list |
| `matches.js` | Match list, claiming, the finder's review, live chat, notification bell |
| `stats.js` | The live "Reunited with their owners" counter on the home page |
| `ai/embed.py` | Runs SigLIP 2: turns photos and text into embeddings; Terminal test tool |
| `ai/server.py` | The AI service the website calls after each report |
| `ai/matching.py` | The match-scoring formula |
| `supabase/*.sql` | Database tables and security rules, one script per part, run in order |
| `Start website.command`, `ai/*.command` | Double-click helpers to set up and start everything on a Mac |

### How the AI matching works

1. **Embeddings.** Google's SigLIP 2 model turns every photo, and every written description, into a list of **768 numbers**. Things that look alike get similar numbers, even from different angles or in different light. Photos and text land in the same "space", so a description can be compared with a photo too.
2. **Looks.** Two reports are compared by how close their numbers are (cosine similarity): photo vs photo, description vs photo and description vs description.
3. **Score.** `score = 0.65 × looks + 0.25 × place + 0.10 × timing`. Place counts less as the distance grows (halves every 2 km) and timing counts less as the dates drift apart (halves every 10 days).
4. **Filters first.** The database only scores sensible pairs: lost vs found, same category, within 30 km, found after it was lost, different people. Matches from 55% up are shown.

### Results

| Test | Result |
|---|---|
| 6 test photos (3 of an anime figure, 3 of a wallet) | **6 / 6** grouped correctly |
| Average similarity, same item | **0.86** |
| Average similarity, different items | **0.48** (no overlap with same-item scores) |
| Real lost vs found blue wallet on the site | **98%** match (looks 0.97, place 1.00, timing 1.00) |
| Speed on a MacBook (Apple chip) | about **0.4 s** per photo |

### Privacy and safety built in

- Photos are resized and stripped of hidden GPS location before upload.
- Database rules (Row Level Security) mean nobody can read or change anyone else's reports.
- Until the finder approves a claim, people only see a **pixelated preview** of a matched photo.
- Emails are never shown; people talk through the private on-site chat.
- Anti-spam limits per person; trusted accounts (e.g. a campus lost-property desk) get higher limits and a Verified badge.

### Not in this repository (on purpose)

- `ai/.env`, the Supabase **secret key** (kept only on the developer's computer)
- `ai/.venv`, the 2 GB Python environment (recreated by `ai/setup.command`)
- The test photos and the model files (downloaded by `ai/setup.command`)

## Run it

The map needs the site to run on a small local server (OpenStreetMap blocks map tiles for pages opened straight from a file).

```bash
cd ~/Desktop/"Find and Back AI"
python3 -m http.server 8000
```

Then open http://localhost:8000 in your browser. Press `Ctrl + C` in Terminal to stop the server.

Files: `index.html` (page and styles), `form.js` (Part 2), `map.js` (Part 3), `save.js` + `config.js` + `supabase/setup.sql` (Part 4), `auth.js` + `supabase/part5-accounts.sql` + `supabase/part5b-profiles.sql` (Part 5), `matches.js` (Parts 8–9).

To start the site without typing commands, double-click **`Start website.command`** (first time: right-click → Open).

## Set up Supabase (Part 4)

Until this is done the site still works, but reports aren't saved.

1. Create a free project at [supabase.com](https://supabase.com) (pick the Mumbai / `ap-south-1` region if you're in India).
2. In the project, open **SQL Editor → New query**, paste everything from `supabase/setup.sql`, and click **Run**.
3. Open **Project Settings → API Keys**. Copy the **Publishable key** (`sb_publishable_...`) and your **Project URL** into `config.js`.
4. Never put the **Secret key** (`sb_secret_...`) in the website or on GitHub.
5. Submit a test report, then check **Table Editor → reports** and **Storage → report-photos**.

## Set up Google sign-in (Part 5)

1. In Supabase **SQL Editor**, run `supabase/part5-accounts.sql`, then `supabase/part5b-profiles.sql` (after `setup.sql`).
2. In [Google Cloud console](https://console.cloud.google.com) → **Google Auth Platform**: create the app (Audience: External, add yourself as a test user), add the `openid`, `userinfo.email` and `userinfo.profile` scopes, then **Clients → Create client → Web application** with:
   - Authorized JavaScript origin: `http://localhost:8000`
   - Authorized redirect URI: `https://<your-project-ref>.supabase.co/auth/v1/callback`
3. In Supabase → **Authentication → Sign In / Providers → Google**: turn it on and paste the Client ID and Client secret.
4. In Supabase → **Authentication → URL Configuration**: Site URL `http://localhost:8000`, Redirect URL `http://localhost:8000/**`.

## Who can do what

- Signed-out visitors can look around, but can't report anything.
- Signed-in people can add reports (max 10 a day), see **only their own** reports and photos, and close their own reports.
- Everyone has a **profile** (display name, show Google photo or initial) that only they can see and edit, via **Edit profile** in the account menu.
- Nobody can read, change or delete anyone else's report, so emails, locations and the private detail stay private.

## Build plan

The site is being built part by part:

- [x] **Part 1:** Page layout, Lost / Found report forms, pixel borders and radar background (HTML, CSS, JavaScript)
- [x] **Part 2:** Photo preview and form handling (JavaScript, in `form.js`)
- [x] **Part 3:** Map with current location, pin drop, place search with suggestions, lost-area radius and a "lost between" date range (Leaflet + OpenStreetMap, in `map.js`)
- [x] **Part 4:** Save reports and photos (Supabase): photos shrunk to 1600 px and stripped of hidden GPS data, add-only database rules
- [x] **Part 5:** User accounts: Google sign-in, sign-in required to report, "My reports" list, 10 reports a day limit, Edit profile (display name, photo or initial)
- [x] **Part 6:** Image embeddings with SigLIP 2 (Python, in `ai/`): tested 6 of 6 correct on real photos (same item ~0.86, different ~0.48)
- [x] **Part 7:** AI service connected to the site (FastAPI, `ai/server.py`): embeddings saved automatically after each report
- [x] **Part 8:** Matching by category, distance, date and image similarity (pgvector + `ai/matching.py`): first real match scored 98%
- [x] **Part 9:** Owner verification (claims), private chat with owner/finder sides, notification bell, pixelated privacy previews, adjustable limits and trusted accounts
- [ ] **Part 10:** Deploy. Done so far: code-review fixes (`supabase/part10-hardening.sql`: upload limits, chat closes after return; AI service checks for waiting reports every 30 s; safer image handling) and the live **Reunited** counter on the home page (`stats.js`, `supabase/part10b-reunited.sql`)

## Tech stack

HTML, CSS, JavaScript → Leaflet → Supabase (Postgres + pgvector) → Python FastAPI + SigLIP 2

## The photo AI (Part 6)

The `ai` folder turns photos and text into **embeddings** (lists of numbers that describe what's in them) using Google's **SigLIP 2** model, so photos of the same item can be matched.

1. Double-click **`ai/setup.command`** (first time: right-click → Open). It creates a private Python environment, installs PyTorch and Transformers, and downloads the model (about 1–2 GB). Needs Python 3.10+.
2. Put 2–3 photos each of a few items in **`ai/test-photos`**, named like `keys-1.jpg`, `keys-2.jpg`, `wallet-1.jpg`.
3. Double-click **`ai/run-test.command`** to see how well the AI groups photos of the same item, and try a text search.

From Terminal (inside `ai`, after `source .venv/bin/activate`): `python embed.py compare test-photos` or `python embed.py search test-photos "brown leather wallet"`.

## The AI service (Part 7)

`ai/server.py` is a small FastAPI web service that runs on your Mac next to the website. After a report is saved, the website asks it to process the report: it checks you're signed in and the report is yours, downloads the photo, makes photo and text embeddings with SigLIP 2, and stores them in the database (pgvector columns). When it starts, it also catches up on reports saved while it was off. "My reports" shows **AI ready** or **Waiting for AI**.

1. In Supabase **SQL Editor**, run `supabase/part7-embeddings.sql`.
2. Double-click **`ai/start-ai.command`**. The first time it creates `ai/.env` and opens it: paste your Supabase **secret key** (Project Settings → API Keys → Secret keys, `sb_secret_...`), save, and run it again.
3. Keep both windows open while using the site: **Start website.command** (port 8000) and **ai/start-ai.command** (port 8001). Check the AI at http://localhost:8001/health.

`ai/.env` holds the secret key and is in `.gitignore`. Never put that key in the website or on GitHub.

## Matching (Part 8)

After the AI fingerprints a report, it looks for **possible matches** among open reports of the opposite kind (lost ↔ found):

- **Filters:** same category ("Other" matches anything), found on or after the lost dates (up to 60 days later), areas within 30 km, and a different person.
- **Score (0–100%):** looks 65% (photo vs photo, description vs photo, description vs description), place 25%, timing 10%. Pairs from 55% up (that also look alike enough) are saved.
- People see them under each report in **My reports** as Strong / Good / Possible match, with the other item's photo, name, date, rough area and distance, but **no** email, exact location or private detail.

Setup: run `supabase/part8-matching.sql` in the SQL Editor. To test with one account, add `ALLOW_SELF_MATCH=true` to `ai/.env` (lets your own lost and found reports match); remove it before going live. Tuning lives at the top of `ai/matching.py`; `python matching.py rescore` re-scores every open report.

## Claiming, chat and notifications (Part 9)

1. **Claim:** under a match, the owner of the lost report clicks **This is mine** and describes something only the real owner would know (or **Not mine**).
2. **Check:** the finder sees that answer next to their own private detail and chooses **Yes, it's theirs** or **No, doesn't match**.
3. **Chat:** once accepted, the two can chat privately on the site to arrange the handover (messages appear instantly). Emails are never shown, only display names. A safety tip sits at the top of every chat.
4. **Returned:** either person clicks **I got it back / Handed it back**, which closes both reports and the chat.

**Privacy previews:** until a claim is accepted, matched people only see a pixelated preview of the other photo (made by the AI service), so card numbers or names in a photo can't be read or copied. The full photo is only released after acceptance, enforced by the database.

**Bell:** new matches, claims, decisions, new messages and returns show up under the bell in the top bar.

Setup: run `supabase/part9-claims.sql` in the SQL Editor, then restart `ai/start-ai.command` (it makes previews for existing photos). Safety limits (adjustable, see below): 5 claims per person per day, 30 chat messages per 10 minutes, claims 10–500 characters.

### Limits and trusted accounts (Part 9b)

Anti-spam limits are **per person** and live in the **`app_settings`** table (Supabase → Table Editor), so you can change them without touching code: `reports_per_day` (10), `claims_per_day` (5), `messages_per_10min` (30).

For an organisation such as a campus or mall lost-and-found desk: Table Editor → **profiles** → find their account → tick **`is_trusted`** and set **`trusted_label`** (e.g. "Campus Security Desk"). Trusted accounts use the `trusted_…` limits (500 / 100 / 300), and people matched with them see **"✓ Verified: Campus Security Desk"**. Nobody can mark themselves as trusted. Run `supabase/part9b-trusted.sql` after `part9-claims.sql`, then `supabase/part9c-chat-sides.sql` (records whether each chat message came from the owner or the finder).

Email notifications come with Part 10 (they need a sending service and a domain).

## Part 10 so far

1. Run `supabase/part10-hardening.sql`, then `supabase/part10b-reunited.sql` in the SQL Editor.
2. **Reunited counter:** the home page shows how many lost items have been handed back through the site (an accepted claim, then "I got it back / Handed it back"). Visitors only ever get the total from the database (`reunited_count()`), never any names, items or places. It refreshes every minute.

## Map services

- Map tiles: [OpenStreetMap](https://www.openstreetmap.org/copyright) (free, volunteer-run; fine for development, switch to a paid tile provider before heavy public use)
- Place search and address lookup: [Photon](https://photon.komoot.io) by komoot (free, OpenStreetMap data, search-as-you-type with typo tolerance; the public server is for moderate use, so searches wait for a pause in typing)
