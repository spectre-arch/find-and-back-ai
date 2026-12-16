"""
Find and Back AI – Part 7: the AI web service
=====================================================================

A small web server (FastAPI) that runs on your Mac next to the website.
When someone saves a report, the website calls:

    POST http://localhost:8001/reports/<report id>/embed
    (with the person's sign-in token)

and this service:
  1. checks with Supabase that the person is really signed in,
  2. loads the report and checks it belongs to them,
  3. downloads its photo from the private photo storage,
  4. makes a photo embedding and a text embedding (name + description)
     with SigLIP 2 (the Embedder from embed.py, Part 6),
  5. saves both in the database,
  6. (Part 8) looks for possible matches with other reports and saves them,
  7. (Part 9) makes a pixelated preview of the photo. Matched people see
     only the preview until the finder accepts the owner's claim.

When it starts, it also catches up on any reports saved while it was off.

Start it with start-ai.command (or: uvicorn server:app --port 8001).
Settings come from ai/.env (see .env.example). The SECRET key lives only
there: never in the website, never on GitHub.
"""

import asyncio
import io
import os
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, Header, HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware

from PIL import Image

from embed import Embedder, MODEL_ID, open_photo
import matching

# Refuse "decompression bombs": small files that unpack into gigantic
# images and use up all the memory. The website sends at most 1600 px
# photos (2.6 million pixels), so 40 million is far more than enough.
Image.MAX_IMAGE_PIXELS = 40_000_000

# ---------------------------------------------------------------------
# Settings (from ai/.env)
# ---------------------------------------------------------------------
load_dotenv(Path(__file__).with_name(".env"))

SUPABASE_URL = os.environ.get("SUPABASE_URL", "").rstrip("/")
SECRET_KEY = os.environ.get("SUPABASE_SECRET_KEY", "")
ALLOWED_ORIGINS = [o.strip() for o in os.environ.get("ALLOWED_ORIGINS", "http://localhost:8000").split(",") if o.strip()]
EMBEDDING_SIZE = 768          # must match the database columns (vector(768))
PHOTO_BUCKET = "report-photos"
CATCH_UP_LIMIT = 50           # reports to process in one catch-up round, at most
POLL_SECONDS = 30             # how often to look for reports still waiting for the AI
MAX_TRIES = 3                 # give up on a report (until restart) after this many failures
# Testing only: let your own lost and found reports match each other
# (normally matches are only between different people). Set in ai/.env.
ALLOW_SELF_MATCH = os.environ.get("ALLOW_SELF_MATCH", "").strip().lower() in ("1", "true", "yes")

if not SUPABASE_URL.startswith(("https://", "http://")) or not SECRET_KEY or "paste" in SECRET_KEY:
    raise SystemExit("ai/.env is missing SUPABASE_URL or SUPABASE_SECRET_KEY. "
                     "Copy .env.example to .env and fill it in (see README).")


def service_headers():
    """Headers that let this service act as the project's admin.
    New-style secret keys (sb_secret_...) go in the apikey header only;
    old-style service_role keys (eyJ...) also go in Authorization."""
    headers = {"apikey": SECRET_KEY}
    if SECRET_KEY.startswith("eyJ"):
        headers["Authorization"] = f"Bearer {SECRET_KEY}"
    return headers


def as_vector(row):
    """pgvector accepts embeddings written as text like '[0.1,0.2,...]'."""
    return "[" + ",".join(f"{v:.6f}" for v in row.tolist()) + "]"


def text_for(report):
    """The sentence we embed for a report. The 'This is a photo of'
    pattern is what SigLIP saw most in training, so typed descriptions
    land close to matching photos."""
    parts = [report.get("name") or "", report.get("description") or ""]
    words = ". ".join(p.strip() for p in parts if p.strip())
    return f"This is a photo of {words} ({report.get('category', '')})."


# ---------------------------------------------------------------------
# Start-up: load the model once, then catch up on missed reports
# ---------------------------------------------------------------------
state = {}


@asynccontextmanager
async def lifespan(app):
    print(f"Loading the AI model ({MODEL_ID})...")
    state["embedder"] = await run_in_threadpool(Embedder)
    state["lock"] = asyncio.Lock()        # one job at a time on the graphics chip
    state["http"] = httpx.AsyncClient(timeout=30)
    print(f"AI ready on {state['embedder'].device.upper()}. Listening for the website on port 8001.")
    if ALLOW_SELF_MATCH:
        print("Test mode: your own lost and found reports can match each other (ALLOW_SELF_MATCH).")
    state["busy"] = set()                 # report ids being processed right now
    state["failures"] = {}                # report id -> how many times it failed
    # Real visitors can't reach this service on YOUR Mac (their browser's
    # "localhost" is their own computer), so we don't rely on the website
    # calling us: we look for waiting reports every POLL_SECONDS.
    catch_up = asyncio.create_task(keep_catching_up())
    yield
    catch_up.cancel()
    await state["http"].aclose()


app = FastAPI(title="Find and Back AI", lifespan=lifespan)

# Only the website may call this service from a browser
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization", "Content-Type"],
)


# ---------------------------------------------------------------------
# Talking to Supabase
# ---------------------------------------------------------------------
async def user_from_token(token):
    """Ask Supabase who this sign-in token belongs to (None if invalid)."""
    res = await state["http"].get(f"{SUPABASE_URL}/auth/v1/user",
                                  headers={"apikey": SECRET_KEY, "Authorization": f"Bearer {token}"})
    return res.json() if res.status_code == 200 else None


async def load_report(report_id):
    res = await state["http"].get(
        f"{SUPABASE_URL}/rest/v1/reports",
        params={"id": f"eq.{report_id}",
                "select": "id,user_id,type,name,category,description,photo_path,embedded_at"},
        headers=service_headers())
    if res.status_code != 200:
        raise HTTPException(502, f"Couldn't load the report from Supabase ({res.status_code}).")
    rows = res.json()
    return rows[0] if rows else None


async def download_photo(path):
    res = await state["http"].get(f"{SUPABASE_URL}/storage/v1/object/{PHOTO_BUCKET}/{path}",
                                  headers=service_headers())
    if res.status_code != 200:
        raise HTTPException(502, f"Couldn't download the photo ({res.status_code}).")
    return res.content


# ---------------------------------------------------------------------
# Part 9: pixelated previews
# ---------------------------------------------------------------------
PREVIEW_BLOCKS = 22   # the preview is this many "pixels" across: enough to
                      # recognise colour and shape, not to read card numbers


def make_preview(photo):
    """Shrink to a tiny image, then blow it up again with hard edges.
    This really throws the detail away (it isn't a filter that can be undone)."""
    from PIL import Image
    small = photo.copy()
    small.thumbnail((PREVIEW_BLOCKS, PREVIEW_BLOCKS), Image.Resampling.BOX)
    scale = max(1, 360 // max(small.size))
    big = small.resize((small.width * scale, small.height * scale), Image.Resampling.NEAREST)
    out = io.BytesIO()
    big.save(out, "JPEG", quality=85)
    return out.getvalue()


async def upload_preview(report_id, photo):
    path = f"reports/{report_id}.preview.jpg"
    res = await state["http"].post(f"{SUPABASE_URL}/storage/v1/object/{PHOTO_BUCKET}/{path}",
                                   content=make_preview(photo),
                                   headers={**service_headers(), "Content-Type": "image/jpeg", "x-upsert": "true"})
    if res.status_code not in (200, 201):
        raise HTTPException(502, f"Couldn't save the preview ({res.status_code}): {res.text[:200]}")
    return path


async def add_missing_previews():
    """At start-up: make previews for photos that don't have one yet
    (reports saved before Part 9)."""
    res = await state["http"].get(f"{SUPABASE_URL}/rest/v1/reports",
                                  params={"photo_path": "not.is.null", "preview_path": "is.null",
                                          "select": "id,photo_path", "limit": str(CATCH_UP_LIMIT)},
                                  headers=service_headers())
    if res.status_code != 200:
        print(f"Preview catch-up couldn't run ({res.status_code})")
        return
    for report in res.json():
        try:
            photo = open_photo(io.BytesIO(await download_photo(report["photo_path"])))
            path = await upload_preview(report["id"], photo)
            saved = await state["http"].patch(f"{SUPABASE_URL}/rest/v1/reports", params={"id": f"eq.{report['id']}"},
                                              json={"preview_path": path},
                                              headers={**service_headers(), "Prefer": "return=minimal"})
            if saved.status_code not in (200, 204):
                raise HTTPException(502, f"couldn't save the preview link ({saved.status_code})")
            print(f"  preview made for {report['id'][:8]}")
        except Exception as err:
            print(f"  preview skipped for {report['id'][:8]}: {getattr(err, 'detail', err)}")


async def save_embeddings(report_id, image_row, text_row, preview_path=None):
    body = {
        "image_embedding": as_vector(image_row) if image_row is not None else None,
        "text_embedding": as_vector(text_row),
        "embedded_at": datetime.now(timezone.utc).isoformat(),
        "embed_model": MODEL_ID,
    }
    if preview_path:
        body["preview_path"] = preview_path
    res = await state["http"].patch(f"{SUPABASE_URL}/rest/v1/reports",
                                    params={"id": f"eq.{report_id}"},
                                    json=body,
                                    headers={**service_headers(), "Prefer": "return=minimal"})
    if res.status_code not in (200, 204):
        raise HTTPException(502, f"Couldn't save the embeddings ({res.status_code}): {res.text[:200]}")


# ---------------------------------------------------------------------
# Part 8: finding and saving possible matches
# ---------------------------------------------------------------------
async def run_matching(report_id):
    """Find candidates for one report, score them, save the good ones.
    Returns how many possible matches this report now has."""
    res = await state["http"].post(f"{SUPABASE_URL}/rest/v1/rpc/match_candidates",
                                   json={"p_report_id": str(report_id), "p_allow_self": ALLOW_SELF_MATCH},
                                   headers=service_headers())
    if res.status_code != 200:
        raise HTTPException(502, f"Couldn't search for matches ({res.status_code}): {res.text[:200]}")

    scale, bias = matching.model_logits(state["embedder"])
    keep, drop = [], []
    for c in res.json():
        result = matching.score_pair(c, scale, bias)
        pair = {"lost_report_id": c["lost_id"], "found_report_id": c["found_id"]}
        if result["show"]:
            keep.append({**pair, "score": result["score"], "appearance": result["looks"],
                         "place": result["place"], "timing": result["timing"],
                         "details": result["details"],
                         "updated_at": datetime.now(timezone.utc).isoformat()})
        else:
            drop.append(pair)

    if keep:
        # "Upsert": add new pairs, update the score of pairs we already had
        # (their status, e.g. dismissed, is left as it was)
        res = await state["http"].post(
            f"{SUPABASE_URL}/rest/v1/matches",
            params={"on_conflict": "lost_report_id,found_report_id"},
            json=keep,
            headers={**service_headers(), "Prefer": "resolution=merge-duplicates,return=minimal"})
        if res.status_code not in (200, 201, 204):
            raise HTTPException(502, f"Couldn't save matches ({res.status_code}): {res.text[:200]}")

    # Pairs that no longer score high enough stop being suggested
    for pair in drop:
        await state["http"].delete(
            f"{SUPABASE_URL}/rest/v1/matches",
            params={"lost_report_id": f"eq.{pair['lost_report_id']}",
                    "found_report_id": f"eq.{pair['found_report_id']}", "status": "eq.suggested"},
            headers=service_headers())
    return len(keep)


async def rescore_everything():
    """python matching.py rescore : re-run matching for every open report
    (after changing the settings in matching.py). Prints each pair's scores."""
    state["embedder"] = Embedder()
    state["http"] = httpx.AsyncClient(timeout=30)
    res = await state["http"].get(f"{SUPABASE_URL}/rest/v1/reports",
                                  params={"status": "eq.open", "embedded_at": "not.is.null",
                                          "type": "eq.lost", "select": "id,name"},
                                  headers=service_headers())
    res.raise_for_status()
    scale, bias = matching.model_logits(state["embedder"])
    for report in res.json():
        cands = await state["http"].post(f"{SUPABASE_URL}/rest/v1/rpc/match_candidates",
                                         json={"p_report_id": report["id"], "p_allow_self": ALLOW_SELF_MATCH},
                                         headers=service_headers())
        print(f"\nLost: {report['name']}")
        for c in cands.json():
            r = matching.score_pair(c, scale, bias)
            print(f"  vs found {c['found_id'][:8]}: score {r['score']:.2f} "
                  f"(looks {r['looks']:.2f}, place {r['place']:.2f}, timing {r['timing']:.2f})"
                  f"{'  -> shown' if r['show'] else ''}")
        kept = await run_matching(report["id"])
        print(f"  {kept} possible match(es) saved")
    await state["http"].aclose()


# ---------------------------------------------------------------------
# The actual AI work for one report
# ---------------------------------------------------------------------
async def embed_report(report):
    """Run the AI for one report, unless it's already being processed."""
    busy = state.setdefault("busy", set())
    if report["id"] in busy:
        return {"has_photo": bool(report.get("photo_path")), "matches": 0, "seconds": 0, "skipped": True}
    busy.add(report["id"])
    try:
        return await _embed_report(report)
    finally:
        busy.discard(report["id"])


async def _embed_report(report):
    started = time.time()
    embedder = state["embedder"]

    photo = None
    if report.get("photo_path"):
        photo_bytes = await download_photo(report["photo_path"])
        photo = open_photo(io.BytesIO(photo_bytes))

    def run_model():
        image_row = embedder.embed_photos([photo])[0] if photo is not None else None
        text_row = embedder.embed_texts([text_for(report)])[0]
        return image_row, text_row

    async with state["lock"]:
        image_row, text_row = await run_in_threadpool(run_model)

    if len(text_row) != EMBEDDING_SIZE:
        raise HTTPException(500, f"The model makes {len(text_row)} numbers but the database expects "
                                 f"{EMBEDDING_SIZE}. Use the base SigLIP 2 model, or change the columns.")

    preview_path = await upload_preview(report["id"], photo) if photo is not None else None
    await save_embeddings(report["id"], image_row, text_row, preview_path)
    found = await run_matching(report["id"])
    return {"has_photo": photo is not None, "matches": found, "seconds": round(time.time() - started, 2)}


async def embed_missing_reports():
    """Process open reports that haven't been through the AI yet
    (saved while this service was off, or by visitors who can't reach it)."""
    try:
        res = await state["http"].get(
            f"{SUPABASE_URL}/rest/v1/reports",
            params={"embedded_at": "is.null", "status": "eq.open", "order": "created_at.asc",
                    "limit": str(CATCH_UP_LIMIT),
                    "select": "id,user_id,type,name,category,description,photo_path,embedded_at"},
            headers=service_headers())
        res.raise_for_status()
        failures = state.setdefault("failures", {})
        waiting = [r for r in res.json() if failures.get(r["id"], 0) < MAX_TRIES]
        if waiting:
            print(f"Processing {len(waiting)} report(s) waiting for the AI...")
        for report in waiting:
            try:
                result = await embed_report(report)
                if not result.get("skipped"):
                    print(f"  done: {report['name']} ({result['matches']} possible match(es), {result['seconds']} s)")
                failures.pop(report["id"], None)
            except Exception as err:                 # keep going with the others
                failures[report["id"]] = failures.get(report["id"], 0) + 1
                print(f"  skipped {report['id']} (try {failures[report['id']]} of {MAX_TRIES}): "
                      f"{getattr(err, 'detail', err)}")
    except Exception as err:
        print(f"Catch-up couldn't run: {getattr(err, 'detail', None) or repr(err)}")


async def keep_catching_up():
    """At start-up, then every POLL_SECONDS: handle reports still waiting."""
    try:
        await add_missing_previews()
    except Exception as err:
        print(f"Preview catch-up couldn't run: {getattr(err, 'detail', None) or repr(err)}")
    while True:
        await embed_missing_reports()
        await asyncio.sleep(POLL_SECONDS)


# ---------------------------------------------------------------------
# Web addresses (endpoints)
# ---------------------------------------------------------------------
@app.get("/health")
async def health():
    """Quick check that the service is up, e.g. open http://localhost:8001/health"""
    e = state.get("embedder")
    return {"status": "ok" if e else "loading", "model": MODEL_ID,
            "device": e.device if e else None, "embedding_size": EMBEDDING_SIZE}


@app.post("/reports/{report_id}/embed")
async def embed_one(report_id: uuid.UUID, authorization: str = Header(default="")):
    """Called by the website right after a report is saved."""
    # 1. Who is asking?
    token = authorization.removeprefix("Bearer ").strip()
    user = await user_from_token(token) if token else None
    if not user:
        raise HTTPException(401, "Please sign in.")

    # 2. Is it their report?
    report = await load_report(report_id)
    if not report:
        raise HTTPException(404, "Report not found.")
    if report["user_id"] != user.get("id"):
        raise HTTPException(403, "That report isn't yours.")
    if report.get("embedded_at"):
        return {"status": "already done"}

    # 3. Run the AI and save the result
    result = await embed_report(report)
    if result.get("skipped"):
        return {"status": "already running"}
    print(f"Embedded: {report['name']} ({'photo + text' if result['has_photo'] else 'text only'}, "
          f"{result['matches']} possible match(es), {result['seconds']} s)")
    return {"status": "done", **result}
