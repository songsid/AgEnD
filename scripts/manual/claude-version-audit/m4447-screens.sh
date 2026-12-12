#!/bin/bash
# 2.1.346 audit (M-4447): the screens the 2.1.341 → 2.1.346 precheck flagged, captured on both versions.
#   hr   the trust dialog where the repository root is the home folder ("This repository holds your home folder"): HOME is a
#        git repository, launched in <home>/proj/sub; then Down and Enter
#   ad   --add-dir with a folder that was never trusted ("Adding a new directory: …", "Your answer holds for this session"); the
#        launch folder is pre-trusted as AgEnD's preTrust() writes it
#   ro   a Read of a file outside the workspace under --permission-mode default ("Yes, allow reading from …")
#   tp   /teleport typed at the ready prompt on an API-key home ("/teleport needs a Claude subscription")
#   uq   a claude.ai-shaped home (FAKE tokens) whose request gets a 429 with the subscription's unified rate-limit
#        headers (the usage-limit pause: pane frames and the transcript's own records)
#   ts   /teleport on such a home ("Loading cloud sessions…": the cloud API is out of reach, so "Continue this session in
#        the cloud?" can follow only where it is reachable)
# Everything runs inside a loopback-only namespace (`unshare -rn`): the fake tokens and the mock never reach a network.
# Each run has its own tmux directory (mktemp, removed at exit) and capture folder: an earlier or concurrent run's server
# is never used or killed. The captures replace $A/cap/m4447/ only when every case's screen was seen; otherwise they stay
# in the run's own folder and the run exits 1. Needs pass1.sh's onboarded API-key homes ($A/h/k$OLD, $A/h/k$NEW).
#   m4447-screens.sh check <dir>   only the screen checks, on captures already made (<v>-<case>.txt; OLD and NEW set)
set -u
# check <dir>: each case's own screen, on both versions — its outcome after the keys, not just its name typed.
check() {
  local d=$1 v miss=0
  want() { if [ ! -f "$d/$1" ]; then echo "MISSING  $1" >&2; miss=1; elif grep -qE -- "$2" "$d/$1"; then echo "seen     $1"; else echo "NOT SEEN $1: /$2/" >&2; miss=1; fi; }
  for v in ${OLD:?set OLD} ${NEW:?set NEW}; do
    want $v-hr-1-trust.txt '^   Yes, I trust this folder'
    want $v-ad-1-dialog.txt '^ Adding a new directory:$'
    want $v-ro-1-prompt.txt '^   2\. Yes, allow reading from .* during this session$'
    want $v-tp-1-after.txt '/teleport needs a Claude subscription|Continue this session in the cloud\?'
    want $v-uq-2-10s.txt 'Usage limit reached'
    # The transcript's own note (a system record of subtype informational), whatever its key order.
    if [ ! -f "$d/$v-uq-transcript.jsonl" ]; then echo "MISSING  $v-uq-transcript.jsonl" >&2; miss=1
    elif grep -E '"subtype": ?"informational"' "$d/$v-uq-transcript.jsonl" | grep -qF 'Usage limit reached · set to continue automatically'; then echo "seen     $v-uq-transcript.jsonl"
    else echo "NOT SEEN $v-uq-transcript.jsonl: the informational usage-limit note" >&2; miss=1; fi
    want $v-ts-1-after.txt 'Loading cloud sessions…|Continue this session in the cloud\?'
  done
  return $miss
}
if [ "${1:-}" = check ]; then check "${2:?usage: m4447-screens.sh check <dir>}"; exit $?; fi
if [ "${1:-}" != inner ]; then exec unshare -rn bash "$0" inner; fi
ip link set lo up
. "$(dirname "$0")/lib.sh"
nap() { [ -n "${M4447_NO_WAIT:-}" ] || sleep "$1"; }     # tests: no waits
fail=0; bad() { echo "FAIL: $*" >&2; fail=1; }
mkdir -p "$A/cap"
TMUX_TMPDIR=$(mktemp -d "$A/tmux.XXXXXX") || { echo "FAIL: no private tmux directory" >&2; exit 2; }
export TMUX_TMPDIR
out=$(mktemp -d "$A/cap/.m4447.XXXXXX") || { rm -rf "$TMUX_TMPDIR"; echo "FAIL: no capture folder" >&2; exit 2; }
mock=
# Only this run's server (its own TMUX_TMPDIR) and mock; then its tmux directory.
trap 't kill-server 2>/dev/null; [ -n "$mock" ] && kill $mock 2>/dev/null; rm -rf "$TMUX_TMPDIR"' EXIT
for v in $OLD $NEW; do
  [ -x "$A/2.1.$v" ] || bad "no executable binary $A/2.1.$v"
  [ -f "$A/h/k$v/.claude/.claude.json" ] || bad "no onboarded home $A/h/k$v (run pass1.sh first)"
done
[ $fail = 0 ] || exit 2
MOCK_LOG=$out/requests.log python3 -I "$HERE/mockapi.py" "$PORT" > "$out/mock.out" 2>&1 & mock=$!
nap 1
trust() { python3 -I - "$1/.claude/.claude.json" "$2" <<'PY'
import json, sys
p, k = sys.argv[1:]; o = json.load(open(p)); o.setdefault("projects", {}).setdefault(k, {})["hasTrustDialogAccepted"] = True; json.dump(o, open(p, "w"))
PY
}
fresh() { rm -rf "${2:?}"; cp -a "$A/h/k$1" "$2"; }      # fresh <v> <home>: a copy of pass1's onboarded API-key home
grab() { cap "$1" | sed 's/[[:space:]]*$//' > "$out/$2.txt"; }
for v in $OLD $NEW; do
  # hr: HOME is a git repository
  h=$A/h/hr$v; fresh $v "$h"; git -C "$h" init -q; mkdir -p "$h/proj/sub"
  WITHKEY=1 start hr$v 2.1.$v "$h" "$h/proj/sub"
  # ad: --add-dir with an untrusted folder, from a trusted launch folder
  h=$A/h/ad$v; fresh $v "$h"; w=$A/w/ad$v; x=$A/w/adx$v; rm -rf "$w" "$x"; mkdir -p "$w" "$x"; trust "$h" "$w"
  WITHKEY=1 start ad$v 2.1.$v "$h" "$w" --add-dir "$x"
  # ro: a Read outside the workspace, asked (default permission mode)
  h=$A/h/ro$v; fresh $v "$h"; w=$A/w/ro$v; rm -rf "$w" "$A/w/rox$v"; mkdir -p "$w" "$A/w/rox$v"; trust "$h" "$w"
  printf 'outside notes\n' > "$A/w/rox$v/notes.txt"
  WITHKEY=1 start ro$v 2.1.$v "$h" "$w" --permission-mode default
  # tp: /teleport
  h=$A/h/tp$v; fresh $v "$h"; w=$A/w/tp$v; rm -rf "$w"; mkdir -p "$w"; trust "$h" "$w"
  WITHKEY=1 start tp$v 2.1.$v "$h" "$w"
  # uq, ts: a claude.ai-shaped home with FAKE tokens (built at run time), no API key
  for c in uq ts; do
  h=$A/h/$c$v; w=$A/w/$c$v; rm -rf "$h" "$w"; mkdir -p "$h/.claude" "$w"
  tok() { printf 'sk-ant-%s01-%s' "$1" "$(printf 'rig%.0s' $(seq 30))"; }
  printf '{"claudeAiOauth":{"accessToken":"%s","refreshToken":"%s","expiresAt":4102444800000,"scopes":["user:inference","user:profile","user:sessions:claude_code"],"subscriptionType":"max","rateLimitTier":"default_claude_max_20x"}}\n' "$(tok oat)" "$(tok ort)" > "$h/.claude/.credentials.json"
  chmod 600 "$h/.claude/.credentials.json"
  printf '{"hasCompletedOnboarding":true,"lastOnboardingVersion":"2.1.%s","theme":"dark","numStartups":5,"oauthAccount":{"accountUuid":"00000000-0000-4000-8000-000000000001","emailAddress":"rig@example.test","organizationUuid":"00000000-0000-4000-8000-000000000002","organizationName":"rig","organizationRole":"admin","billingType":"stripe_subscription","organizationRateLimitTier":"default_claude_max_20x","userRateLimitTier":"default_claude_max_20x"},"projects":{"%s":{"hasTrustDialogAccepted":true,"hasCompletedProjectOnboarding":true,"allowedTools":[]}}}\n' "$v" "$w" > "$h/.claude/.claude.json"
  start $c$v 2.1.$v "$h" "$w"
  done
done
nap 12
for v in $OLD $NEW; do
  grab hr$v $v-hr-1-trust; grab ad$v $v-ad-1-dialog; grab ro$v $v-ro-0-ready; grab tp$v $v-tp-0-ready; grab uq$v $v-uq-0-ready; grab ts$v $v-ts-0-ready
  keys hr$v Down; keys ts$v -l /teleport
  paste ro$v "READOUT $A/w/rox$v/notes.txt"; keys tp$v -l /teleport; paste uq$v "QUOTA hello"
done
nap 1
for v in $OLD $NEW; do keys ro$v Enter; keys tp$v Enter; keys uq$v Enter; keys ts$v Enter; done
nap 2
for v in $OLD $NEW; do grab hr$v $v-hr-2-accept; keys hr$v Enter; grab uq$v $v-uq-1-2s; done
nap 8
for v in $OLD $NEW; do grab hr$v $v-hr-3-after; grab ro$v $v-ro-1-prompt; grab tp$v $v-tp-1-after; grab uq$v $v-uq-2-10s; grab ts$v $v-ts-1-after; done
# ad: the default answer (Enter), then what follows
for v in $OLD $NEW; do keys ad$v Enter; done; nap 6
for v in $OLD $NEW; do grab ad$v $v-ad-2-after-enter; done
nap 20
for v in $OLD $NEW; do grab uq$v $v-uq-3-30s; grab tp$v $v-tp-2-30s; grab ts$v $v-ts-2-30s; done
for v in $OLD $NEW; do for f in "$A"/h/uq$v/.claude/projects/*/*.jsonl; do [ -f "$f" ] && cp "$f" "$out/$v-uq-transcript.jsonl"; done; done
for v in $OLD $NEW; do for s in hr ad ro tp uq ts; do kill1 $s$v; done; done
grep -h '"last"' "$out/requests.log" 2>/dev/null | grep -c QUOTA | sed 's/^/QUOTA requests: /'
if check "$out"; then rm -rf "$A/cap/m4447"; mv "$out" "$A/cap/m4447"; echo "captures: $A/cap/m4447"
else echo "FAIL: a case's screen was not seen; this run's captures: $out (earlier evidence in $A/cap/m4447 unchanged)" >&2; exit 1; fi
