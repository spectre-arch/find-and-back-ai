#!/bin/bash
# Find and Back AI – starts the AI service (Part 7). Double-click in Finder.
# Keep this window open while using the website; close it to stop the AI.

cd "$(dirname "$0")" || exit 1
export PYTORCH_ENABLE_MPS_FALLBACK=1

if [ ! -d .venv ]; then
  echo "Run setup.command first (double-click it)."
  read -r -p "Press Enter to close."; exit 1
fi

# First time: make the private settings file from the template
if [ ! -f .env ]; then
  cp .env.example .env
  echo "Created ai/.env. Open it in TextEdit, paste your Supabase SECRET key"
  echo "where it says paste-your-secret-key-here, save, then run this again."
  open -e .env
  read -r -p "Press Enter to close."; exit 0
fi
if grep -q "paste-your-secret-key-here" .env; then
  echo "ai/.env still needs your Supabase SECRET key. Opening it for you..."
  open -e .env
  read -r -p "Paste the key, save the file, then press Enter to continue: "
fi

source .venv/bin/activate
echo "Checking packages..."
pip install -q -r requirements.txt || { read -r -p "Installing failed (see above). Press Enter to close."; exit 1; }

echo "Starting the AI service on http://localhost:8001  (close this window to stop it)"
echo
uvicorn server:app --host 127.0.0.1 --port 8001
read -r -p "The AI service stopped. Press Enter to close."
