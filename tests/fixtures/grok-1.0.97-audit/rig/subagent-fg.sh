#!/bin/bash
# M-4044: the main turn waits on a subagent that never finishes (background false); then Escape, and Ctrl+C.
V=$1; W=${2:-120}; KEY=${3:-Escape}
export TOOL_NAME=spawn_subagent
export TOOL_ARGS='{"prompt":"SLOWSUB: work on the slow sample task","description":"Slow sample task","background":false}'
MOCK_LOG=/out/mock-subfg-$V-$W-$KEY.log node /rig/mock.js & sleep 1
. /rig/lib.sh "$V" "$W" /out/$V-subfg-$W-$KEY
start
cap 01-start 8; $T send-keys -t g y; sleep 5
say "use tool please"; cap 10-waiting 8
$T send-keys -t g $KEY; cap 20-key 2
cap 21-key-later 3
$T send-keys -t g $KEY; cap 22-key-twice 2
cap 23-key-twice-later 3
$T kill-server 2>/dev/null
