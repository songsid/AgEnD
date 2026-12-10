# 2.1.341 audit (M-4359): the three-option Bash permission card (M-4290) — auto mode disabled in the project's settings,
# so there is no "switch to auto mode" row and No is option 3. Run after extra.sh (it reuses extra.sh's xp homes).
set -u; . "$(dirname "$0")/lib.sh"
capb() { for v in $OLD $NEW; do cap $1$v | sed 's/[[:space:]]*$//' > $A/cap/$v-$2.txt; done
  if diff <(norm $A/cap/$OLD-$2.txt) <(norm $A/cap/$NEW-$2.txt) > $A/cap/diff-$2.txt; then echo "[$2] SAME"; else echo "[$2] DIFF ($(wc -l < $A/cap/diff-$2.txt) lines)"; fi; }
for v in $OLD $NEW; do mkdir -p $A/w/xp$v/.claude
  printf '{"permissions":{"defaultMode":"default","disableAutoMode":"disable"}}\n' > $A/w/xp$v/.claude/settings.json
  WITHKEY=1 start y3$v 2.1.$v $A/h/xp$v $A/w/xp$v --permission-mode default; done; sleep 6
for v in $OLD $NEW; do paste y3$v "BASHPERM three"; sleep 1; keys y3$v Enter; done; sleep 6; capb y3 115-bash-permission-3opt
for v in $OLD $NEW; do keys y3$v Escape; done; sleep 1
for v in $OLD $NEW; do kill1 y3$v; rm -f $A/w/xp$v/.claude/settings.json; done
