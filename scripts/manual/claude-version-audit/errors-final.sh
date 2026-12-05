#!/bin/bash
# 2.1.337 audit (M-4172): the FINAL row of each API error, after Claude has given up retrying. 2.1.337 "Changed most
# warnings, errors and notices in the conversation to start with a ∷ mark"; pass1 only captures the retry rows (frames
# up to attempt 5) and the exhausted 529. Each error gets a fresh session on both versions, all started together, and is
# captured once its last row has painted (10 attempts take about three minutes):
#   E429   rate limit        → `API Error: Request rejected (429) · …`   (AgEnD fails over on it)
#   E529   overloaded        → `API Error: Repeated 529 Overloaded errors.` (notice)
#   E500   server error      → `API Error: 500 …`
#   E401   bad key (env key) → `Invalid API key · Fix external API key`  (notice)
#   E400MIN model minimum    → `API Error: 400 Claude Code … does not support this model; …` (outdated-CLI notice)
# Runs its own mock on $PORT (pass1's may still be up on another port). Needs pass1's k homes. Same rig otherwise:
# private tmux socket, isolated HOMEs. WAIT (seconds, default 360) caps the wait; it exits 1 if any final row never showed.
set -u; . "$(dirname "$0")/lib.sh"
fresh() { rm -rf "${A:?}/h/$1"; cp -a "$A/h/k$2" "$A/h/$1"; }
trust() { local s=$1 i=0; while [ $i -lt 40 ]; do local p; p=$(cap $s)
    if ! grep -q 'Yes, I trust this folder' <<<"$p"; then return 0; fi
    if grep -qE '❯ No, exit' <<<"$p"; then keys $s Down; elif grep -qE '❯ Yes, I trust this folder' <<<"$p"; then keys $s Enter; fi
    sleep 0.5; i=$((i + 1)); done; echo "$s TRUST NOT ANSWERED"; return 1; }
FINAL='API Error|Invalid (API key|auth token)'
ERRS=${ERRS:-E429 E529 E500 E401 E400MIN}
# This run's captures only (#4846 review): a timeout must never compare a file left by an earlier run.
for e in $ERRS; do for v in $OLD $NEW; do rm -f "$A/cap/$v-160-final-$e.txt" "$A/cap/diff-160-final-$e.txt"; done; done
MOCK_LOG=$A/requests-final.log setsid python3 $HERE/mockapi.py $PORT > $A/mock-final.out 2>&1 < /dev/null & MOCKPID=$!
sleep 1
for e in $ERRS; do for v in $OLD $NEW; do
  s=f$e$v; fresh $s $v; printf '{\n  "theme": "dark",\n  "skipDangerousModePermissionPrompt": true\n}\n' > $A/h/$s/.claude/settings.json
  WITHKEY=1 start $s 2.1.$v $A/h/$s $A/w/$s --dangerously-skip-permissions
done; done
sleep 6
for e in $ERRS; do for v in $OLD $NEW; do trust f$e$v; done; done; sleep 3
for e in $ERRS; do for v in $OLD $NEW; do paste f$e$v "trigger $e now"; sleep 0.3; keys f$e$v Enter; done; done
# Wait (up to $WAIT s, default 6 min) for every session's final row; capture each the moment it shows.
left=""; for e in $ERRS; do for v in $OLD $NEW; do left="$left f$e$v"; done; done
t0=$SECONDS
while [ -n "${left// /}" ] && [ $((SECONDS - t0)) -lt ${WAIT:-360} ]; do
  next=""
  for s in $left; do
    if cap $s | grep -qE "$FINAL"; then sleep 1; v=${s: -3}; e=${s:1:${#s}-4}
      cap $s | sed 's/[[:space:]]*$//' > $A/cap/$v-160-final-$e.txt; echo "[$s] final after $((SECONDS - t0)) s"
    else next="$next $s"; fi
  done
  left=$next; sleep 2
done
missing=""; [ -n "${left// /}" ] && { missing=$left; echo "NO FINAL ROW:$left"; }
for e in $ERRS; do
  if [ ! -f "$A/cap/$OLD-160-final-$e.txt" ] || [ ! -f "$A/cap/$NEW-160-final-$e.txt" ]; then echo "[160-final-$e] MISSING"
  elif diff <(norm $A/cap/$OLD-160-final-$e.txt) <(norm $A/cap/$NEW-160-final-$e.txt) > $A/cap/diff-160-final-$e.txt 2>&1; then echo "[160-final-$e] SAME"; else echo "[160-final-$e] DIFF"; fi
  for v in $OLD $NEW; do echo "-- 2.1.$v $e:"; grep -E "$FINAL" $A/cap/$v-160-final-$e.txt 2>/dev/null | head -3; kill1 f$e$v; done
done
kill $MOCKPID 2>/dev/null
# Fail after cleanup when any session never showed its final row.
[ -z "$missing" ] || exit 1
