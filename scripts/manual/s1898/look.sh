#!/bin/bash
# S-1898: starts the sample server on a loopback port, takes the pictures, stops it. Run inside agend-lock. usage: look.sh <out folder>
set -u
REPO=/home/han/Projects/AgEnD-s1898; OUT=${1:?out folder}; PORT=48996
export CHROME=/home/han/.cache/rig-browsers/1248/chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell
[ -x "$CHROME" ] || { echo "no browser"; exit 2; }; [ ! -e "$OUT" ] || { echo "$OUT exists"; exit 2; }
(exec 3<>/dev/tcp/127.0.0.1/$PORT) 2>/dev/null && { echo "port $PORT is taken"; exit 2; }
mkdir -p "$OUT/home/.local/share"; ln -s /home/han/.local/share/fonts "$OUT/home/.local/share/fonts"
[ -n "$(HOME=$OUT/home fc-list :lang=zh-tw file)" ] || { echo "no Chinese fonts"; exit 2; }
cd "$REPO" || exit 2
REPO=$REPO HOURS=0.1 node --import tsx scripts/manual/s1898/serve.mts $PORT > "$OUT/serve.log" 2>&1 & S=$!
trap 'kill $S 2>/dev/null; wait $S 2>/dev/null' EXIT
for _ in $(seq 100); do grep -q "PREVIEW READY" "$OUT/serve.log" && break; kill -0 $S 2>/dev/null || break; sleep 0.2; done
grep -q "PREVIEW READY" "$OUT/serve.log" || { echo "server not ready"; head -c 1500 "$OUT/serve.log"; exit 2; }
HOME=$OUT/home REPO=$REPO OUT=$OUT URL=http://127.0.0.1:$PORT/try timeout --foreground 150 node --import tsx scripts/manual/s1898/look.mts 2>&1 | tee "$OUT/look.log"
exit "${PIPESTATUS[0]}"
