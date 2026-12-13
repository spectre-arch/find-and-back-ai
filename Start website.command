#!/bin/bash
# Find and Back AI – starts the local website server.
# Double-click this file in Finder. A Terminal window opens and the site
# runs at http://localhost:8000 . Close that window (or press Ctrl + C)
# to stop the server.

cd "$(dirname "$0")" || exit 1
echo "Starting Find and Back AI at http://localhost:8000"
echo "Leave this window open while you use the site. Press Ctrl + C to stop."
echo
open "http://localhost:8000" &
python3 -m http.server 8000
