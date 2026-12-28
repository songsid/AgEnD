#!/bin/bash
# S-974: the Chromium the capture uses, with its own sandbox ON.
# The 2.5 branch's smoke fixture always starts its browser with --no-sandbox. This team's containers never run a
# browser that way, and that branch is not ours to change, so the fixture is given this program as its browser: it
# takes that one switch out and starts the real Chromium with everything else as it was given.
# One line per start goes to /out, so a run shows that the switch never reached Chromium.
real=/browsers/chromium-1255/chrome-linux64/chrome
args=() dropped=0
for arg in "$@"; do
  if [ "$arg" = "--no-sandbox" ]; then dropped=$((dropped + 1)); else args+=("$arg"); fi
done
left=0
for arg in "${args[@]}"; do case "$arg" in *no-sandbox*|*disable-setuid-sandbox*|*disable-web-security*) left=$((left + 1)) ;; esac; done
printf '%s set=%s switches=%d --no-sandbox taken out=%d sandbox-off switches left=%d\n' "$(date -u +%H:%M:%S)" "${SET:-?}" "${#args[@]}" "$dropped" "$left" >> /out/chromium-starts.txt 2>/dev/null || true
exec "$real" "${args[@]}"
