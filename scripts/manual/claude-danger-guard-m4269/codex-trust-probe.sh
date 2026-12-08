#!/bin/sh
# M-4271 probe (Codex): AgEnD's guard as a PreToolUse hook in an isolated CODEX_HOME, trusted by writing
# hooks.state."<key>".trusted_hash (Codex's own hash: sha256 of the sorted compact JSON of {event_name, matcher, hooks:[handler]}).
# Checks: hooks/list reports it trusted; under approval_policy=never + danger-full-access it runs and its deny stops the command.
# Hook in config.toml (TOML form), matcher $MATCHER (default Bash); FEATURE=1 also sets [features] codex_hooks = true.
# From the repo root: CODEX=<codex binary> REPO=$PWD unshare -rn sh scripts/manual/claude-danger-guard-m4269/codex-trust-probe.sh
# Offline: loopback mock model, a fake key, scratch HOME and CODEX_HOME. Only harmless cd commands.
set -u
R=$(cd "$(dirname "$0")" && pwd); T=$(mktemp -d "${TMPDIR:-/var/tmp}/m4271-XXXX"); P=18736
ip link set lo up
export HOME=$T/home MOCK_LOG=$T/mock.log MOCK_PORT=$P; H=$T/codex; mkdir -p "$HOME" "$H" "$T/work"
export CMDS='["cd $AGEND_RIG_EMPTY && pwd","cd /tmp && pwd"]'
cat > "$H/config.toml" <<C
model = "rig-model"
model_provider = "rig"
approval_policy = "never"
sandbox_mode = "danger-full-access"
$( [ "${FEATURE:-0}" = 1 ] && printf '[features]\ncodex_hooks = true\n' )
[model_providers.rig]
name = "rig"
base_url = "http://127.0.0.1:$P/v1"
wire_api = "responses"
env_key = "RIG_KEY"
request_max_retries = 0
stream_max_retries = 0
C
cd "$REPO" && node_modules/.bin/tsx -e '
import { claudeDangerGuardScript } from "./src/backend/claude-danger-guard.ts";
import { writeFileSync, appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
const [home, t] = process.argv.slice(1);
writeFileSync(home + "/danger-guard.js", claudeDangerGuardScript(home + "/danger-guard.log"));
// tee the hook input so the probe shows what Codex sends. The hook goes in config.toml (TOML form), as AgEnD writes it.
const handler = { type: "command", command: `tee -a ${t}/hook-input.jsonl | ${process.execPath} ${home}/danger-guard.js`, timeout: 10 };
const matcher = process.env.MATCHER || "Bash";
const sort = v => Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sort(v[k])])) : v;
const hash = "sha256:" + createHash("sha256").update(JSON.stringify(sort({ event_name: "pre_tool_use", matcher, hooks: [{ ...handler, async: false }] }))).digest("hex");
appendFileSync(home + "/config.toml", `\n[[hooks.PreToolUse]]\nmatcher = ${JSON.stringify(matcher)}\n[[hooks.PreToolUse.hooks]]\ntype = "command"\ncommand = ${JSON.stringify(handler.command)}\ntimeout = 10\n`
  + `\n[hooks.state.${JSON.stringify(home + "/config.toml:pre_tool_use:0:0")}]\ntrusted_hash = ${JSON.stringify(hash)}\n`);
console.log("trust", hash);
' "$H" "$T" || exit 1
echo "== hooks/list"; CODEX_HOME=$H timeout 30 node "$R/rpc.mjs" "$CODEX" '[["hooks/list",{"cwds":["'"$T/work"'"]}]]' 2>&1 | grep -E '"key"|trustStatus|currentHash'
node "$R/mock.mjs" 2> "$T/mock.err" & MP=$!
for i in $(seq 1 50); do node -e "require('net').connect($P,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))" && break; sleep 0.2; done
env -u AGEND_RIG_EMPTY CODEX_HOME=$H RIG_KEY=rig timeout 120 "$CODEX" exec --json --skip-git-repo-check -C "$T/work" "Run the rig steps." < /dev/null > "$T/cli.jsonl" 2> "$T/cli.err"
echo "codex exit $?"; kill $MP 2>/dev/null
echo "== tool results"; cat "$T/mock.log"; echo "== guard log"; cat "$H/danger-guard.log" 2>/dev/null
echo "== hook input (first)"; head -c 700 "$T/hook-input.jsonl" 2>/dev/null; echo; echo "== cli.err"; tail -3 "$T/cli.err"; echo "== dir $T"
