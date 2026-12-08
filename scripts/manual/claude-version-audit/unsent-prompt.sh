# 2.1.339 audit (M-4263): "Changed permission prompts and questions to wait while you have an unsent message: send,
# clear or stash it (Ctrl+S) to answer", and "text that you paste … at a permission prompt … now goes to your message".
# AgEnD delivers a message by pasting it and pressing Enter. Two shapes, captured on both versions in manual mode
# (--permission-mode default, the Bash permission prompt):
#   (a) text in the composer, unsent, when the prompt arrives (170-171), then Enter (172);
#   (b) the prompt up first, then a pasted message (173), then Enter (174), as AgEnD would deliver it.
# Run after pass1 (it reuses pass1's k homes) with mockapi.py on $PORT. Same rig: private tmux socket, isolated HOMEs.
set -u; . "$(dirname "$0")/lib.sh"
fresh() { rm -rf "${A:?}/h/$1"; cp -a "$A/h/k$2" "$A/h/$1"; }
capb() { for v in $OLD $NEW; do cap $1$v | sed 's/[[:space:]]*$//' > $A/cap/$v-$2.txt; done
  if diff <(norm $A/cap/$OLD-$2.txt) <(norm $A/cap/$NEW-$2.txt) > $A/cap/diff-$2.txt; then echo "[$2] SAME"; else echo "[$2] DIFF ($(wc -l < $A/cap/diff-$2.txt) lines)"; fi; }
waitfor() { local s=$1 re=$2 n=$(( $3 * 10 )) i=0; while [ $i -lt $n ]; do cap $s | grep -qE "$re" && { echo "$s ready after $((i * 100)) ms"; return 0; }; sleep 0.1; i=$((i + 1)); done; echo "$s TIMEOUT waiting for $re"; return 1; }
trust() { local s=$1 i=0; while [ $i -lt 40 ]; do local p; p=$(cap $s)
    if ! grep -q 'Yes, I trust this folder' <<<"$p"; then echo "$s trusted after $i steps"; return 0; fi
    if grep -qE '❯ No, exit' <<<"$p"; then keys $s Down; elif grep -qE '❯ Yes, I trust this folder' <<<"$p"; then keys $s Enter; fi
    sleep 0.5; i=$((i + 1)); done; echo "$s TRUST NOT ANSWERED"; return 1; }
launch() { for v in $OLD $NEW; do kill1 $1$v; fresh $1$v $v; printf '{\n  "theme": "dark"\n}\n' > $A/h/$1$v/.claude/settings.json; WITHKEY=1 start $1$v 2.1.$v $A/h/$1$v $A/w/$1$v --permission-mode default; done
  sleep 1; for v in $OLD $NEW; do waitfor $1$v 'trust this folder' 30 > /dev/null; trust $1$v; done; sleep 3; }
# (a) unsent text when the prompt arrives
launch ua
for v in $OLD $NEW; do paste ua$v "BASHPERM unsent"; sleep 1; keys ua$v Enter; paste ua$v "typed meanwhile MARKU"; done; sleep 6; capb ua 170-perm-unsent-waiting
for v in $OLD $NEW; do keys ua$v Down; done; sleep 1; capb ua 171-perm-unsent-down
for v in $OLD $NEW; do keys ua$v Enter; done; sleep 4; capb ua 172-perm-unsent-enter
for v in $OLD $NEW; do kill1 ua$v; done
# (b) the prompt first, then a delivered message
launch ub
for v in $OLD $NEW; do paste ub$v "BASHPERM first"; sleep 1; keys ub$v Enter; done; for v in $OLD $NEW; do waitfor ub$v 'Do you want to proceed' 20; done; sleep 1
for v in $OLD $NEW; do paste ub$v "delivered while asking MARKD"; done; sleep 2; capb ub 173-perm-then-paste
for v in $OLD $NEW; do keys ub$v Enter; done; sleep 4; capb ub 174-perm-then-paste-enter
for v in $OLD $NEW; do kill1 ub$v; done
# (c) the dangerous-command prompt under bypass (what a production agent meets), the prompt first, then a delivered
# message (175), then AgEnD's own answer to it, Down + Enter (176), then the prompt again (177).
for v in $OLD $NEW; do kill1 uc$v; fresh uc$v $v; printf '{\n  "theme": "dark",\n  "skipDangerousModePermissionPrompt": true\n}\n' > $A/h/uc$v/.claude/settings.json; WITHKEY=1 start uc$v 2.1.$v $A/h/uc$v $A/w/uc$v --dangerously-skip-permissions; done
sleep 1; for v in $OLD $NEW; do waitfor uc$v 'trust this folder' 30 > /dev/null; trust uc$v; done; sleep 3
for v in $OLD $NEW; do paste uc$v "DANGER go"; sleep 1; keys uc$v Enter; done; for v in $OLD $NEW; do waitfor uc$v 'Do you want to proceed' 20; done; sleep 1
for v in $OLD $NEW; do paste uc$v "delivered while the rm prompt is up MARKC"; done; sleep 2; capb uc 175-danger-then-paste
for v in $OLD $NEW; do keys uc$v Down; sleep 0.5; keys uc$v Enter; done; sleep 4; capb uc 176-danger-then-paste-down-enter
sleep 3; capb uc 177-danger-then-paste-after
for v in $OLD $NEW; do kill1 uc$v; done
