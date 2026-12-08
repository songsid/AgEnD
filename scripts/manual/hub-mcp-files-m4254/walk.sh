#!/bin/sh
# From the repo root: REPO=$PWD CLI=claude|codex [PLAN=upload] [WHICH=oldToken PLAN_FILES=md] unshare -rn sh scripts/manual/hub-mcp-files-m4254/walk.sh
# PLAN=handoff: hand the room to the person's own Fleet agent (a scripted member link that answers), then read its answer (S-360).
# PLAN=upload: upload inline, start a link upload, send it with curl --upload-file, then post both files (S-359).
# Offline: real CLI binaries, a fake API key and a scripted model on loopback; no account, no live Hub. Claude Code runs with
# ENABLE_TOOL_SEARCH=false so the MCP tool sits in the request (the mock does not drive ToolSearch).
# Inside `unshare -rn` (loopback only): scratch HTTPS Hub + scripted mock model + a real CLI with fake keys.
# Usage: REPO=<worktree> CLI=claude|codex walk.sh
set -u
R=$(cd "$(dirname "$0")" && pwd); T=$(mktemp -d "${TMPDIR:-/tmp}/m4254-$CLI-XXXX"); P=18733
ip link set lo up
export WHICH=${WHICH:-token} PLAN_FILES=${PLAN_FILES:-md,png,pdf} OUT=$T MOCK_LOG=$T/mock.log MOCK_PORT=$P READY=$T/ready.json
cd "$REPO" && node_modules/.bin/tsx "$R/hub.mts" > "$T/hub.log" 2>&1 & HP=$!
for i in $(seq 1 120); do [ -s "$T/ready.json" ] && break; sleep 0.5; done
[ -s "$T/ready.json" ] || { echo "hub not ready"; cat "$T/hub.log"; exit 1; }
TOKEN=$(node -e 'console.log(require(process.argv[1])[process.env.WHICH||"token"])' "$T/ready.json")
cat "$T/ca.pem" /etc/ssl/certs/ca-certificates.crt > "$T/bundle.pem"
W=$T/work; mkdir -p "$W"; cd "$W"
if [ "${PLAN:-}" = upload ]; then { printf '%%PDF-1.4\n%% RIGMARK-UPLOAD-LINK\n'; head -c 300000 /dev/zero | tr '\0' 'B'; } > big.pdf; export BIG_SIZE=$(stat -c %s big.pdf); echo "big.pdf sha $(sha256sum big.pdf)"; fi
node "$R/mock-model.mjs" 2> "$T/mock.err" & MP=$!
for i in $(seq 1 50); do node -e "require('net').connect($P,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))" && break; sleep 0.2; done
TRUST="NODE_EXTRA_CA_CERTS=$T/ca.pem SSL_CERT_FILE=$T/bundle.pem CURL_CA_BUNDLE=$T/bundle.pem"
if [ "$CLI" = claude ]; then
  CFG=$T/cfg; mkdir -p "$CFG"; KEY="sk-ant-api03-RIGFAKEKEY-$(printf 'x%.0s' $(seq 1 40))"; TAIL=$(printf %s "$KEY" | tail -c 20)
  printf '{"hasCompletedOnboarding":true,"customApiKeyResponses":{"approved":["%s"],"rejected":[]},"projects":{"%s":{"hasTrustDialogAccepted":true}}}' "$TAIL" "$W" > "$CFG/.claude.json"
  printf '{"mcpServers":{"hub":{"type":"http","url":"https://127.0.0.1:18443/mcp","headers":{"Authorization":"Bearer %s"}}}}' "$TOKEN" > "$T/mcp.json"
  env $TRUST ENABLE_TOOL_SEARCH=false CLAUDE_CONFIG_DIR=$CFG ANTHROPIC_API_KEY=$KEY ANTHROPIC_BASE_URL=http://127.0.0.1:$P DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
    timeout 180 claude -p "Open the room files." --output-format stream-json --verbose --mcp-config "$T/mcp.json" --strict-mcp-config \
    --allowedTools "mcp__hub__hub_file_read" "mcp__hub__hub_file_upload" "mcp__hub__hub_file_upload_begin" "mcp__hub__hub_room_post" "mcp__hub__hub_room_handoff" "mcp__hub__hub_room_read" "Bash(curl:*)" > "$T/cli.jsonl" 2> "$T/cli.err"; echo "claude exit $?"
else
  H=$T/home; mkdir -p "$H"
  cat > "$H/config.toml" <<C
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
[mcp_servers.hub]
url = "https://127.0.0.1:18443/mcp"
bearer_token_env_var = "HUB_TOKEN"
C
  env $TRUST CODEX_HOME=$H RIG_KEY=rig HUB_TOKEN=$TOKEN timeout 180 codex exec --json --skip-git-repo-check -C "$W" "Open the room files." < /dev/null > "$T/cli.jsonl" 2> "$T/cli.err"; echo "codex exit $?"
fi
sleep 1
echo "=== mock.log"; cat "$MOCK_LOG"
echo "=== work dir"; ls -l "$W"; for f in "$W"/hub-file-*; do [ -f "$f" ] && sha256sum "$f"; done
echo "=== expected pdf sha"; node -e 'console.log(require(process.argv[1]).pdfSha)' "$T/ready.json"
echo "=== audit (file.read/file.upload with app)"; cat "$T/audit.json"; echo; echo "=== room files"; node -e 'for (const f of require(process.argv[1])) console.log(JSON.stringify(f))' "$T/room.json"
if [ "${PLAN:-}" = handoff ]; then echo "=== room agents"; cat "$T/members.json"; echo; echo "=== room posts"; node -e 'for (const p of require(process.argv[1])) console.log(JSON.stringify(p))' "$T/posts.json"; fi
echo "=== cli.err tail"; tail -5 "$T/cli.err"; echo "=== mock.err"; cat "$T/mock.err"
kill $MP $HP 2>/dev/null; wait 2>/dev/null
echo "OUT=$T"
