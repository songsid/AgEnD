#!/bin/bash
# One turn, to learn the tool list grok sends (names logged by the mock).
V=$1; W=120
SCHEMA_LOG=/out/schema-$V.jsonl MOCK_LOG=/out/mock-tools-$V.log node /rig/mock.js & sleep 1
. /rig/lib.sh "$V" "$W" /out/$V-tools
start
cap 01-start 8; $T send-keys -t g y; sleep 5
say "hello"; cap 02-reply 6
$T kill-server 2>/dev/null
