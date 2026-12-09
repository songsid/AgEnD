#!/bin/bash
# M-4285 (2.1.340): "accept-edits now asks before every mv". AgEnD launches with bypass permissions, but it keeps a
# person's own manual-family defaultMode (acceptEdits, plan; M-4112). This records the screen a Bash `mv` meets under
# --permission-mode acceptEdits and under bypass, on both versions. mockapi.py (on $PORT) answers "MVPROBE go" with
# Bash `mv mv-probe-a.txt mv-probe-b.txt`. Nothing is answered: the prompt is captured and the session killed.
# Needs $AUDIT_DIR/2.1.$OLD, 2.1.$NEW and mockapi.py on $PORT. Fresh scratch homes; private tmux socket only.
set -u; . "$(dirname "$0")/lib.sh"
for v in $OLD $NEW; do [ -x "$A/2.1.$v" ] || { echo "no executable binary $A/2.1.$v" >&2; exit 2; }; done
home() { # home <name> <cwd> <ver>
  local h=$A/h/$1; rm -rf "${h:?}"; mkdir -p "$h/.claude" "$2"
  printf '{"hasCompletedOnboarding":true,"lastOnboardingVersion":"2.1.%s","theme":"dark","numStartups":3,"customApiKeyResponses":{"approved":["%s"],"rejected":[]},"projects":{"%s":{"hasTrustDialogAccepted":true,"hasCompletedProjectOnboarding":true,"allowedTools":[]}}}\n' \
    "$3" "${KEY: -20}" "$2" > "$h/.claude/.claude.json"
  printf '{"theme":"dark","skipDangerousModePermissionPrompt":true}\n' > "$h/.claude/settings.json"
  printf 'probe\n' > "$2/mv-probe-a.txt"
}
for v in $OLD $NEW; do for m in ae bp; do
  n=mv$m$v; kill1 $n; home $n "$A/w/$n" $v
  case $m in ae) a="--permission-mode acceptEdits" ;; bp) a="--dangerously-skip-permissions" ;; esac
  WITHKEY=1 start $n 2.1.$v "$A/h/$n" "$A/w/$n" $a
done; done
sleep 12
for v in $OLD $NEW; do for m in ae bp; do paste mv$m$v "MVPROBE go"; sleep 0.5; keys mv$m$v Enter; done; done; sleep 10
for v in $OLD $NEW; do for m in ae bp; do
  cap mv$m$v | sed 's/[[:space:]]*$//' > "$A/cap/$v-mv-$m.txt"
  printf '%s %s: proceed-prompt=%s moved=%s\n' $v $m "$(grep -c 'Do you want to proceed?' "$A/cap/$v-mv-$m.txt")" \
    "$([ -e "$A/w/mv$m$v/mv-probe-b.txt" ] && echo yes || echo no)"
done; done
for v in $OLD $NEW; do for m in ae bp; do kill1 mv$m$v; done; done
exit 0
