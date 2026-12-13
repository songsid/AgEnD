#!/bin/bash
# M-4467: what Claude Code's /effort writes, and where. Each case is a scratch home (its own CLAUDE_CONFIG_DIR, standing in
# for a credential profile) and a fresh session launched as AgEnD launches one (`--settings <file>`, the per-agent flag
# settings); after `/effort <level>` the case's settings.json (the profile's) is saved beside its pane.
#   unset     no --effort (an AgEnD agent with no effort set), then /effort medium
#   flag      --effort high (an AgEnD agent with one set), then /effort low
#   fs        effortLevel "high" in the --settings file instead of --effort (a candidate fix), then /effort low
#   env       CLAUDE_CODE_EFFORT_LEVEL=high (another candidate), then /effort low
#   after     a second session on the "unset" case's home, no --effort, after that /effort: the level it starts at
# Everything runs inside a loopback-only namespace (`unshare -rn`) with a fake key against mockapi.py; its own tmux
# directory (mktemp, removed at exit). Nothing outside $AUDIT_DIR is read or written.
#   AUDIT_DIR=<scratch> CLAUDE_BIN=<claude binary> m4467-effort.sh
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
out=$(mktemp -d "$A/m4467.XXXXXX") || exit 2
mock=
t() { env -u TMUX tmux -L m4467 "$@"; }
trap 't kill-server 2>/dev/null; [ -n "$mock" ] && kill $mock 2>/dev/null; rm -rf "$TMUX_TMPDIR"' EXIT
MOCK_LOG=$out/requests.log python3 -I "$HERE/mockapi.py" "$PORT" > "$out/mock.out" 2>&1 & mock=$!
sleep 1
# home <case>: onboarded, the key approved and the workspace trusted, as AgEnD's preTrust leaves them; settings.json {}.
home() {
  local h=$A/h/$1 w=$A/w/$1 fx=${2:-}
  rm -rf "$h" "$w"; mkdir -p "$h/.claude" "$w"
  python3 -I - "$h/.claude/.claude.json" "$w" "${KEY: -20}" <<'PY'
import json, sys
p, w, k = sys.argv[1:]
json.dump({"hasCompletedOnboarding": True, "theme": "dark", "customApiKeyResponses": {"approved": [k], "rejected": []},
           "projects": {w: {"hasTrustDialogAccepted": True, "hasCompletedProjectOnboarding": True}}}, open(p, "w"))
PY
  printf '{}\n' > "$h/.claude/settings.json"
  # The per-agent flag settings AgEnD passes (--settings): its own keys only, plus the case's extra JSON members.
  printf '{"skipDangerousModePermissionPrompt": true%s}\n' "$fx" > "$A/w/$1.flag-settings.json"
}
start() {   # start <session> <case-home> [args...]   env: XENV=<extra env assignments>
  local s=$1 c=$2; shift 2
  local h=$A/h/$c w=$A/w/$c
  local envs="HOME=$h CLAUDE_CONFIG_DIR=$h/.claude XDG_CONFIG_HOME=$h/.config XDG_DATA_HOME=$h/.local/share XDG_CACHE_HOME=$h/.cache XDG_STATE_HOME=$h/.local/state DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_TELEMETRY=1 DISABLE_ERROR_REPORTING=1 ANTHROPIC_BASE_URL=http://127.0.0.1:$PORT ANTHROPIC_API_KEY=$KEY TERM=xterm-256color ${XENV:-}"
  t new-session -d -s "$s" -x 160 -y 50 -c "$w" "env -i PATH=/usr/bin:/bin $envs $BIN --settings $A/w/$c.flag-settings.json $* ; echo EXITED rc=\$?; sleep 3600"
}
grab() { t capture-pane -p -t "$1" | sed 's/[[:space:]]*$//' > "$out/$2.txt"; }
effort() {  # effort <session> <case> <level>: type /effort <level>, Enter; capture; save settings.json
  t send-keys -t "$1" -l "/effort $3"; sleep 1; t send-keys -t "$1" Enter; sleep 3
  grab "$1" "$2-after"; cp "$A/h/$2/.claude/settings.json" "$out/$2-settings.json"
}
home unset; home flag; home fs ', "effortLevel": "high"'; home env
start unset unset
start flag flag --effort high
start fs fs
XENV=CLAUDE_CODE_EFFORT_LEVEL=high start env env
sleep 8
for c in unset flag fs env; do grab $c $c-ready; done
effort unset unset medium
effort flag flag low
effort fs fs low
effort env env low
# after: a new session on the unset case's home (its first one closed), with no --effort: what /effort says it runs at.
t kill-session -t unset; sleep 1
start after unset; sleep 8; grab after after-ready
t send-keys -t after -l "/effort"; sleep 1; t send-keys -t after Enter; sleep 3; grab after after-effort
t send-keys -t after Escape
for c in unset flag fs env; do echo "== $c: settings.json after /effort"; cat "$out/$c-settings.json"; echo; grep -m3 -iE "effort|saved|session" "$out/$c-after.txt"; done
echo "== after: a new session on the unset home"; grep -m5 -iE "effort|level" "$out/after-effort.txt"
echo "captures: $out"
