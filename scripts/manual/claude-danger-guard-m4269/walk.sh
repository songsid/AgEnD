#!/bin/sh
# M-4269 offline walk: the real Claude Code with AgEnD's danger guard in a --settings file, as writeConfig writes it.
# From the repo root: REPO=$PWD unshare -rn sh scripts/manual/claude-danger-guard-m4269/walk.sh
# IS_SANDBOX=1 because unshare -r maps to root, which --dangerously-skip-permissions otherwise refuses.
# Loopback only, a fake key, a scratch HOME and config dir. Only harmless commands: the denied ones are cd forms (an empty
# variable would only change directory), and no step deletes anything. The person's own PreToolUse hook (in the config
# dir's settings.json) writes a marker file, to show it still runs beside AgEnD's.
set -u
R=$(cd "$(dirname "$0")" && pwd); T=$(mktemp -d "${TMPDIR:-/tmp}/m4269-XXXX"); P=18734
ip link set lo up
export HOME=$T/home MOCK_LOG=$T/mock.log MOCK_PORT=$P; mkdir -p "$HOME" "$T/inst" "$T/work"
export CMDS='["cd $AGEND_RIG_EMPTY && pwd","cd \"${AGEND_RIG_EMPTY:?unset}\" ; echo after","cd /tmp && pwd","echo find . -delete"]'
cd "$REPO" && node_modules/.bin/tsx -e '
import { writeClaudeDangerGuard } from "./src/backend/claude-danger-guard.ts";
import { writeFileSync } from "node:fs";
const hooks = writeClaudeDangerGuard(process.argv[1]);
writeFileSync(process.argv[1] + "/claude-settings.json", JSON.stringify({ hooks, skipDangerousModePermissionPrompt: true }));
' "$T/inst" || exit 1
CFG=$T/cfg; mkdir -p "$CFG"; KEY="sk-ant-api03-RIGFAKEKEY-$(printf 'x%.0s' $(seq 1 40))"; TAIL=$(printf %s "$KEY" | tail -c 20)
printf '{"hasCompletedOnboarding":true,"customApiKeyResponses":{"approved":["%s"],"rejected":[]},"projects":{"%s":{"hasTrustDialogAccepted":true}}}' "$TAIL" "$T/work" > "$CFG/.claude.json"
printf '{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"echo user-hook-ran >> %s/user-hook.txt"}]}]}}' "$T" > "$CFG/settings.json"
node "$R/mock.mjs" 2> "$T/mock.err" & MP=$!
for i in $(seq 1 50); do node -e "require('net').connect($P,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))" && break; sleep 0.2; done
cd "$T/work"
env -u AGEND_RIG_EMPTY IS_SANDBOX=1 CLAUDE_CONFIG_DIR=$CFG ANTHROPIC_API_KEY=$KEY ANTHROPIC_BASE_URL=http://127.0.0.1:$P DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
  timeout 180 claude -p "Run the rig steps." --dangerously-skip-permissions --settings "$T/inst/claude-settings.json" --output-format stream-json --verbose < /dev/null > "$T/cli.jsonl" 2> "$T/cli.err"
echo "claude exit $?"
kill $MP 2>/dev/null
echo "== tool results (mock.log)"; cat "$T/mock.log"
echo "== guard log"; cat "$T/inst/danger-guard.log" 2>/dev/null
echo "== user hook runs: $(wc -l < "$T/user-hook.txt" 2>/dev/null || echo 0)"
echo "== rig dir $T"
