#!/bin/bash
# Find and Back AI – Part 6 test. Double-click this file in Finder.
# Compares every photo in test-photos with every other and shows how well
# the AI tells the same item apart from different items.

cd "$(dirname "$0")" || exit 1
export PYTORCH_ENABLE_MPS_FALLBACK=1
if [ ! -d .venv ]; then
  echo "Run setup.command first (double-click it)."
  read -r -p "Press Enter to close."; exit 1
fi
source .venv/bin/activate
# Show the results here AND save a copy in test-results.txt
python embed.py compare test-photos 2>&1 | tee test-results.txt

echo
echo "Want to try a text search? Type a description (e.g. brown leather wallet),"
read -r -p "or just press Enter to finish: " QUERY
if [ -n "$QUERY" ]; then
  python embed.py search test-photos "$QUERY" 2>&1 | tee -a test-results.txt
fi
echo
read -r -p "Press Enter to close this window."
