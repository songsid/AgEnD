#!/bin/sh
# M-4271 walk (Codex): AgEnD's production CodexBackend.writeConfig builds the instance CODEX_HOME (hook + trust record),
# then real Codex runs there under approval_policy=never + danger-full-access against a loopback mock model.
# Shows: hooks/list reports the hook trusted; `cd $AGEND_RIG_EMPTY` is blocked with AgEnD's reason; `cd /tmp` runs;
# the shared CODEX_HOME (standing in for ~/.codex) is byte-identical afterwards. The instance home is reached through a
# symlinked AGEND_HOME, so the key must use the resolved path, as Codex does.
# From the repo root: CODEX=<codex binary> REPO=$PWD [BREAK=1] unshare -rn sh scripts/manual/claude-danger-guard-m4269/codex-agend-walk.sh
# Offline: scratch HOME/AGEND_HOME/CODEX_HOME, a fake key, no network. Only harmless cd commands.
set -u
R=$(cd "$(dirname "$0")" && pwd); T=$(mktemp -d "${TMPDIR:-/var/tmp}/m4271w-XXXX"); P=18737
ip link set lo up
export HOME=$T/home MOCK_LOG=$T/mock.log MOCK_PORT=$P; mkdir -p "$HOME" "$T/shared" "$T/agend-real" "$T/inst" "$T/work"
ln -s "$T/agend-real" "$T/agend"
export CMDS='["cd $AGEND_RIG_EMPTY && pwd","cd /tmp && pwd"]'
cat > "$T/shared/config.toml" <<C
model = "rig-model"
model_provider = "rig"
approval_policy = "never"
sandbox_mode = "danger-full-access"

[model_providers.rig]
name = "rig"
base_url = "http://127.0.0.1:$P/v1"
wire_api = "responses"
env_key = "RIG_KEY"
request_max_retries = 0
stream_max_retries = 0
C
# EXTRA_TOML: more shared config (e.g. a [features] table). USER_HOOKS=1: a nonempty shared hooks.json (a PostToolUse
# hook that appends to $T/user-hook.log), linked into the instance home as AgEnD does.
[ -n "${EXTRA_TOML:-}" ] && printf '\n%s\n' "$EXTRA_TOML" >> "$T/shared/config.toml"
[ "${USER_HOOKS:-0}" = 1 ] && printf '{"hooks":{"PostToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"cat >> %s/user-hook.log"}]}]}}\n' "$T" > "$T/shared/hooks.json"
sha256sum "$T/shared/config.toml" "$T/shared/hooks.json" 2>/dev/null > "$T/shared.sum"
H=$(cd "$REPO" && AGEND_HOME=$T/agend CODEX_HOME=$T/shared node_modules/.bin/tsx -e '
import { CodexBackend } from "./src/backend/codex.ts";
const [inst, work] = process.argv.slice(1);
const b = new CodexBackend(inst);
b.writeConfig({ workingDirectory: work, instanceDir: inst, instanceName: "rig", mcpServers: {} });
console.log(b.isolatedCodexHome);
' "$T/inst" "$T/work") || exit 1
# BREAK=1: remove danger-guard.js after the launch config is written, to show what Codex does when the hook can't start.
[ "${BREAK:-0}" = 1 ] && rm -f "$T/inst/danger-guard.js"
echo "instance CODEX_HOME $H"; echo "== appended"; sed -n '/AgEnD safety guard/,$p' "$H/config.toml"
echo "== hooks/list"; CODEX_HOME=$H timeout 30 node "$R/rpc.mjs" "$CODEX" '[["hooks/list",{"cwds":["'"$T/work"'"]}]]' 2>&1 | grep -E '"key"|trustStatus|enabled|warning|message'
node "$R/mock.mjs" 2> "$T/mock.err" & MP=$!
for i in $(seq 1 50); do node -e "require('net').connect($P,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))" && break; sleep 0.2; done
env -u AGEND_RIG_EMPTY CODEX_HOME=$H RIG_KEY=rig timeout 120 "$CODEX" exec --json --skip-git-repo-check -C "$T/work" "Run the rig steps." < /dev/null > "$T/cli.jsonl" 2> "$T/cli.err"
echo "codex exit $?"; kill $MP 2>/dev/null
echo "== tool results"; cat "$T/mock.log"; echo "== guard log"; cat "$T/inst/danger-guard.log" 2>/dev/null
echo "== user hook log"; wc -c < "$T/user-hook.log" 2>/dev/null; echo "== shared config unchanged"; sha256sum -c "$T/shared.sum"; ls -A "$T/shared"; echo "== dir $T"
