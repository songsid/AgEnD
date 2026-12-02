#!/bin/bash
# M-4044: a background subagent that never finishes; then what AgEnD's keys meet: idle, Escape, a new message, Ctrl+Q twice.
V=$1; W=${2:-120}
export TOOL_NAME=spawn_subagent
export TOOL_ARGS='{"prompt":"SLOWSUB: work on the slow sample task","description":"Slow sample task","background":true}'
MOCK_LOG=/out/mock-sub-$V-$W.log node /rig/mock.js & sleep 1
. /rig/lib.sh "$V" "$W" /out/$V-sub-$W
start
cap 01-start 8; $T send-keys -t g y; sleep 5
say "use tool please"; cap 10-subagent-running 8
cap 11-idle-later 6
$T send-keys -t g Escape; cap 20-escape 2
$T send-keys -t g Escape; cap 21-escape-twice 2
say "next sample message"; cap 30-new-message 5
$T send-keys -t g C-q; sleep 0.2; $T send-keys -t g C-q; cap 40-quit 3
cap 41-quit-later 3
$T kill-server 2>/dev/null
