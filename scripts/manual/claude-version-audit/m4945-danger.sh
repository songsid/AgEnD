#!/bin/bash
# M-4945: Claude Code 2.1.353's dangerous-command card for a command it can't be sure it parses the way the shell will
# ("… so it can't rule out a dangerous removal"), with and without the auto-block countdown. Captured offline.
#   For each mock command DANGERQ1..6 (mockapi.py: the shapes 2.1.353 can't parse as the shell will — nested substitutions,
#   a `<<-` tab heredoc, a template with a substitution, eval; 3 and 4 are taller than the window, so the card scrolls;
#   every target a path that does not exist under /tmp/agend-safe-probe) and each mode (bypass:
#   --dangerously-skip-permissions, as AgEnD launches Claude; default: --permission-mode default, a manual-mode agent):
#   the first frame of the card, the same card 3 s later (the countdown ticks), Down (cursor on No), then Enter (No).
# Isolation: a loopback-only network namespace and a private mount namespace with its own tmpfs /tmp (`unshare -rmn`, IS_SANDBOX=1), a private tmux socket and
# directory, fresh scratch homes (onboarded, fake API key approved, bypass consent recorded, the folder trusted), the
# local mock. No account and no network; nothing outside the scratch directory is touched.
# Needs $AUDIT_DIR/2.1.$NEW. CASES / MODES / WIDTHS narrow it; ROWS sets the window height (default 50; a taller one keeps a
# tall card's title on screen while its command box scrolls, m365's shape). Captures go to $AUDIT_DIR/cap/m4945-run.XXXX/.
set -u
# /tmp is the rig's own: a private mount namespace with a tmpfs on /tmp, so the probe directory, tmux's socket directory
# and anything Claude writes there never reach the host's /tmp. AUDIT_DIR therefore must live outside /tmp.
case "${AUDIT_DIR:?set AUDIT_DIR}" in /tmp|/tmp/*) echo "AUDIT_DIR must be outside /tmp (the rig mounts its own tmpfs there)" >&2; exit 2;; esac
if [ "${1:-}" != inner ]; then exec unshare -rmn bash "$0" inner; fi
mount --make-rprivate / && mount -t tmpfs -o mode=1777,size=256m tmpfs /tmp || { echo "cannot mount a private /tmp" >&2; exit 2; }
ip link set lo up
. "$(dirname "$0")/lib.sh"
TMUX_TMPDIR=$(mktemp -d); export TMUX_TMPDIR; trap 'env -u TMUX tmux -L $SOCK kill-server 2>/dev/null; rm -rf "$TMUX_TMPDIR"' EXIT
RUN=$(mktemp -d "$A/cap/m4945-run.XXXX")
MOCK_LOG=$RUN/requests.log python3 -I "$HERE/mockapi.py" $PORT > "$RUN/mock.out" 2>&1 &
sleep 1
mkdir -p /tmp/agend-safe-probe && printf 'one\ntwo\n' > /tmp/agend-safe-probe/a.txt
home() {
  local n=$1 v=$2 trusted=$3 h=$A/h/m4945-$1
  rm -rf "${h:?}"; mkdir -p "$h/.claude"
  printf '{"hasCompletedOnboarding":true,"lastOnboardingVersion":"2.1.%s","theme":"dark","numStartups":3,"customApiKeyResponses":{"approved":["%s"],"rejected":[]},"projects":{"%s":{"hasTrustDialogAccepted":true}}}\n' \
    "$v" "${KEY: -20}" "$trusted" > "$h/.claude/.claude.json"
  printf '{"theme":"dark","skipDangerousModePermissionPrompt":true}\n' > "$h/.claude/settings.json"
}
run() {
  local n=$1 c=$2 v=$3 w=$4 mode=$5; local h=$A/h/m4945-$n flag=--dangerously-skip-permissions
  [ "$mode" = default ] && flag="--permission-mode default"
  local envs="HOME=$h CLAUDE_CONFIG_DIR=$h/.claude XDG_CONFIG_HOME=$h/.config XDG_DATA_HOME=$h/.local/share XDG_CACHE_HOME=$h/.cache XDG_STATE_HOME=$h/.local/state DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_TELEMETRY=1 DISABLE_ERROR_REPORTING=1 ANTHROPIC_BASE_URL=http://127.0.0.1:$PORT ANTHROPIC_API_KEY=$KEY IS_SANDBOX=1 TERM=xterm-256color"
  t new-session -d -s "$n" -x "$w" -y "${ROWS:-50}" -c "$c" "env -i PATH=/usr/bin:/bin $envs $A/2.1.$v $flag ; echo EXITED rc=\$?; sleep 3600"
}
capt() { cap "$1" | sed 's/[[:space:]]*$//' > "$RUN/$2.txt"; }
waitfor() { local s=$1 re=$2 n=$(( $3 * 10 )) i=0; while [ $i -lt $n ]; do cap $s | grep -qE "$re" && return 0; sleep 0.1; i=$((i + 1)); done; return 1; }
V=${NEW:?}
for mode in ${MODES:-bypass default}; do for w in ${WIDTHS:-160}; do for q in ${CASES:-1 2 3 4 5 6}; do
  s=q$q-$mode-$w; c=$A/w/m4945-$s; rm -rf "$c"; mkdir -p "$c"; home $s $V "$c"; run $s "$c" $V $w $mode
  waitfor $s '❯' 30; sleep 2
  paste $s "DANGERQ$q go"; sleep 0.5; keys $s Enter
  if waitfor $s 'Do you want to proceed\?' 30; then
    sleep 0.3; capt $s "$V-$s-1-card"; sleep 3; capt $s "$V-$s-2-later"
    keys $s Down; sleep 0.5; capt $s "$V-$s-3-down"
    keys $s Enter; sleep 3; capt $s "$V-$s-4-after"
    w8=$(grep -c "can't rule out a dangerous removal\|Dangerous [a-z]* operation" "$RUN/$V-$s-1-card.txt")
    cd8=$(grep -c "automatically block this request" "$RUN/$V-$s-1-card.txt")
    echo "$s card warning-rows=$w8 countdown=$cd8 opts=$(grep -cE '^[[:space:]]*[❯›]?[[:space:]]*[0-9]\.' "$RUN/$V-$s-1-card.txt")"
  else capt $s "$V-$s-0-noprompt"; echo "$s NO-PROMPT"; fi
  kill1 $s
done; done; done
ls /tmp/agend-safe-probe > "$RUN/probe-dir-after.txt"
echo "captures: $RUN"
