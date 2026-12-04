#!/bin/bash
# M-4095 (2.1.334): Claude Code's MCP tool permission card, captured offline. mockapi.py (on $PORT) answers "MCPART go"
# with a call to mcp__claude-artifacts__delete_artifact, served by mcp-delete-server.py (destructiveHint, never deletes).
# In default permission mode Claude asks first: `1. Yes / 2. Yes, and don't ask again … / 3. No` at 160 columns, and
# `1. Yes / 2. No` when option 2 does not fit (60 and 44 columns: the dangerous-command menu's shape). Each width is
# captured on its first screen, after Down, and after Escape (the call refused; nothing ran).
# The unnumbered "❯ No / Yes" card (a tool's own permission note, asked even under bypass) needs the real claude-artifacts
# connector, i.e. an account: not reproducible here. Under bypass this local tool runs without asking.
# Needs $AUDIT_DIR/2.1.$NEW and mockapi.py on $PORT. Fresh scratch homes; private tmux socket only.
set -u; . "$(dirname "$0")/lib.sh"
[ -x "$A/2.1.$NEW" ] || { echo "no executable binary $A/2.1.$NEW" >&2; exit 2; }
printf '{"mcpServers":{"claude-artifacts":{"type":"stdio","command":"/usr/bin/python3","args":["-I","%s","%s"]}}}\n' \
  "$HERE/mcp-delete-server.py" "$A/mcp-delete.log" > "$A/mcp-delete.json"
widths="160 60 44"
for w in $widths; do
  n=mcp$w-$NEW; home=$A/h/$n; cwd=$A/w/$n
  rm -rf "${home:?}"; mkdir -p "$home/.claude" "$cwd"
  printf '{"hasCompletedOnboarding":true,"lastOnboardingVersion":"2.1.%s","theme":"dark","numStartups":3,"customApiKeyResponses":{"approved":["%s"],"rejected":[]},"projects":{"%s":{"hasTrustDialogAccepted":true,"hasCompletedProjectOnboarding":true,"allowedTools":[]}}}\n' \
    "$NEW" "${KEY: -20}" "$cwd" > "$home/.claude/.claude.json"
  printf '{"theme":"dark"}\n' > "$home/.claude/settings.json"
  WITHKEY=1 start $n 2.1.$NEW "$home" "$cwd" --mcp-config "$A/mcp-delete.json" --permission-mode default
  t resize-window -t $n -x $w -y 50
done
sleep 12
for w in $widths; do paste mcp$w-$NEW "MCPART go"; sleep 0.5; keys mcp$w-$NEW Enter; done; sleep 10
for w in $widths; do cap mcp$w-$NEW | sed 's/[[:space:]]*$//' > "$A/cap/$NEW-mcp-tool-prompt-$w.txt"; keys mcp$w-$NEW Down; done; sleep 2
for w in $widths; do cap mcp$w-$NEW | sed 's/[[:space:]]*$//' > "$A/cap/$NEW-mcp-tool-prompt-$w-down.txt"; keys mcp$w-$NEW Escape; done; sleep 3
for w in $widths; do cap mcp$w-$NEW | sed 's/[[:space:]]*$//' > "$A/cap/$NEW-mcp-tool-prompt-$w-esc.txt"; kill1 mcp$w-$NEW; done
fail=0
for w in $widths; do grep -q "Do you want to proceed?" "$A/cap/$NEW-mcp-tool-prompt-$w.txt" || { echo "FAIL: no permission card at $w columns" >&2; fail=1; }; done
grep -q "tools/call" "$A/mcp-delete.log" 2>/dev/null && { echo "FAIL: the tool was called (every card was refused)" >&2; fail=1; }
exit $fail
