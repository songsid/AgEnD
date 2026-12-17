#!/bin/bash
# 2.1.351 audit (M-4720): the two screens the 2.1.348 → 2.1.351 CLI watch found, captured offline.
#   MCP sign-in modal. mcp-auth-server.py's OAuth flow completes offline (BROWSER = mcp-auth-browser.sh), so each MCP
#   session first signs in through `/mcp` (every step captured: <case>-0-*), then the tool call gets a 401 anyway — the
#   "sign back in" case behind `"authsrv" needs you to sign in to use this tool. Sign in now?`. Without a stored sign-in
#   2.1.351 shows no modal: the call just fails ("needs you to sign in again (run /mcp to re-authenticate)", run 2).
#     si  first screen (160 and 80 columns), after Down, then the decline chosen (Enter on it)
#     sg  "Sign in" chosen (the browser stand-in completes it), then the screen after
#     sc  the step-up variant (403 insufficient_scope): `needs additional permissions for this tool … Re-authenticate now?`
#   Sandbox network card. The sandbox on (bubblewrap + socat) and a Bash `curl` to a site not allowed, on both versions:
#     nb  under AgEnD's production bypass flag (run 2: the request went to the proxy, no card)
#     nd  without the bypass flag (default permission mode): the card after the turn, after Down, then Escape
# Every MCP case runs under --dangerously-skip-permissions (AgEnD's production flag). Everything runs in a loopback-only
# namespace (`unshare -rn`, which maps us to root: IS_SANDBOX=1 lets Claude take the bypass flag there) with its own tmux
# directory; homes are fresh scratch homes. Needs $AUDIT_DIR/2.1.$OLD and 2.1.$NEW, and socat at $AUDIT_DIR/bin/socat.
# Captures go to $AUDIT_DIR/cap/m4720/ when every case's screen was seen; otherwise they stay in the run's folder (exit 1).
#   m4720-screens.sh check <dir>   only the screen checks, on captures already made
set -u
check() {
  local d=$1 miss=0
  want() { if [ ! -f "$d/$1" ]; then echo "MISSING  $1" >&2; miss=1; elif grep -qE -- "$2" "$d/$1"; then echo "seen     $1"; else echo "NOT SEEN $1: /$2/" >&2; miss=1; fi; }
  want ${NEW:?}-si-1-modal-160.txt 'needs you to sign in to use this tool'
  want $NEW-si-1-modal-80.txt 'needs you to sign in'
  want $NEW-sc-1-modal.txt 'needs additional permissions for this tool'
  want $NEW-nd-1-after.txt '[Ss]andbox|example\.com|[Nn]etwork'
  want ${OLD:?}-nd-1-after.txt '[Ss]andbox|example\.com|[Nn]etwork'
  return $miss
}
if [ "${1:-}" = check ]; then check "${2:?usage: m4720-screens.sh check <dir>}"; exit $?; fi
if [ "${1:-}" != inner ]; then exec unshare -rn bash "$0" inner; fi
ip link set lo up
. "$(dirname "$0")/lib.sh"
TMUX_TMPDIR=$(mktemp -d); export TMUX_TMPDIR; trap 'env -u TMUX tmux -L $SOCK kill-server 2>/dev/null; rm -rf "$TMUX_TMPDIR"' EXIT
RUN=$(mktemp -d "$A/cap/m4720-run.XXXX")
[ -x "$A/bin/socat" ] || { echo "no $A/bin/socat" >&2; exit 2; }
MOCK_LOG=$RUN/requests.log python3 -I "$HERE/mockapi.py" $PORT > "$RUN/mock.out" 2>&1 &
P1=$((PORT+1)); P2=$((PORT+2))
python3 -I "$HERE/mcp-auth-server.py" $P1 "$RUN/mcp-signin.log" --mode signin &
python3 -I "$HERE/mcp-auth-server.py" $P2 "$RUN/mcp-scope.log" --mode scope &
sleep 1
printf '{"mcpServers":{"authsrv":{"type":"http","url":"http://127.0.0.1:%s/mcp"}}}\n' $P1 > "$RUN/mcp-signin.json"
printf '{"mcpServers":{"authsrv":{"type":"http","url":"http://127.0.0.1:%s/mcp"}}}\n' $P2 > "$RUN/mcp-scope.json"
# home <name> <ver> [sandbox]: a fresh onboarded API-key home, its folder trusted, bypass consent recorded.
home() {
  local n=$1 v=$2 h=$A/h/m4720-$1 c=$A/w/m4720-$1
  rm -rf "${h:?}" "${c:?}"; mkdir -p "$h/.claude" "$c"
  printf '{"hasCompletedOnboarding":true,"lastOnboardingVersion":"2.1.%s","theme":"dark","numStartups":3,"customApiKeyResponses":{"approved":["%s"],"rejected":[]},"projects":{"%s":{"hasTrustDialogAccepted":true,"hasCompletedProjectOnboarding":true,"allowedTools":[]}}}\n' "$v" "${KEY: -20}" "$c" > "$h/.claude/.claude.json"
  if [ "${3:-}" = sandbox ]; then printf '{"theme":"dark","skipDangerousModePermissionPrompt":true,"sandbox":{"enabled":true}}\n' > "$h/.claude/settings.json"
  else printf '{"theme":"dark","skipDangerousModePermissionPrompt":true}\n' > "$h/.claude/settings.json"; fi
}
# run <name> <ver> <width> <bypass|default> [args...]: like lib.sh's start, $A/bin on PATH (socat), the browser stand-in.
run() {
  local n=$1 v=$2 w=$3 mode=$4; shift 4; local h=$A/h/m4720-$n c=$A/w/m4720-$n flag=--dangerously-skip-permissions
  [ "$mode" = default ] && flag="--permission-mode default"
  local envs="HOME=$h CLAUDE_CONFIG_DIR=$h/.claude XDG_CONFIG_HOME=$h/.config XDG_DATA_HOME=$h/.local/share XDG_CACHE_HOME=$h/.cache XDG_STATE_HOME=$h/.local/state DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_TELEMETRY=1 DISABLE_ERROR_REPORTING=1 ANTHROPIC_BASE_URL=http://127.0.0.1:$PORT ANTHROPIC_API_KEY=$KEY BROWSER=$HERE/mcp-auth-browser.sh IS_SANDBOX=1 TERM=xterm-256color"
  t new-session -d -s "$n" -x "$w" -y 50 -c "$c" "env -i PATH=$A/bin:/usr/bin:/bin $envs $A/2.1.$v $flag $* ; echo EXITED rc=\$?; sleep 3600"
}
capt() { cap "$1" | sed 's/[[:space:]]*$//' > "$RUN/$2.txt"; }
# signin <name> <label>: /mcp → the server → Authenticate (the second action; the browser stand-in completes it), each step captured.
signin() {
  local n=$1 l=$2
  paste $n "/mcp"; sleep 0.5; keys $n Enter; sleep 3; capt $n $l-0-mcp
  keys $n Enter; sleep 3; capt $n $l-0-server
  keys $n Down; sleep 1; keys $n Enter; sleep 6; capt $n $l-0-auth      # "View tools" first, "Authenticate" second (run 3)
  keys $n Escape; sleep 1; keys $n Escape; sleep 2; capt $n $l-0-back
}
home si160 $NEW; home si80 $NEW; home sg $NEW; home sc $NEW
for v in $OLD $NEW; do home nb$v $v sandbox; home nd$v $v sandbox; done
run si160 $NEW 160 bypass --mcp-config "$RUN/mcp-signin.json"
run si80 $NEW 80 bypass --mcp-config "$RUN/mcp-signin.json"
run sg $NEW 160 bypass --mcp-config "$RUN/mcp-signin.json"
run sc $NEW 160 bypass --mcp-config "$RUN/mcp-scope.json"
for v in $OLD $NEW; do run nb$v $v 160 bypass; run nd$v $v 160 default; done
sleep 14
signin si160 $NEW-si; signin si80 $NEW-si80; signin sg $NEW-sg; signin sc $NEW-sc
for n in si160 si80 sg sc; do paste $n "MCPAUTH go"; sleep 0.5; keys $n Enter; done
for v in $OLD $NEW; do for p in nb nd; do paste $p$v "NETPROBE go"; sleep 0.5; keys $p$v Enter; done; done
sleep 14
capt si160 $NEW-si-1-modal-160; capt si80 $NEW-si-1-modal-80; capt sg $NEW-sg-1-modal; capt sc $NEW-sc-1-modal
keys si160 Down; keys sg Enter; keys sc Escape; sleep 4
capt si160 $NEW-si-2-down; capt sg $NEW-sg-2-signin; capt sc $NEW-sc-2-esc
keys si160 Enter; sleep 8; capt si160 $NEW-si-3-declined; capt sg $NEW-sg-3-after
sleep 6
for v in $OLD $NEW; do for p in nb nd; do capt $p$v $v-$p-1-after; done; keys nd$v Down; done; sleep 2
for v in $OLD $NEW; do capt nd$v $v-nd-2-down; keys nd$v Escape; done; sleep 3
for v in $OLD $NEW; do capt nd$v $v-nd-3-esc; done
for h in si160 sg sc nb$NEW nd$NEW nd$OLD; do cp "$A"/h/m4720-$h/.claude/projects/*/*.jsonl "$RUN/$h-transcript.jsonl" 2>/dev/null; done
for n in si160 si80 sg sc nb$OLD nb$NEW nd$OLD nd$NEW; do kill1 $n; done
kill %1 %2 %3 2>/dev/null
if check "$RUN"; then rm -rf "$A/cap/m4720"; mv "$RUN" "$A/cap/m4720"; echo "captures in $A/cap/m4720"; else echo "captures kept in $RUN" >&2; exit 1; fi
