#!/usr/bin/env bash
# M-4271 TUI walk (Codex): the production writeConfig + preTrust + buildCommand (codex-version-audit/gen-cmd.ts) launch
# the real Codex TUI in a private tmux server inside unshare -rn (loopback only), against this folder's mock. One turn
# asks for `cd $AGEND_RIG_EMPTY && pwd` then `cd /tmp && pwd`. Frames (startup, after the turn) land in $OUT/<label>/,
# with AgEnD's pane readers' verdicts, so a startup hooks notice or a hook row that breaks readiness would show.
# Usage: CODEX_BIN_DIR=<dir with codex> [GUARD_OFF=1] [USER_HOOKS=1] codex-tui-walk.sh <label>. Press f2 frames: <label>/*.f2.pane.txt. Never ~/.codex or the live tmux server; no network.
set -uo pipefail
LABEL="${1:?label}"; OUT="${OUT:-$HOME/.cache/rh-m4271}"; P="${PORT:-18738}"
HERE="$(cd "$(dirname "$0")" && pwd)"; REPO="$(cd "$HERE/../../.." && pwd)"; GEN="$REPO/scripts/manual/codex-version-audit/gen-cmd.ts"
RUN="$OUT/$LABEL"; SOCK="$OUT/$LABEL.sock"; AH="$OUT/$LABEL-a"; SH="$OUT/$LABEL-s"
[ ! -e "$RUN" ] || { echo "$RUN exists" >&2; exit 1; }
mkdir -p "$RUN/work"
# USER_HOOKS=1: a nonempty shared hooks.json (linked into the instance home), for Codex's mixed-format warning.
[ "${USER_HOOKS:-0}" = 1 ] && mkdir -p "$SH" && printf '{"hooks":{"PostToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"true"}]}]}}\n' > "$SH/hooks.json"
CMD="$(cd "$REPO" && PATH="$CODEX_BIN_DIR:$PATH" AGEND_HOME="$AH" CODEX_HOME="$SH" npx tsx "$GEN" "$RUN/inst" "$RUN/work" "$P" fresh trust)" || exit 1
echo "$CMD" > "$RUN/cmd.txt"
# GUARD_OFF=1: the baseline — the same launch with AgEnD's hook block cut from the instance config.
[ "${GUARD_OFF:-0}" = 1 ] && for c in "$AH"/cx/*/config.toml; do sed -i '/^# AgEnD safety guard/,$d' "$c"; done
cap() { tmux -S "$SOCK" capture-pane -p -t a > "$RUN/$1.pane.txt"; }
env -u TMUX -u AGEND_RIG_EMPTY unshare -rn bash -c "
  ip link set lo up
  tmux -S '$SOCK' new-session -d -s mock -x 120 -y 20 'MOCK_PORT=$P MOCK_LOG=$RUN/mock.log CMDS='\''[\"cd \$AGEND_RIG_EMPTY && pwd\",\"cd /tmp && pwd\"]'\'' exec node $HERE/mock.mjs'
  sleep 1
  tmux -S '$SOCK' new-session -d -s a -x 150 -y 45 -c '$RUN/work' 'PATH=$CODEX_BIN_DIR:\$PATH AGEND_HOME=$AH RIG=1 $CMD; sleep 600'
  sleep 12; tmux -S '$SOCK' capture-pane -p -t a > '$RUN/startup.pane.txt'
  tmux -S '$SOCK' send-keys -t a F2; sleep 2; tmux -S '$SOCK' capture-pane -p -t a > '$RUN/startup.f2.pane.txt'; tmux -S '$SOCK' send-keys -t a Escape; sleep 1
  tmux -S '$SOCK' send-keys -t a -l 'Run the rig steps.'; sleep 1; tmux -S '$SOCK' send-keys -t a Enter
  sleep 15; tmux -S '$SOCK' capture-pane -p -t a > '$RUN/turn.pane.txt'
  tmux -S '$SOCK' kill-server
"
cd "$REPO" && npx tsx -e '
import { readFileSync } from "node:fs";
import { CodexBackend } from "./src/backend/codex.ts";
const b = new CodexBackend("/nonexistent-m4271");
for (const f of ["startup", "turn"]) {
  const pane = readFileSync(process.argv[1] + "/" + f + ".pane.txt", "utf8");
  const dialogs = [...b.getStartupDialogs(), ...b.getRuntimeDialogs()].filter((d) => d.isActive ? d.isActive(pane) : d.pattern.test(pane)).map((d) => d.description);
  console.log(f, JSON.stringify({ ready: b.getReadyPattern().test(pane), busy: b.getBusyPattern().test(pane), deliverable: b.isDeliveryInputReadyPane(pane), dialogs }));
}' "$RUN"
echo "== mock"; cat "$RUN/mock.log"; echo "== guard log"; cat "$RUN/inst/danger-guard.log"; echo "RUN=$RUN"
