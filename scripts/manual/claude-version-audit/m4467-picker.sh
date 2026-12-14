#!/bin/bash
# M-4467 (2): the /effort picker's session-only path, and whether another running session on the same profile follows a
# saved /effort. Launched as AgEnD launches one (`--settings <file>` with a statusLine command that keeps the CLI's JSON,
# as AgEnD's statusline.json does).
#   pick      --effort high; `/effort`, Enter (the picker), Left (one level down), `s` (this session only): settings.json
#             must stay {}, the statusline must report medium
#   pick2     no --effort; `/effort`, Enter, Right twice, `s`: settings.json {}, the statusline names the new level
#   live-a/b  two sessions on one home, no --effort; a types `/effort low` (saved); then b's statusline and picker: does a
#             running session follow the file?
# Isolation as m4467-effort.sh: `unshare -rn`, a fake key against mockapi.py, a private tmux directory, scratch homes.
#   AUDIT_DIR=<scratch> CLAUDE_BIN=<claude binary> m4467-picker.sh
set -u
if [ "${1:-}" != inner ]; then exec unshare -rn bash "$0" inner; fi
ip link set lo up
A=${AUDIT_DIR:?set AUDIT_DIR to a scratch directory}
BIN=${CLAUDE_BIN:?set CLAUDE_BIN to the claude binary}
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
PORT=${PORT:-18467}
KEY="sk-ant-api03-$(printf 'test%.0s' $(seq 22))-testtestAA"
mkdir -p "$A"
TMUX_TMPDIR=$(mktemp -d "$A/tmux.XXXXXX") || exit 2
export TMUX_TMPDIR
out=$(mktemp -d "$A/m4467p.XXXXXX") || exit 2
mock=
t() { env -u TMUX tmux -L m4467 "$@"; }
trap 't kill-server 2>/dev/null; [ -n "$mock" ] && kill $mock 2>/dev/null; rm -rf "$TMUX_TMPDIR"' EXIT
MOCK_LOG=$out/requests.log python3 -I "$HERE/mockapi.py" "$PORT" > "$out/mock.out" 2>&1 & mock=$!
sleep 1
home() {   # home <home>: onboarded, key approved, workspace trusted; settings.json {}
  local h=$A/h/$1 w=$A/w/$1
  rm -rf "$h" "$w"; mkdir -p "$h/.claude" "$w"
  python3 -I - "$h/.claude/.claude.json" "$w" "${KEY: -20}" <<'PY'
import json, sys
p, w, k = sys.argv[1:]
json.dump({"hasCompletedOnboarding": True, "theme": "dark", "customApiKeyResponses": {"approved": [k], "rejected": []},
           "projects": {w: {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True}}}, open(p, "w"))
PY
  printf '{}\n' > "$h/.claude/settings.json"
}
start() {   # start <session> <home> [args...]: its own flag settings with a statusLine that keeps the JSON in <session>.sl.json
  local s=$1 c=$2; shift 2
  local h=$A/h/$c w=$A/w/$c fs=$A/w/$s.flag-settings.json
  printf '{"skipDangerousModePermissionPrompt": true, "statusLine": {"type": "command", "command": "cat > %s"}}\n' "$out/$s.sl.json" > "$fs"
  local envs="HOME=$h CLAUDE_CONFIG_DIR=$h/.claude XDG_CONFIG_HOME=$h/.config XDG_DATA_HOME=$h/.local/share XDG_CACHE_HOME=$h/.cache XDG_STATE_HOME=$h/.local/state DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_TELEMETRY=1 DISABLE_ERROR_REPORTING=1 ANTHROPIC_BASE_URL=http://127.0.0.1:$PORT ANTHROPIC_API_KEY=$KEY TERM=xterm-256color"
  t new-session -d -s "$s" -x 160 -y 50 -c "$w" "env -i PATH=/usr/bin:/bin $envs $BIN --settings $fs $* ; echo EXITED rc=\$?; sleep 3600"
}
grab() { t capture-pane -p -t "$1" | sed 's/[[:space:]]*$//' > "$out/$2.txt"; }
level() { python3 -I -c 'import json,sys; d=json.load(open(sys.argv[1])); print((d.get("effort") or {}).get("level"))' "$out/$1.sl.json" 2>/dev/null || echo "(no statusline)"; }
picker() {  # picker <session> <label> <keys...>: open /effort's picker, press the keys, then `s`; capture each step
  local s=$1 l=$2; shift 2
  t send-keys -t "$s" -l "/effort"; sleep 1; t send-keys -t "$s" Enter; sleep 2; grab "$s" "$l-1-picker"
  for k in "$@"; do t send-keys -t "$s" "$k"; sleep 0.5; done; grab "$s" "$l-2-moved"
  t send-keys -t "$s" -l s; sleep 3; grab "$s" "$l-3-after"
}
home pick; home pick2; home live
start pick pick --effort high
start pick2 pick2
start live-a live; start live-b live
sleep 8
for s in pick pick2 live-a live-b; do grab $s $s-0-ready; done
picker pick pick Left
picker pick2 pick2 Right Right
cp "$A/h/pick/.claude/settings.json" "$out/pick-settings.json"; cp "$A/h/pick2/.claude/settings.json" "$out/pick2-settings.json"
echo "live-b before: $(level live-b)" > "$out/live.txt"
t send-keys -t live-a -l "/effort low"; sleep 1; t send-keys -t live-a Enter; sleep 4; grab live-a live-a-1-after
cp "$A/h/live/.claude/settings.json" "$out/live-settings.json"
# b: nudge a redraw (an empty Enter is a no-op at an empty prompt), then its statusline and its picker
t send-keys -t live-b Enter; sleep 4; echo "live-b after a's save: $(level live-b)" >> "$out/live.txt"
t send-keys -t live-b -l "/effort"; sleep 1; t send-keys -t live-b Enter; sleep 2; grab live-b live-b-1-picker; t send-keys -t live-b Escape
for c in pick pick2; do echo "== $c: settings.json after the picker's s"; cat "$out/$c-settings.json"; echo "statusline level: $(level $c)"; grep -m2 -iE "effort|session" "$out/$c-3-after.txt"; done
echo "== live: settings.json after a's /effort low"; cat "$out/live-settings.json"; cat "$out/live.txt"; grep -m3 -E "low|medium|high|▲" "$out/live-b-1-picker.txt"
echo "captures: $out"
