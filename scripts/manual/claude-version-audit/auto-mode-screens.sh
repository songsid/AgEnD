#!/bin/bash
# M-4101 (2.1.334): the auto-mode screens a default-permission-mode launch meets, captured offline at AgEnD's 120 columns.
#   nudge   — "Make auto mode your default permission mode?" at start-up (settings defaultMode "default"); then after Down.
#   start   — the start-up screen with no defaultMode at all (2.1.334's own default is Auto mode).
#   gateway — Auto mode through ANTHROPIC_BASE_URL: "Auto mode can't check actions in this session", when a tool needs the
#             server-side check (mockapi.py's MCPART call).
#   mcpcut  — the 3-option MCP tool prompt in a long folder: row 2 ("… commands in <cwd>") is cut with "…"; then after Down.
# Also records which .claude.json keys answering the nudge "No, keep manual mode" changes.
# Needs $AUDIT_DIR/2.1.$NEW and mockapi.py on $PORT. Fresh scratch homes; private tmux socket only.
set -u; . "$(dirname "$0")/lib.sh"
[ -x "$A/2.1.$NEW" ] || { echo "no executable binary $A/2.1.$NEW" >&2; exit 2; }
printf '{"mcpServers":{"claude-artifacts":{"type":"stdio","command":"/usr/bin/python3","args":["-I","%s","%s"]}}}\n' \
  "$HERE/mcp-delete-server.py" "$A/mcp-delete.log" > "$A/mcp-delete.json"
LONG=$A/w/a-much-longer-agent-working-folder/project
home() { # home <name> <cwd> <settings-json>
  local h=$A/h/$1; rm -rf "${h:?}"; mkdir -p "$h/.claude" "$2"
  printf '{"hasCompletedOnboarding":true,"lastOnboardingVersion":"2.1.%s","theme":"dark","numStartups":3,"customApiKeyResponses":{"approved":["%s"],"rejected":[]},"projects":{"%s":{"hasTrustDialogAccepted":true,"hasCompletedProjectOnboarding":true,"allowedTools":[]}}}\n' \
    "$NEW" "${KEY: -20}" "$2" > "$h/.claude/.claude.json"
  printf '%s\n' "$3" > "$h/.claude/settings.json"
}
c() { cap $1 | sed 's/[[:space:]]*$//' > "$A/cap/$NEW-$2.txt"; }
home nudge "$A/w/nudge" '{"theme":"dark","permissions":{"defaultMode":"default"}}'
home start "$A/w/start" '{"theme":"dark"}'
home mcpcut "$LONG" '{"theme":"dark","permissions":{"defaultMode":"default"}}'
WITHKEY=1 start nudge 2.1.$NEW "$A/h/nudge" "$A/w/nudge"
WITHKEY=1 start start 2.1.$NEW "$A/h/start" "$A/w/start" --mcp-config "$A/mcp-delete.json"
WITHKEY=1 start mcpcut 2.1.$NEW "$A/h/mcpcut" "$LONG" --mcp-config "$A/mcp-delete.json"
for n in nudge start mcpcut; do t resize-window -t $n -x 120 -y 36; done
sleep 12
c nudge auto-nudge; c start auto-start; c mcpcut mcpcut-start
cp "$A/h/nudge/.claude/.claude.json" "$A/cap/nudge-before.json"
keys nudge Down; sleep 1; c nudge auto-nudge-down
keys nudge Enter; sleep 2; c nudge auto-nudge-answered
cp "$A/h/nudge/.claude/.claude.json" "$A/cap/nudge-after.json"
# mcpcut: answer its nudge the same way (No, keep manual mode) when it is there, then ask for the tool.
grep -q "Make auto mode your default" "$A/cap/$NEW-mcpcut-start.txt" && { keys mcpcut Down; sleep 1; keys mcpcut Enter; sleep 2; }
for n in start mcpcut; do paste $n "MCPART go"; sleep 0.5; keys $n Enter; done; sleep 12
c start auto-gateway; c mcpcut mcp-tool-prompt-3opt-cut
keys mcpcut Down; sleep 1.5; c mcpcut mcp-tool-prompt-3opt-cut-down
for n in start mcpcut; do keys $n Escape; done; sleep 2
c start auto-gateway-esc; c mcpcut mcp-tool-prompt-3opt-cut-esc
for n in nudge start mcpcut; do kill1 $n; done
python3 -I - "$A/cap/nudge-before.json" "$A/cap/nudge-after.json" <<'PY'
import json, sys
a, b = (json.load(open(p)) for p in sys.argv[1:3])
for k in sorted(set(a) | set(b)):
    if a.get(k) != b.get(k) and k not in ("projects",): print("changed:", k, json.dumps(a.get(k))[:80], "->", json.dumps(b.get(k))[:80])
PY
fail=0
grep -q "Make auto mode your default permission mode" "$A/cap/$NEW-auto-nudge.txt" || { echo "FAIL: no nudge" >&2; fail=1; }
grep -q "Auto mode can't check actions" "$A/cap/$NEW-auto-gateway.txt" || { echo "FAIL: no gateway screen" >&2; fail=1; }
grep -q "Do you want to proceed?" "$A/cap/$NEW-mcp-tool-prompt-3opt-cut.txt" || { echo "FAIL: no MCP prompt" >&2; fail=1; }
grep -q "tools/call" "$A/mcp-delete.log" 2>/dev/null && { echo "FAIL: the tool was called" >&2; fail=1; }
exit $fail
