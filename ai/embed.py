"""
Find and Back AI – Part 6: turning photos and text into embeddings
=====================================================================

An "embedding" is a list of numbers (768 for this model) that describes
what's in a photo or a piece of text. Photos of the same item get similar
lists, so we can compare items by comparing their numbers.

The model is SigLIP 2 by Google. It was trained on photos AND their
captions, so photos and text land in the same "space": a typed
description ("brown leather wallet") can be compared with a photo.

How to run (inside the ai folder, after setup.command has been run):

    python embed.py download                      # download the model (once)
    python embed.py one test-photos/keys-1.jpg    # look at one embedding
    python embed.py compare test-photos           # compare all photos
    python embed.py search test-photos "brown leather wallet"

Part 7 will import the Embedder class from this file to build the web
service the website talks to.
"""

import argparse
import itertools
import os
import re
import sys
import time
from pathlib import Path

# The model to use. "base" is small and quick. For better accuracy (but
# about 3-4 times slower and bigger) try "google/siglip2-so400m-patch14-384":
#     FAB_MODEL=google/siglip2-so400m-patch14-384 python embed.py compare test-photos
MODEL_ID = os.environ.get("FAB_MODEL", "google/siglip2-base-patch16-224")

PHOTO_TYPES = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"}


# ---------------------------------------------------------------------
# Loading photos
# ---------------------------------------------------------------------
def open_photo(path):
    """Open a photo, turn it the right way up, and make it plain RGB."""
    from PIL import Image, ImageOps

    # iPhone photos are often HEIC. pillow-heif teaches Pillow to read them.
    try:
        from pillow_heif import register_heif_opener
        register_heif_opener()
    except ImportError:
        pass

    image = Image.open(path)
    image = ImageOps.exif_transpose(image)   # phones store a "rotate me" flag
    return image.convert("RGB")


def find_photos(folder):
    """All photo files in a folder, sorted by name."""
    folder = Path(folder)
    if not folder.is_dir():
        sys.exit(f"Folder not found: {folder}")
    photos = sorted(p for p in folder.iterdir()
                    if p.suffix.lower() in PHOTO_TYPES and not p.name.startswith("."))
    if not photos:
        sys.exit(f"No photos in {folder}. Put some .jpg / .png / .heic files there first.")
    return photos


# ---------------------------------------------------------------------
# The AI model
# ---------------------------------------------------------------------
def pick_device():
    """Use the Mac's graphics chip (MPS) if there is one, else the CPU."""
    import torch
    if torch.backends.mps.is_available():
        return "mps"
    if torch.cuda.is_available():
        return "cuda"
    return "cpu"


class Embedder:
    """Loads SigLIP 2 once, then turns photos and texts into embeddings."""

    def __init__(self, model_id=MODEL_ID, device=None, show_progress=False):
        import torch
        from transformers import AutoModel, AutoProcessor
        from transformers.utils import logging as hf_logging

        # Hide the library's technical chatter; keep the download bar only
        # when asked (the first download is worth watching).
        hf_logging.set_verbosity_error()
        if not show_progress:
            hf_logging.disable_progress_bar()

        self.torch = torch
        self.model_id = model_id
        self.device = device or pick_device()

        started = time.time()
        # The first time, these download the model (1-2 GB) into
        # ~/.cache/huggingface. After that they load from disk.
        self.processor = AutoProcessor.from_pretrained(model_id)
        self.model = AutoModel.from_pretrained(model_id).to(self.device).eval()
        self.load_seconds = time.time() - started

    # Different versions of the transformers library hand back the result
    # in different wrappers. This always gives us the plain numbers.
    def _as_tensor(self, output):
        torch = self.torch
        if isinstance(output, torch.Tensor):
            return output
        if getattr(output, "pooler_output", None) is not None:
            return output.pooler_output
        if isinstance(output, (tuple, list)):
            return output[1] if len(output) > 1 else output[0]
        raise TypeError(f"Unexpected model output: {type(output)}")

    # Scale every embedding to length 1, so comparing two of them is just
    # a dot product (this is "cosine similarity").
    def _normalise(self, vectors):
        return vectors / vectors.norm(p=2, dim=-1, keepdim=True)

    def embed_photos(self, photos, batch_size=8):
        """photos: list of PIL images. Returns one row of numbers per photo."""
        torch = self.torch
        rows = []
        for start in range(0, len(photos), batch_size):
            batch = photos[start:start + batch_size]
            inputs = self.processor(images=batch, return_tensors="pt").to(self.device)
            with torch.no_grad():
                out = self.model.get_image_features(**inputs)
            rows.append(self._normalise(self._as_tensor(out).float()).cpu())
        return torch.cat(rows)

    def embed_texts(self, texts):
        """texts: list of strings. Returns one row of numbers per text."""
        torch = self.torch
        # The processor lowercases and pads to 64 tokens, which SigLIP needs.
        inputs = self.processor(text=texts, padding="max_length", max_length=64,
                                truncation=True, return_tensors="pt").to(self.device)
        with torch.no_grad():
            out = self.model.get_text_features(**inputs)
        return self._normalise(self._as_tensor(out).float()).cpu()

    def text_photo_chance(self, text_rows, photo_rows):
        """How likely (0-1) each photo matches each text, using the scale and
        offset the model learned in training. Rows = photos, columns = texts."""
        torch = self.torch
        scale = self.model.logit_scale.detach().float().cpu().exp()
        bias = self.model.logit_bias.detach().float().cpu()
        return torch.sigmoid(photo_rows @ text_rows.T * scale + bias)


def similarity(a, b):
    """Cosine similarity of every row in a with every row in b (-1 to 1)."""
    return a @ b.T


def item_name(path):
    """'keys-2.jpg', 'keys2.jpg', 'keys_2.jpg' and 'keys (2).jpg' -> 'keys'.
    Photos sharing a name apart from the number at the end are treated as
    the same item in the compare test."""
    stem = Path(path).stem.lower().strip()
    name = re.sub(r"[\s_\-]*\(?\d+\)?$", "", stem).strip(" _-")
    return name or stem


# ---------------------------------------------------------------------
# Commands
# ---------------------------------------------------------------------
def cmd_download(args):
    print(f"Downloading / checking the model: {MODEL_ID}")
    print("The first time this is about 1-2 GB, so it can take a few minutes...")
    e = Embedder(show_progress=True)
    print(f"Ready. Loaded in {e.load_seconds:.1f} s, running on: {e.device.upper()}")


def cmd_one(args):
    e = Embedder()
    started = time.time()
    row = e.embed_photos([open_photo(args.photo)])[0]
    print(f"\nPhoto: {args.photo}")
    print(f"Embedding length: {len(row)} numbers   (made in {time.time() - started:.2f} s on {e.device.upper()})")
    print("First 10 numbers:", ", ".join(f"{v:+.3f}" for v in row[:10].tolist()))
    print("This list is the photo's 'fingerprint'. Similar items get similar lists.")


def cmd_compare(args):
    photos = find_photos(args.folder)
    names = [p.name for p in photos]
    print(f"Comparing {len(photos)} photos in {args.folder} ...")

    e = Embedder()
    started = time.time()
    rows = e.embed_photos([open_photo(p) for p in photos])
    took = time.time() - started
    sims = similarity(rows, rows)

    # 1. The full table. Columns are numbered to keep it narrow:
    #    column 3 is the photo on row 3.
    width = min(max(len(n) for n in names), 22)
    print("\nSimilarity of every photo with every other (1.00 = identical):\n")
    print(" " * (width + 6) + " ".join(f"{k:>5}" for k in range(1, len(names) + 1)))
    for i, name in enumerate(names):
        cells = " ".join("    -" if i == j else f"{sims[i, j].item():5.2f}" for j in range(len(names)))
        print(f"{i + 1:>3}. {name[:width]:<{width}}  {cells}")

    # 2. Each photo's closest match
    print("\nClosest match for each photo:")
    groups = [item_name(p) for p in photos]
    found_twin = 0
    has_twin = 0
    for i, name in enumerate(names):
        order = sims[i].clone()
        order[i] = -2                         # don't match a photo with itself
        j = int(order.argmax())
        same = groups[i] == groups[j]
        twin_exists = groups.count(groups[i]) > 1
        if twin_exists:
            has_twin += 1
            found_twin += same
        mark = ("  correct" if same else "  WRONG item") if twin_exists else ""
        print(f"  {name:<{width}} -> {names[j]:<{width}}  {sims[i, j].item():.2f}{mark}")

    # 3. Same item vs different items
    same_scores, diff_scores = [], []
    for i, j in itertools.combinations(range(len(names)), 2):
        (same_scores if groups[i] == groups[j] else diff_scores).append(sims[i, j].item())
    print()
    if same_scores and diff_scores:
        avg_same = sum(same_scores) / len(same_scores)
        avg_diff = sum(diff_scores) / len(diff_scores)
        print(f"Average score, SAME item:       {avg_same:.2f}   ({len(same_scores)} pairs)")
        print(f"Average score, DIFFERENT items: {avg_diff:.2f}   ({len(diff_scores)} pairs)")
        print(f"Lowest same-item score {min(same_scores):.2f} vs highest different-item score {max(diff_scores):.2f}")
        print(f"\n{found_twin} of {has_twin} photos picked another photo of the SAME item as their closest match.")
        if min(same_scores) > max(diff_scores):
            print("Every same-item pair scored above every different-item pair. The AI separated them perfectly.")
    else:
        print("Tip: name photos like keys-1.jpg, keys-2.jpg, wallet-1.jpg ... so the test can tell")
        print("which photos show the same item and score how well the AI does.")
    print(f"\n(Made {len(photos)} embeddings in {took:.1f} s on {e.device.upper()})")


def cmd_search(args):
    photos = find_photos(args.folder)
    e = Embedder()
    photo_rows = e.embed_photos([open_photo(p) for p in photos])
    # This sentence pattern is what the model saw most during training
    text_rows = e.embed_texts([f"This is a photo of {args.text}."])
    scores = similarity(photo_rows, text_rows)[:, 0]
    chances = e.text_photo_chance(text_rows, photo_rows)[:, 0]

    print(f'\nPhotos ranked for: "{args.text}"\n')
    print(f"  {'photo':<28}{'score':>7}{'chance':>9}")
    for i in scores.argsort(descending=True).tolist():
        print(f"  {photos[i].name:<28}{scores[i].item():7.3f}{chances[i].item():8.0%}")
    print("\nText-to-photo scores are naturally much lower than photo-to-photo ones;")
    print("what matters is the ORDER. 'chance' is the model's own 0-100% estimate.")


def main():
    parser = argparse.ArgumentParser(description="Find and Back AI – photo and text embeddings (Part 6)")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("download", help="download the model (needed once)").set_defaults(run=cmd_download)

    p = sub.add_parser("one", help="show the embedding of one photo")
    p.add_argument("photo")
    p.set_defaults(run=cmd_one)

    p = sub.add_parser("compare", help="compare all photos in a folder")
    p.add_argument("folder", nargs="?", default="test-photos")
    p.set_defaults(run=cmd_compare)

    p = sub.add_parser("search", help="rank photos in a folder by a text description")
    p.add_argument("folder")
    p.add_argument("text")
    p.set_defaults(run=cmd_search)

    args = parser.parse_args()
    args.run(args)


if __name__ == "__main__":
    main()
