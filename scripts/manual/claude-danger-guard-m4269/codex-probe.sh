#!/bin/sh
# M-4269 research probe (Codex): does a PreToolUse hook in an isolated CODEX_HOME fire unattended under
# approval_policy=never + danger-full-access, and does its deny stop the command? Same guard script as Claude's.
# From the repo root: REPO=$PWD unshare -rn sh scripts/manual/claude-danger-guard-m4269/codex-probe.sh
# Offline: loopback mock model, a fake key, scratch CODEX_HOME. Only harmless cd commands.
set -u
R=$(cd "$(dirname "$0")" && pwd); T=$(mktemp -d "${TMPDIR:-/tmp}/m4269cx-XXXX"); P=18735
ip link set lo up
export HOME=$T/home MOCK_LOG=$T/mock.log MOCK_PORT=$P; H=$T/codex; mkdir -p "$HOME" "$H" "$T/work"
export CMDS='["cd $AGEND_RIG_EMPTY && pwd","cd /tmp && pwd"]'
cd "$REPO" && node_modules/.bin/tsx -e '
import { writeClaudeDangerGuard } from "./src/backend/claude-danger-guard.ts";
import { writeFileSync } from "node:fs";
const hooks = writeClaudeDangerGuard(process.argv[1]);
// Claude matches "Bash"; try the names Codex may use for its shell tool too.
const entry = hooks.PreToolUse[0].hooks;
writeFileSync(process.argv[1] + "/hooks.json", JSON.stringify({ hooks: { PreToolUse: [{ matcher: "*", hooks: entry }] } }));
' "$H" || exit 1
cat > "$H/config.toml" <<C
model = "rig-model"
model_provider = "rig"
approval_policy = "never"
sandbox_mode = "danger-full-access"
[features]
codex_hooks = true
[model_providers.rig]
name = "rig"
base_url = "http://127.0.0.1:$P/v1"
wire_api = "responses"
env_key = "RIG_KEY"
request_max_retries = 0
stream_max_retries = 0
C
node "$R/mock.mjs" 2> "$T/mock.err" & MP=$!
for i in $(seq 1 50); do node -e "require('net').connect($P,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))" && break; sleep 0.2; done
env -u AGEND_RIG_EMPTY CODEX_HOME=$H RIG_KEY=rig timeout 120 codex exec --json --skip-git-repo-check -C "$T/work" "Run the rig steps." < /dev/null > "$T/cli.jsonl" 2> "$T/cli.err"
echo "codex exit $?"; kill $MP 2>/dev/null
echo "== tool results"; cat "$T/mock.log"; echo "== guard log"; cat "$H/danger-guard.log" 2>/dev/null
echo "== hook events"; grep -o '"type":"[a-z_.]*hook[a-z_.]*"[^}]*' "$T/cli.jsonl" | head -5; echo "== cli.err"; tail -5 "$T/cli.err"; echo "== dir $T"
