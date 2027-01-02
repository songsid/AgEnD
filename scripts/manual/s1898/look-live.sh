#!/bin/bash
# S-1898: pictures of the preview that is already running on 48998; starts no server. Run inside agend-lock. usage: look-live.sh <out folder> <widths, comma separated>
set -u
REPO=/home/han/Projects/AgEnD-s1898; OUT=${1:?out folder}; export WIDTHS=${2:?widths}
export CHROME=/home/han/.cache/rig-browsers/1248/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell
[ -x "$CHROME" ] || { echo "no browser"; exit 2; }; [ ! -e "$OUT" ] || { echo "$OUT exists"; exit 2; }
mkdir -p "$OUT/home/.local/share"; ln -s /home/han/.local/share/fonts "$OUT/home/.local/share/fonts"
cd "$REPO" || exit 2
HOME=$OUT/home REPO=$REPO OUT=$OUT URL=http://127.0.0.1:48998/try timeout 100 node --import tsx scripts/manual/s1898/look.mts 2>&1 | tee "$OUT/look.log"
exit "${PIPESTATUS[0]}"
