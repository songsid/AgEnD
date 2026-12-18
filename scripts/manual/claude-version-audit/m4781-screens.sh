#!/bin/bash
# 2.1.352 audit (M-4781): the screens behind the 2.1.351 → 2.1.352 CLI watch's real findings, captured offline on both.
#   tp/tr/ts  the workspace trust dialog (2.1.352 adds a standalone "Trust this folder?"): a plain folder, a git repo's
#             root, a subfolder of a repo — first screen, then Down (cursor), at 160 columns; tn: the subfolder at 60
#   rd        a Read outside the working folder in default mode ("Yes, and always allow access to <dir> from this project")
#   mj        a project .mcp.json server: the startup approval, then an MCP tool call in default mode (2.1.352's consent
#             row "… from this project's .mcp.json")
#   rm        `--resume <unknown id>`: what a missing session says
#   tq        the trust dialog in a plain folder in a 12-row window (2.1.352's "Trust this folder?" sits beside "To trust
#             this folder, first make the window taller")
# Run 2: mj chooses "Use this MCP server" (Up twice: the dialog's cursor starts on "Continue without using this MCP server").
# Everything runs in a loopback-only namespace (`unshare -rn`; IS_SANDBOX=1) with its own tmux directory; homes are fresh
# scratch homes (onboarded, API key approved, bypass consent recorded; the folder NOT trusted unless the case says so).
# Needs $AUDIT_DIR/2.1.$OLD and 2.1.$NEW. Captures go to $AUDIT_DIR/cap/m4781/ when every case's screen was seen.
#   m4781-screens.sh check <dir>   only the screen checks, on captures already made
set -u
check() {
  local d=$1 miss=0
  want() { if [ ! -f "$d/$1" ]; then echo "MISSING  $1" >&2; miss=1; elif grep -qiE -- "$2" "$d/$1"; then echo "seen     $1"; else echo "NOT SEEN $1: /$2/" >&2; miss=1; fi; }
  for v in ${OLD:?} ${NEW:?}; do
    want $v-tp-1-first.txt 'trust|Accessing workspace|safety check'
    want $v-tr-1-first.txt 'trust|Accessing workspace|safety check'
    want $v-ts-1-first.txt 'trust|repository'
    want $v-tn-1-first.txt 'trust|repository'
    want $v-rd-1-card.txt 'allow access|Do you want|proceed'
    want $v-mj-0-startup.txt 'mcp|MCP'
    want $v-mj-1-card.txt 'authsrv|fetch_report|proceed'
    want $v-rm-1-after.txt 'conversation|session|resume|found'
    want $v-tq-1-first.txt 'trust|taller|Accessing workspace'
  done
  return $miss
}
if [ "${1:-}" = check ]; then check "${2:?usage: m4781-screens.sh check <dir>}"; exit $?; fi
if [ "${1:-}" != inner ]; then exec unshare -rn bash "$0" inner; fi
ip link set lo up
. "$(dirname "$0")/lib.sh"
TMUX_TMPDIR=$(mktemp -d); export TMUX_TMPDIR; trap 'env -u TMUX tmux -L $SOCK kill-server 2>/dev/null; rm -rf "$TMUX_TMPDIR"' EXIT
RUN=$(mktemp -d "$A/cap/m4781-run.XXXX")
command -v git >/dev/null || { echo "git is not installed" >&2; exit 2; }
MOCK_LOG=$RUN/requests.log python3 -I "$HERE/mockapi.py" $PORT > "$RUN/mock.out" 2>&1 &
P1=$((PORT+1))
python3 -I "$HERE/mcp-auth-server.py" $P1 "$RUN/mcp.log" --mode signin &
sleep 1
# home <name> <ver> [trusted-dir]: a fresh onboarded API-key home, bypass consent recorded; the given folder trusted.
home() {
  local n=$1 v=$2 trusted=${3:-} h=$A/h/m4781-$1
  rm -rf "${h:?}"; mkdir -p "$h/.claude"
  local projects='{}'; [ -n "$trusted" ] && projects="{\"$trusted\":{\"hasTrustDialogAccepted\":true}}"
  printf '{"hasCompletedOnboarding":true,"lastOnboardingVersion":"2.1.%s","theme":"dark","numStartups":3,"customApiKeyResponses":{"approved":["%s"],"rejected":[]},"projects":%s}\n' \
    "$v" "${KEY: -20}" "$projects" > "$h/.claude/.claude.json"
  printf '{"theme":"dark","skipDangerousModePermissionPrompt":true}\n' > "$h/.claude/settings.json"
}
# run <name> <cwd> <ver> <width> <bypass|default> [args...]  (ROWS=<n> for a shorter window; default 50)
run() {
  local n=$1 c=$2 v=$3 w=$4 mode=$5; shift 5; local h=$A/h/m4781-$n flag=--dangerously-skip-permissions
  [ "$mode" = default ] && flag="--permission-mode default"
  local envs="HOME=$h CLAUDE_CONFIG_DIR=$h/.claude XDG_CONFIG_HOME=$h/.config XDG_DATA_HOME=$h/.local/share XDG_CACHE_HOME=$h/.cache XDG_STATE_HOME=$h/.local/state DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_TELEMETRY=1 DISABLE_ERROR_REPORTING=1 ANTHROPIC_BASE_URL=http://127.0.0.1:$PORT ANTHROPIC_API_KEY=$KEY IS_SANDBOX=1 TERM=xterm-256color"
  t new-session -d -s "$n" -x "$w" -y "${ROWS:-50}" -c "$c" "env -i PATH=/usr/bin:/bin $envs $A/2.1.$v $flag $* ; echo EXITED rc=\$?; sleep 3600"
}
capt() { cap "$1" | sed 's/[[:space:]]*$//' > "$RUN/$2.txt"; }
W=$A/w/m4781; rm -rf "${W:?}"; mkdir -p "$W"
for v in $OLD $NEW; do
  # trust: a plain folder, a repo root, a repo subfolder (160 and 60 columns) — none trusted
  mkdir -p "$W/plain$v" "$W/repo$v/pkg/sub"; git -C "$W/repo$v" init -q
  home tp$v $v; home tr$v $v; home ts$v $v; home tn$v $v
  run tp$v "$W/plain$v" $v 160 bypass; run tr$v "$W/repo$v" $v 160 bypass
  run ts$v "$W/repo$v/pkg/sub" $v 160 bypass; run tn$v "$W/repo$v/pkg/sub" $v 60 bypass
  mkdir -p "$W/short$v"; home tq$v $v; ROWS=12 run tq$v "$W/short$v" $v 160 bypass
  # a Read outside the folder, default mode (the folder trusted, so the card is the only screen)
  mkdir -p "$W/rd$v"; home rd$v $v "$W/rd$v"; run rd$v "$W/rd$v" $v 160 default
  # a project .mcp.json server, default mode (the folder trusted)
  mkdir -p "$W/mj$v"; printf '{"mcpServers":{"authsrv":{"type":"http","url":"http://127.0.0.1:%s/mcp"}}}\n' $P1 > "$W/mj$v/.mcp.json"
  home mj$v $v "$W/mj$v"; run mj$v "$W/mj$v" $v 160 default
  # resume an id that has no session
  mkdir -p "$W/rm$v"; home rm$v $v "$W/rm$v"; run rm$v "$W/rm$v" $v 160 bypass --resume 00000000-0000-4000-8000-0000000000e9
done
sleep 14
for v in $OLD $NEW; do for c in tp tr ts tn tq; do capt $c$v $v-$c-1-first; done; capt mj$v $v-mj-0-startup; capt rm$v $v-rm-1-after; done
for v in $OLD $NEW; do for c in tp tr ts tn tq; do keys $c$v Down; done; done; sleep 2
for v in $OLD $NEW; do for c in tp tr ts tn tq; do capt $c$v $v-$c-2-down; done; done
# the .mcp.json approval: Enter on its first (highlighted) choice, then the MCP tool call
for v in $OLD $NEW; do keys mj$v Up; sleep 0.3; keys mj$v Up; sleep 0.3; capt mj$v $v-mj-0-use; keys mj$v Enter; done; sleep 6
for v in $OLD $NEW; do capt mj$v $v-mj-0-after-approval; paste mj$v "MCPAUTH go"; sleep 0.5; keys mj$v Enter; paste rd$v "READOUT /etc/hostname"; sleep 0.5; keys rd$v Enter; done
sleep 14
for v in $OLD $NEW; do capt rd$v $v-rd-1-card; capt mj$v $v-mj-1-card; keys rd$v Down; keys mj$v Down; done; sleep 2
for v in $OLD $NEW; do capt rd$v $v-rd-2-down; capt mj$v $v-mj-2-down; keys rd$v Escape; keys mj$v Escape; done; sleep 3
for v in $OLD $NEW; do capt rd$v $v-rd-3-esc; capt mj$v $v-mj-3-esc; done
for v in $OLD $NEW; do for c in tp tr ts tn tq rd mj rm; do kill1 $c$v; done; done
kill %1 %2 2>/dev/null
if check "$RUN"; then rm -rf "$A/cap/m4781"; mv "$RUN" "$A/cap/m4781"; echo "captures in $A/cap/m4781"; else echo "captures kept in $RUN" >&2; exit 1; fi
