"""
Find and Back AI – Part 8: scoring possible matches
=====================================================================

The database (match_candidates in supabase/part8-matching.sql) finds
lost/found pairs that COULD be the same item: opposite type, same category,
plausible dates, not too far apart. It also measures how alike they are
with pgvector. This file turns those raw numbers into one score from
0 to 1 and decides which pairs are worth showing to people.

The score has three parts:

  looks  (65%)  photo vs photo, description vs photo, description vs description
  place  (25%)  1.0 when the areas overlap, lower the further apart they are
  timing (10%)  1.0 when found soon after being lost, lower as days pass

The numbers below are starting values from our first tests (Part 6:
same item ~0.86, different items ~0.48). Tune them as real reports come in:
run  python matching.py rescore  to see every pair's scores again.
"""

import math

# ---------------------------------------------------------------------
# Settings you can tune
# ---------------------------------------------------------------------
WEIGHT_LOOKS = 0.65
WEIGHT_PLACE = 0.25
WEIGHT_TIMING = 0.10

SHOW_AT = 0.55            # pairs scoring at least this are shown as "possible matches"
MIN_LOOKS = 0.35          # ...and must look at least this alike (place and time alone aren't enough)

# Photo vs photo: below "different" counts as 0, above "same" counts as 1
PHOTO_DIFFERENT, PHOTO_SAME = 0.55, 0.85
# Description vs description (two typed texts)
TEXT_DIFFERENT, TEXT_SAME = 0.60, 0.92

PLACE_HALF_KM = 2.0       # areas this far apart score 0.5 for place
TIMING_HALF_DAYS = 10     # found this many days after the lost window scores 0.5


# ---------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------
def scale_between(value, low, high):
    """Map value onto 0-1: low or less -> 0, high or more -> 1."""
    if value is None:
        return None
    return max(0.0, min(1.0, (value - low) / (high - low)))


def sigmoid(x):
    return 1 / (1 + math.exp(-x))


def half_life(amount, half):
    """1.0 at 0, 0.5 at `half`, then keeps halving."""
    return 0.5 ** (amount / half)


# ---------------------------------------------------------------------
# The score for one candidate pair
# ---------------------------------------------------------------------
def score_pair(c, logit_scale, logit_bias):
    """c is one row from match_candidates. logit_scale and logit_bias are
    the model's own settings for turning description-vs-photo similarity
    into a 0-1 chance (photo-vs-text numbers are naturally much smaller
    than photo-vs-photo, so they need this conversion)."""

    # 1. Looks
    photo = scale_between(c.get("image_image"), PHOTO_DIFFERENT, PHOTO_SAME)
    text = scale_between(c.get("text_text"), TEXT_DIFFERENT, TEXT_SAME)
    cross_values = [v for v in (c.get("losttext_image"), c.get("foundtext_image")) if v is not None]
    cross = max(sigmoid(v * logit_scale + logit_bias) for v in cross_values) if cross_values else None

    # Use whatever we have. Both photos: trust photo-vs-photo most.
    # Only one photo: rely on description-vs-photo. No photos: text only.
    if photo is not None:
        parts = [(photo, 0.6), (cross, 0.2), (text, 0.2)]
    elif cross is not None:
        parts = [(cross, 0.7), (text, 0.3)]
    else:
        parts = [(text, 1.0)]
    parts = [(v, w) for v, w in parts if v is not None]
    looks = sum(v * w for v, w in parts) / sum(w for _, w in parts) if parts else 0.0

    # 2. Place and 3. timing
    place = half_life((c.get("gap_m") or 0) / 1000, PLACE_HALF_KM)
    timing = half_life(c.get("days_after") or 0, TIMING_HALF_DAYS)

    score = WEIGHT_LOOKS * looks + WEIGHT_PLACE * place + WEIGHT_TIMING * timing
    return {
        "score": round(score, 4),
        "looks": round(looks, 4),
        "place": round(place, 4),
        "timing": round(timing, 4),
        "show": score >= SHOW_AT and looks >= MIN_LOOKS,
        "details": {
            "photo_vs_photo": c.get("image_image"),
            "lost_text_vs_found_photo": c.get("losttext_image"),
            "found_text_vs_lost_photo": c.get("foundtext_image"),
            "text_vs_text": c.get("text_text"),
            "gap_m": c.get("gap_m"),
            "days_after": c.get("days_after"),
        },
    }


def model_logits(embedder):
    """Read the model's scale and offset for description-vs-photo chances."""
    m = embedder.model
    return float(m.logit_scale.detach().float().exp()), float(m.logit_bias.detach().float())


# ---------------------------------------------------------------------
# Command line: re-score everything (for tuning the settings above)
# ---------------------------------------------------------------------
if __name__ == "__main__":
    import sys
    if len(sys.argv) < 2 or sys.argv[1] != "rescore":
        sys.exit("Usage: python matching.py rescore   (needs ai/.env, like server.py)")
    import asyncio
    import server   # reuses the settings and Supabase helpers
    asyncio.run(server.rescore_everything())
