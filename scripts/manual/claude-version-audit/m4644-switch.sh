# M-4644 (2.1.348 audit): 2.1.348 dropped the string "Change effort level?" (the title of the cache-warning confirmation
# claudeSwitchDialog reads for /effort, #1690). This pass shows what each version paints now, after a reply has warmed the
# cache, for:
#   (a) /model opus              — "Switch model?" (the model half of the same dialog; still in 2.1.348's strings)
#   (b) /effort low  (typed)     — 2.1.347: "Change effort level?"; 2.1.348: ?
#   (c) /effort, Left, Enter     — the picker's own path (M-4467 answers it), then whatever follows
# Run after extra.sh (it reuses pass1's k homes). Same rig: private tmux socket, isolated HOMEs, local mock.
set -u; . "$(dirname "$0")/lib.sh"
fresh() { rm -rf "${A:?}/h/$1"; cp -a "$A/h/k$2" "$A/h/$1"; }
capb() { for v in $OLD $NEW; do cap $1$v | sed 's/[[:space:]]*$//' > $A/cap/$v-$2.txt; done
  if diff <(norm $A/cap/$OLD-$2.txt) <(norm $A/cap/$NEW-$2.txt) > $A/cap/diff-$2.txt; then echo "[$2] SAME"; else echo "[$2] DIFF ($(wc -l < $A/cap/diff-$2.txt) lines)"; fi; }
waitfor() { local s=$1 re=$2 n=$(( $3 * 10 )) i=0; while [ $i -lt $n ]; do cap $s | grep -qE "$re" && return 0; sleep 0.1; i=$((i + 1)); done; echo "$s TIMEOUT waiting for $re"; return 1; }
trust() { local s=$1 i=0; while [ $i -lt 40 ]; do local p; p=$(cap $s)
    if ! grep -q 'Yes, I trust this folder' <<<"$p"; then return 0; fi
    if grep -qE '❯ No, exit' <<<"$p"; then keys $s Down; elif grep -qE '❯ Yes, I trust this folder' <<<"$p"; then keys $s Enter; fi
    sleep 0.5; i=$((i + 1)); done; echo "$s TRUST NOT ANSWERED"; return 1; }
# launch <prefix> <settings-json>: a fresh k home per version, the key, trusted, one reply to warm the cache.
launch() {
  local p=$1 js=$2
  for v in $OLD $NEW; do fresh $p$v $v; printf '%s\n' "$js" > $A/h/$p$v/.claude/settings.json; WITHKEY=1 start $p$v 2.1.$v $A/h/$p$v $A/w/$p$v; done
  sleep 1; for v in $OLD $NEW; do waitfor $p$v 'trust this folder|❯' 30 > /dev/null; trust $p$v; done; sleep 3
  for v in $OLD $NEW; do paste $p$v "hello from the audit"; sleep 0.5; keys $p$v Enter; done; sleep 6
}
# (a) Switch model? (sonnet -> opus)
launch sm '{ "theme": "dark", "model": "sonnet" }'
for v in $OLD $NEW; do paste sm$v "/model opus"; sleep 0.5; keys sm$v Enter; done; sleep 3; capb sm 200-switch-model
for v in $OLD $NEW; do keys sm$v Escape; done; sleep 2; capb sm 201-switch-model-escaped
for v in $OLD $NEW; do kill1 sm$v; done
# (b) /effort low typed, on a warm cache (effortLevel high in the profile so "low" is a change)
launch se '{ "theme": "dark", "effortLevel": "high" }'
for v in $OLD $NEW; do paste se$v "/effort low"; sleep 0.5; keys se$v Enter; done; sleep 3; capb se 202-effort-typed
for v in $OLD $NEW; do keys se$v Escape; done; sleep 2; capb se 203-effort-typed-escaped
for v in $OLD $NEW; do cp $A/h/se$v/.claude/settings.json $A/cap/$v-203-effort-typed-settings.json; done
# the same again, answered Yes/Enter, to see where it lands
for v in $OLD $NEW; do paste se$v "/effort low"; sleep 0.5; keys se$v Enter; done; sleep 3; capb se 204-effort-typed-again
for v in $OLD $NEW; do keys se$v Enter; done; sleep 2; capb se 205-effort-typed-entered
for v in $OLD $NEW; do cp $A/h/se$v/.claude/settings.json $A/cap/$v-205-effort-typed-settings.json; done
for v in $OLD $NEW; do kill1 se$v; done
# (c) the /effort picker on a warm cache: open, one level down, Enter
launch sp '{ "theme": "dark", "effortLevel": "high" }'
for v in $OLD $NEW; do paste sp$v "/effort"; sleep 0.5; keys sp$v Enter; done; sleep 2; capb sp 206-effort-picker
for v in $OLD $NEW; do keys sp$v Left; done; sleep 1; capb sp 207-effort-picker-left
for v in $OLD $NEW; do keys sp$v Enter; done; sleep 3; capb sp 208-effort-picker-entered
for v in $OLD $NEW; do keys sp$v Escape; done; sleep 2; capb sp 209-effort-picker-escaped
for v in $OLD $NEW; do kill1 sp$v; done
