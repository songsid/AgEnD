#!/bin/bash
# M-4044: Ctrl+C on a turn waiting for a subagent, then one answer to "Stop them?": what happens to the turn and the subagent.
V=$1; W=120; ANS=$2
export TOOL_NAME=spawn_subagent
export TOOL_ARGS='{"prompt":"SLOWSUB: work on the slow sample task","description":"Slow sample task","background":false}'
MOCK_LOG=/out/mock-ans-$V-$ANS.log node /rig/mock.js & sleep 1
. /rig/lib.sh "$V" "$W" /out/$V-ans-$ANS
start
cap 01-start 8; $T send-keys -t g y; sleep 5
say "use tool please"; cap 10-waiting 8
$T send-keys -t g C-c; cap 20-dialog 2
case "$ANS" in
  stop) $T send-keys -t g 1; sleep 0.3; $T send-keys -t g Enter ;;
  enter) $T send-keys -t g Enter ;;
  esc) $T send-keys -t g Escape ;;
esac
cap 30-answered 3
cap 31-later 5
$T kill-server 2>/dev/null
