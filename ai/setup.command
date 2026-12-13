#!/bin/bash
# Find and Back AI – Part 6 setup. Double-click this file in Finder.
# It makes a private Python environment in this folder (.venv), installs the
# AI packages, and downloads the SigLIP 2 model. Takes 5-15 minutes the first time.

cd "$(dirname "$0")" || exit 1
export PYTORCH_ENABLE_MPS_FALLBACK=1
echo "=== Find and Back AI – setting up the photo AI ==="
echo

# Find a Python that is version 3.10 or newer
PY=""
for candidate in python3.13 python3.12 python3.11 python3.10 python3; do
  if command -v "$candidate" >/dev/null 2>&1 && \
     "$candidate" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' 2>/dev/null; then
    PY="$candidate"; break
  fi
done
if [ -z "$PY" ]; then
  echo "This needs Python 3.10 or newer, and your Mac only has: $(python3 --version 2>&1)"
  echo "Install the latest Python from https://www.python.org/downloads/ ,"
  echo "then double-click setup.command again."
  read -r -p "Press Enter to close this window."
  exit 1
fi
echo "Using $($PY --version)"

# 1. Private environment, so these packages don't mix with anything else on the Mac
if [ ! -d .venv ]; then
  "$PY" -m venv .venv || { read -r -p "Couldn't create the environment. Press Enter to close."; exit 1; }
fi
source .venv/bin/activate

# 2. Install the packages (about 1 GB)
echo; echo "Installing packages (a few minutes)..."
python -m pip install --upgrade pip --quiet
pip install -r requirements.txt || { echo; read -r -p "Installing failed (see the message above). Press Enter to close."; exit 1; }

# 3. Download the model (about 1-2 GB, saved in ~/.cache/huggingface)
echo; python embed.py download || { echo; read -r -p "Downloading the model failed (see above). Press Enter to close."; exit 1; }

echo
echo "=== All set! ==="
echo "Next: put your test photos in the test-photos folder, then double-click run-test.command"
read -r -p "Press Enter to close this window."
