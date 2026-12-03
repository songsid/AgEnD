#!/bin/bash
# M-4112 (2.1.335): which settings files' permissions.defaultMode a launch honours, their precedence, and whether
# --permission-mode overrides them. Start screen only (footer), 120x36, fresh homes, no tool call. Private tmux socket only.
# Each run: <name> "<file>=<mode> ..." [cli args]. Files: user (CLAUDE_CONFIG_DIR/settings.json), project
# (<cwd>/.claude/settings.json), local (<cwd>/.claude/settings.local.json), parent (<git root>/.claude/settings.json with the
# cwd one level below it), flagfile (a --settings file, as AgEnD's claude-settings.json), managed (a managed-settings file
# named by CLAUDE_CODE_MANAGED_SETTINGS_PATH, standing in for /etc/claude-code/managed-settings.json).
# Needs $AUDIT_DIR/2.1.$NEW and mockapi.py on $PORT. RUNS="name|spec|args;..." overrides the default set.
set -u; . "$(dirname "$0")/lib.sh"
[ -x "$A/2.1.$NEW" ] || { echo "no executable binary $A/2.1.$NEW" >&2; exit 2; }
mode() { printf '{"permissions":{"defaultMode":"%s"}}\n' "$1"; }
setup() { # setup <name> <spec>  → echoes the cwd
  local n=$1 h=$A/h/sm-$1 root=$A/w/sm-$1 w; rm -rf "${h:?}" "${root:?}"; w=$root/sub; mkdir -p "$h/.claude" "$w/.claude" "$root/.claude"; git -C "$root" init -q
  printf '{"hasCompletedOnboarding":true,"lastOnboardingVersion":"2.1.%s","theme":"dark","numStartups":3,"customApiKeyResponses":{"approved":["%s"],"rejected":[]},"projects":{"%s":{"hasTrustDialogAccepted":true,"hasCompletedProjectOnboarding":true,"allowedTools":[]}}}\n' "$NEW" "${KEY: -20}" "$w" > "$h/.claude/.claude.json"
  printf '{"theme":"dark"}\n' > "$h/.claude/settings.json"; printf '{}\n' > "$A/w/sm-$n.flag.json"; rm -f "$A/w/sm-$n.managed.json"
  for kv in $2; do local f=${kv%%=*} m=${kv#*=}
    case $f in user) printf '{"theme":"dark","permissions":{"defaultMode":"%s"}}\n' "$m" > "$h/.claude/settings.json" ;;
      project) mode "$m" > "$w/.claude/settings.json" ;; local) mode "$m" > "$w/.claude/settings.local.json" ;;
      parent) mode "$m" > "$root/.claude/settings.json" ;; flagfile) mode "$m" > "$A/w/sm-$n.flag.json" ;;
      managed) mode "$m" > "$A/w/sm-$n.managed.json"; chmod 0644 "$A/w/sm-$n.managed.json" ;; esac
  done
}
go() { # go <name> [args...]
  local n=$1 h=$A/h/sm-$1; shift
  local menv=""; [ -f "$A/w/sm-$n.managed.json" ] && menv="CLAUDE_CODE_MANAGED_SETTINGS_PATH=$A/w/sm-$n.managed.json"
  local envs="$menv HOME=$h CLAUDE_CONFIG_DIR=$h/.claude XDG_CONFIG_HOME=$h/.config XDG_DATA_HOME=$h/.local/share XDG_CACHE_HOME=$h/.cache XDG_STATE_HOME=$h/.local/state ANTHROPIC_BASE_URL=http://127.0.0.1:$PORT ANTHROPIC_API_KEY=$KEY TERM=xterm-256color HTTPS_PROXY=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9 NO_PROXY=127.0.0.1,localhost"
  t new-session -d -s "sm-$n" -x 120 -y 36 -c "$A/w/sm-$n/sub" "env -i PATH=/usr/bin:/bin $envs $A/2.1.$NEW --settings $A/w/sm-$n.flag.json $* ; echo EXITED rc=\$?; sleep 3600"
}
footer() { cap "sm-$1" | sed 's/[[:space:]]*$//' | tee "$A/cap/$NEW-sm-$1.txt" | grep -E "⏵⏵|⏸|mode on|\? for shortcuts|EXITED|Invalid|invalid" | tail -2 | tr '\n' ' '; }
RUNS=${RUNS:-"none||;user-plan|user=plan|;project-plan|project=plan|;local-plan|local=plan|;parent-plan|parent=plan|;flagfile-plan|flagfile=plan|"}
IFS=';' read -ra R <<< "$RUNS"
for r in "${R[@]}"; do IFS='|' read -r n spec args <<< "$r"; setup "$n" "$spec"; go "$n" $args; done
sleep 12
for r in "${R[@]}"; do IFS='|' read -r n spec args <<< "$r"; printf '%-22s %-34s %-28s → %s\n' "$n" "${spec:-(none)}" "${args:-(no flag)}" "$(footer $n)"
  # The auto-mode nudge (user-level defaultMode): answer its No row as AgEnD does (Down, Enter) and read the mode after it.
  no=$(grep -o 'No, keep [a-z ]*' "$A/cap/$NEW-sm-$n.txt" | head -1)
  if [ -n "$no" ]; then keys "sm-$n" Down; sleep 0.7; keys "sm-$n" Enter; sleep 2; printf '%-22s nudge "%s" answered No → %s\n' "" "$no" "$(footer $n-no 2>/dev/null; cap sm-$n | grep -E '⏵⏵|⏸|mode on' | tail -1)"; fi
  kill1 "sm-$n"; done
