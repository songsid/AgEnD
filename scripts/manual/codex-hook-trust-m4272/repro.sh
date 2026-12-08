#!/usr/bin/env bash
# M-4272 repro: a person's own Codex trusts their ~/.codex/hooks.json hook, yet every AgEnD Codex instance starts on
# "Hooks need review". Shared CODEX_HOME (standing in for ~/.codex) gets a hooks.json hook plus the trust record their
# own Codex would write (hash read from hooks/list). Then the same Codex TUI starts twice in a private tmux server under
# unshare -rn: plainly on the shared home, and through AgEnD's production writeConfig + preTrust + buildCommand
# (codex-version-audit/gen-cmd.ts). Frames and AgEnD's pane readers' verdicts land in $OUT/<label>/.
# Usage: CODEX_BIN_DIR=<dir with codex> [EDIT=1] [STALE=1] repro.sh <label>. Offline; never ~/.codex or the live tmux server.
set -uo pipefail
LABEL="${1:?label}"; OUT="${OUT:-$HOME/.cache/rh-m4272}"; P="${PORT:-18739}"
HERE="$(cd "$(dirname "$0")" && pwd)"; REPO="$(cd "$HERE/../../.." && pwd)"; GEN="$REPO/scripts/manual/codex-version-audit/gen-cmd.ts"
RUN="$OUT/$LABEL"; SOCK="$OUT/$LABEL.sock"; AH="$OUT/$LABEL-a"; SH="$OUT/$LABEL-s"
[ ! -e "$RUN" ] || { echo "$RUN exists" >&2; exit 1; }
mkdir -p "$RUN/work" "$SH"
printf '{"hooks":{"PostToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"true"}]}]}}\n' > "$SH/hooks.json"
# gen-cmd writes the shared config (mock provider) and the instance; the trust record is added to the shared config after.
CMD="$(cd "$REPO" && PATH="$CODEX_BIN_DIR:$PATH" AGEND_HOME="$AH" CODEX_HOME="$SH" npx tsx "$GEN" "$RUN/inst" "$RUN/work" "$P" fresh trust)" || exit 1
list() { CODEX_HOME="$1" HOME="$RUN" timeout 30 unshare -rn node "$HERE/../claude-danger-guard-m4269/rpc.mjs" "$CODEX_BIN_DIR/codex" '[["hooks/list",{"cwds":["'"$RUN/work"'"]}]]' 2>/dev/null; }
read -r KEY HASH < <(list "$SH" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const k=s.match(/"key": "([^"]+)"/)[1],h=s.match(/"currentHash": "([^"]+)"/)[1];console.log(k,h)})')
printf '\n[hooks.state."%s"]\ntrusted_hash = "%s"\n' "$KEY" "$HASH" >> "$SH/config.toml"
# EDIT=1: the person edits the hook after trusting it (the record's hash no longer matches): both Codexes must prompt.
[ "${EDIT:-0}" = 1 ] && sed -i 's/"command":"true"/"command":"true # edited"/' "$SH/hooks.json"
# STALE=1: a stale record for a PreToolUse group the person no longer has, switching it off. #4992's guard is
# config.toml:pre_tool_use:0:0 in the instance; this record must not be carried there.
[ "${STALE:-0}" = 1 ] && printf '\n[hooks.state."%s/config.toml:pre_tool_use:0:0"]\nenabled = false\ntrusted_hash = "sha256:00"\n' "$(cd "$SH" && pwd -P)" >> "$SH/config.toml"
echo "shared: $(list "$SH" | grep -E 'trustStatus' | tr -d ' ')"
# Rebuild the instance from the shared config that now holds the person's trust, as the next AgEnD launch does.
CMD="$(cd "$REPO" && PATH="$CODEX_BIN_DIR:$PATH" AGEND_HOME="$AH" CODEX_HOME="$SH" GEN_KEEP_SHARED=1 npx tsx "$GEN" "$RUN/inst" "$RUN/work" "$P" fresh trust)" || exit 1
IH=$(ls -d "$AH"/cx/*); echo "instance: $(list "$IH" | grep -E '"key"|trustStatus|"enabled"' | tr -d ' ' | paste -sd' ')"
echo "== carried"; sed -n '/hook trust from/,$p' "$IH/config.toml" | grep -E "^\[|=" | sed "s|$OUT|\$OUT|g"
env -u TMUX unshare -rn bash -c "
  ip link set lo up
  tmux -S '$SOCK' new-session -d -s mock -x 120 -y 20 'MOCK_PORT=$P MOCK_LOG=$RUN/mock.log CMDS='\''[\"pwd\"]'\'' exec node $HERE/../claude-danger-guard-m4269/mock.mjs'
  sleep 1
  tmux -S '$SOCK' new-session -d -s plain -x 150 -y 45 -c '$RUN/work' 'CODEX_HOME=$SH HOME=$RUN $CODEX_BIN_DIR/codex --dangerously-bypass-approvals-and-sandbox; sleep 600'
  tmux -S '$SOCK' new-session -d -s agend -x 150 -y 45 -c '$RUN/work' 'PATH=$CODEX_BIN_DIR:\$PATH AGEND_HOME=$AH $CMD; sleep 600'
  sleep 12
  tmux -S '$SOCK' capture-pane -p -t plain > '$RUN/plain.pane.txt'
  tmux -S '$SOCK' capture-pane -p -t agend > '$RUN/agend.pane.txt'
  tmux -S '$SOCK' kill-server
"
cd "$REPO" && npx tsx -e '
import { readFileSync } from "node:fs";
import { CodexBackend } from "./src/backend/codex.ts";
const b = new CodexBackend("/nonexistent-m4272");
for (const f of ["plain", "agend"]) {
  const pane = readFileSync(process.argv[1] + "/" + f + ".pane.txt", "utf8");
  const dialogs = [...b.getStartupDialogs()].filter((d) => d.isActive ? d.isActive(pane) : d.pattern.test(pane)).map((d) => ({ d: d.description, hold: !!d.holdOnly, blocks: !!d.blocksDelivery }));
  console.log(f, JSON.stringify({ hooksReview: /Hooks need review/.test(pane), deliverable: b.isDeliveryInputReadyPane(pane), dialogs }));
}' "$RUN"
echo "RUN=$RUN"
