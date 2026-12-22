#!/bin/bash
# 2.1.354 audit (M-5007): the screens behind the 2.1.353 → 2.1.354 precheck's findings, captured offline on both versions.
#   bg   the "Background work is running" exit prompt (#1217): a background shell (mock BGWORK), then /exit typed and sent;
#        the prompt's first frame, then Escape (never an answer that exits)
#   rd   a settled, idle session after one ordinary turn (the ready prompt, nothing pending)
#   sl   a slow streamed turn, mid-turn (the busy spinner)
# The precheck's "3. Stay" hit was the updater line "… than 2.1.353. Staying on 2.1.353." (the version number), and its
# three new dialog-shaped strings belong to `claude remote-control`'s own terminal setup, which AgEnD never runs.
# Isolation as m4945-danger.sh: a loopback-only network namespace and a private mount namespace with its own tmpfs /tmp
# (`unshare -rmn`, IS_SANDBOX=1), a private tmux socket and directory, fresh scratch homes (onboarded, fake API key approved,
# bypass consent recorded, the folder trusted), the local mock. No account and no network.
# Needs $AUDIT_DIR/2.1.$OLD and 2.1.$NEW, outside /tmp. Captures go to $AUDIT_DIR/cap/m5007-run.XXXX/.
#   m5007-screens.sh check <dir>   only the screen checks, on captures already made
set -u
check() {
  local d=$1 miss=0
  want() { if [ ! -f "$d/$1" ]; then echo "MISSING  $1" >&2; miss=1; elif grep -qE -- "$2" "$d/$1"; then echo "seen     $1"; else echo "NOT SEEN $1: /$2/" >&2; miss=1; fi; }
  for v in ${OLD:?} ${NEW:?}; do
    want $v-bg-1-dialog.txt 'Background work is running'
    want $v-bg-2-escaped.txt '❯'
    want $v-rd-1-idle.txt 'mock reply'
    want $v-sl-1-busy.txt 'slow'
  done
  return $miss
}
if [ "${1:-}" = check ]; then check "${2:?usage: m5007-screens.sh check <dir>}"; exit $?; fi
case "${AUDIT_DIR:?set AUDIT_DIR}" in /tmp|/tmp/*) echo "AUDIT_DIR must be outside /tmp (the rig mounts its own tmpfs there)" >&2; exit 2;; esac
if [ "${1:-}" != inner ]; then exec unshare -rmn bash "$0" inner; fi
mount --make-rprivate / && mount -t tmpfs -o mode=1777,size=256m tmpfs /tmp || { echo "cannot mount a private /tmp" >&2; exit 2; }
ip link set lo up
. "$(dirname "$0")/lib.sh"
TMUX_TMPDIR=$(mktemp -d); export TMUX_TMPDIR; trap 'env -u TMUX tmux -L $SOCK kill-server 2>/dev/null; rm -rf "$TMUX_TMPDIR"' EXIT
RUN=$(mktemp -d "$A/cap/m5007-run.XXXX")
MOCK_LOG=$RUN/requests.log python3 -I "$HERE/mockapi.py" $PORT > "$RUN/mock.out" 2>&1 &
sleep 1
home() {
  local h=$A/h/m5007-$1 v=$2 trusted=$3
  rm -rf "${h:?}"; mkdir -p "$h/.claude"
  printf '{"hasCompletedOnboarding":true,"lastOnboardingVersion":"2.1.%s","theme":"dark","numStartups":3,"customApiKeyResponses":{"approved":["%s"],"rejected":[]},"projects":{"%s":{"hasTrustDialogAccepted":true}}}\n' \
    "$v" "${KEY: -20}" "$trusted" > "$h/.claude/.claude.json"
  printf '{"theme":"dark","skipDangerousModePermissionPrompt":true}\n' > "$h/.claude/settings.json"
}
run() {
  local n=$1 c=$2 v=$3 h=$A/h/m5007-$1
  local envs="HOME=$h CLAUDE_CONFIG_DIR=$h/.claude XDG_CONFIG_HOME=$h/.config XDG_DATA_HOME=$h/.local/share XDG_CACHE_HOME=$h/.cache XDG_STATE_HOME=$h/.local/state DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_TELEMETRY=1 DISABLE_ERROR_REPORTING=1 ANTHROPIC_BASE_URL=http://127.0.0.1:$PORT ANTHROPIC_API_KEY=$KEY IS_SANDBOX=1 TERM=xterm-256color"
  t new-session -d -s "$n" -x 160 -y 50 -c "$c" "env -i PATH=/usr/bin:/bin $envs $A/2.1.$v --dangerously-skip-permissions ; echo EXITED rc=\$?; sleep 3600"
}
capt() { cap "$1" | sed 's/[[:space:]]*$//' > "$RUN/$2.txt"; }
waitfor() { local s=$1 re=$2 n=$(( $3 * 10 )) i=0; while [ $i -lt $n ]; do cap $s | grep -qE "$re" && return 0; sleep 0.1; i=$((i + 1)); done; return 1; }
for v in $OLD $NEW; do
  # rd: one ordinary turn, then the settled idle screen
  s=rd$v; c=$A/w/m5007-$s; rm -rf "$c"; mkdir -p "$c"; home $s $v "$c"; run $s "$c" $v
  waitfor $s '❯' 30; sleep 2; paste $s "hello from the audit"; sleep 0.5; keys $s Enter
  waitfor $s 'mock reply' 30; sleep 2; capt $s "$v-rd-1-idle"; kill1 $s
  # sl: a slow streamed turn, captured mid-stream
  s=sl$v; c=$A/w/m5007-$s; rm -rf "$c"; mkdir -p "$c"; home $s $v "$c"; run $s "$c" $v
  waitfor $s '❯' 30; sleep 2; paste $s "SLOW turn please"; sleep 0.5; keys $s Enter
  waitfor $s 'slow' 30; sleep 2; capt $s "$v-sl-1-busy"; kill1 $s
  # bg: a background shell, then /exit → the Background work prompt; Escape keeps the session
  s=bg$v; c=$A/w/m5007-$s; rm -rf "$c"; mkdir -p "$c"; home $s $v "$c"; run $s "$c" $v
  waitfor $s '❯' 30; sleep 2; paste $s "BGWORK start it"; sleep 0.5; keys $s Enter; sleep 8
  capt $s "$v-bg-0-running"
  keys $s -l "/exit"; sleep 1; keys $s Enter
  if waitfor $s 'Background work is running' 20; then sleep 0.5; capt $s "$v-bg-1-dialog"; keys $s Escape; sleep 2; capt $s "$v-bg-2-escaped"
  else capt $s "$v-bg-1-noprompt"; echo "$s NO-PROMPT"; fi
  kill1 $s
done
check "$RUN"; status=$?; echo "check=$status"
echo "captures: $RUN"
exit $status
