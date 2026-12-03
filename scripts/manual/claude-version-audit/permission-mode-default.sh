#!/bin/bash
# M-4111 (2.1.335): what permission mode a launch starts in when AgEnD wants manual approvals (skipPermissions: false),
# and the screen Auto mode shows through ANTHROPIC_BASE_URL at its first checked tool call. 120x36, fresh homes, no
# defaultMode in any settings file (as AgEnD writes them). Private tmux socket only.
#   noflag  — no --permission-mode (the launch before M-4111): 2.1.334/2.1.335 start in Auto mode.
#   default — --permission-mode default (what AgEnD now passes; the CLI's own name for manual mode).
#   manual  — --permission-mode manual (2.1.333+ alias of default).
# Each asks for an MCP tool (mockapi.py's MCPART) and records the screen it meets.
# The launch environment is a fleet's: none of lib.sh's DISABLE_* / CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC. With
# those set, Auto mode shows "Auto mode can't check actions in this session" (M-4101) instead of the classifier-billing
# notice. A dead HTTPS_PROXY/HTTP_PROXY (loopback excepted) keeps everything but the mock off the network.
# noflag's notice is then answered twice, in two runs: Esc (cancel) and Enter (continue).
# Needs $AUDIT_DIR/2.1.$NEW and mockapi.py on $PORT.
set -u; . "$(dirname "$0")/lib.sh"
[ -x "$A/2.1.$NEW" ] || { echo "no executable binary $A/2.1.$NEW" >&2; exit 2; }
printf '{"mcpServers":{"claude-artifacts":{"type":"stdio","command":"/usr/bin/python3","args":["-I","%s","%s"]}}}\n' \
  "$HERE/mcp-delete-server.py" "$A/mcp-delete.log" > "$A/mcp-delete.json"
home() { # home <name> <cwd>
  local h=$A/h/$1; rm -rf "${h:?}"; mkdir -p "$h/.claude" "$2"
  printf '{"hasCompletedOnboarding":true,"lastOnboardingVersion":"2.1.%s","theme":"dark","numStartups":3,"customApiKeyResponses":{"approved":["%s"],"rejected":[]},"projects":{"%s":{"hasTrustDialogAccepted":true,"hasCompletedProjectOnboarding":true,"allowedTools":[]}}}\n' \
    "$NEW" "${KEY: -20}" "$2" > "$h/.claude/.claude.json"
  printf '{"theme":"dark"}\n' > "$h/.claude/settings.json"
}
fleetstart() { # fleetstart <name> [args...]
  local name=$1 h=$A/h/$1 w=$A/w/$1; shift
  local envs="HOME=$h CLAUDE_CONFIG_DIR=$h/.claude XDG_CONFIG_HOME=$h/.config XDG_DATA_HOME=$h/.local/share XDG_CACHE_HOME=$h/.cache XDG_STATE_HOME=$h/.local/state ANTHROPIC_BASE_URL=http://127.0.0.1:$PORT ANTHROPIC_API_KEY=$KEY TERM=xterm-256color HTTPS_PROXY=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9 NO_PROXY=127.0.0.1,localhost"
  t new-session -d -s "$name" -x 160 -y 50 -c "$w" "env -i PATH=/usr/bin:/bin $envs $A/2.1.$NEW $* ; echo EXITED rc=\$?; sleep 3600"
  t resize-window -t "$name" -x 120 -y 36
}
c() { cap $1 | sed 's/[[:space:]]*$//' > "$A/cap/$NEW-pm-$2.txt"; }
RUNS="noflag default manual noflag2"
for m in $RUNS; do
  home $m "$A/w/$m"
  case $m in noflag|noflag2) fleetstart $m --mcp-config "$A/mcp-delete.json" ;; *) fleetstart $m --mcp-config "$A/mcp-delete.json" --permission-mode $m ;; esac
done
sleep 12
for m in $RUNS; do c $m $m-start; done
for m in $RUNS; do paste $m "MCPART go"; sleep 0.5; keys $m Enter; done; sleep 12
for m in $RUNS; do c $m $m-tool; done
keys noflag Escape; keys noflag2 Enter; for m in default manual; do keys $m Escape; done; sleep 4
c noflag noflag-esc; c noflag2 noflag-enter; for m in default manual; do c $m $m-esc; done
for m in $RUNS; do kill1 $m; done
for m in noflag default manual; do
  s=$A/cap/$NEW-pm-$m-start.txt; u=$A/cap/$NEW-pm-$m-tool.txt
  printf '%-8s start: auto-notice=%s nudge=%s | tool: proceed-prompt=%s classifier-billing=%s cant-check=%s\n' $m \
    "$(grep -c "Auto mode is now Claude Code's default" $s)" "$(grep -c 'Make auto mode your default' $s)" \
    "$(grep -c 'Do you want to proceed?' $u)" "$(grep -c 'no longer charge for classifier requests' $u)" "$(grep -c "Auto mode can't check actions" $u)"
done
for k in esc enter; do printf 'noflag %-5s notice still on screen=%s\n' $k "$(grep -c 'no longer charge for classifier requests' $A/cap/$NEW-pm-noflag-$k.txt)"; done
for h in noflag noflag2; do printf '%-7s .claude.json autoModeClassifierBillingNoticeAcknowledgedAt=%s\n' $h "$(grep -o '"autoModeClassifierBillingNoticeAcknowledgedAt": *[0-9]*' $A/h/$h/.claude/.claude.json | head -1)"; done
grep -q "tools/call" "$A/mcp-delete.log" 2>/dev/null && echo "NOTE: the tool was called" >&2
exit 0
