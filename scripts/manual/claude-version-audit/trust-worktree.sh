#!/bin/bash
# 2.1.341 audit (M-4359): the trust dialog when Claude starts in a git worktree of another repository. 2.1.341 has new
# repository-trust text ("This directory is part of the repository at", "Yes, trust this repository", "Trusting it
# trusts that whole repository, including its other worktrees and subdirectories."). AgEnD instances often run in a
# worktree, and preTrust() records only the launch folder (projects[<cwd>].hasTrustDialogAccepted).
# Fresh copies of pass1's onboarded k home; a scratch repository with one commit and a linked worktree beside it:
#   wt        launched in the worktree, nothing trusted; then Down and Enter (each captured)
#   wtpt      launched in the worktree with projects[<worktree>] pre-trusted, as AgEnD's preTrust() writes it
#   wtroot    launched in the worktree with projects[<main checkout>] pre-trusted
#   wtsub     launched in <worktree>/pkg, nothing trusted
#   main      launched in the main checkout, nothing trusted (the control)
#   psettings launched in <main>/proj, which has its own .claude/settings.json with a permission rule, the main
#             checkout pre-trusted (trusted through a parent only): 2.1.341's "Its settings declare project permission
#             rules … (it is trusted through a parent directory so far)" with "No, start without it"
#   pcwd      the same folder pre-trusted itself, as AgEnD's preTrust() writes it (the control: no dialog expected)
# Needs pass1.sh run first (the k homes) and mockapi.py on $PORT. Captures: $A/cap/<ver>-98-trust-wt-<case>[-step].txt.
set -u; . "$(dirname "$0")/lib.sh"
fail=0; bad() { echo "FAIL: $*" >&2; fail=1; }
for v in $OLD $NEW; do
  [ -x "$A/2.1.$v" ] || bad "no executable binary $A/2.1.$v"
  [ -f "$A/h/k$v/.claude/.claude.json" ] || bad "no onboarded home $A/h/k$v (run pass1.sh first)"
done
command -v git >/dev/null || bad "git is not installed"
[ $fail = 0 ] || exit 2
cases="wt wtpt wtroot wtsub main psettings pcwd"
for v in $OLD $NEW; do
  for c in $cases; do
    n=tw$c-$v; home=$A/h/$n; root=$A/w/$n
    rm -rf "${home:?}" "${root:?}"; cp -a "$A/h/k$v" "$home"; mkdir -p "$root/main"
    git -C "$root/main" init -q && git -C "$root/main" -c user.name=audit -c user.email=audit@example.invalid commit -q --allow-empty -m init \
      && git -C "$root/main" worktree add -q "$root/wt" -b wt || bad "repo $root"
    mkdir -p "$root/wt/pkg"
    mkdir -p "$root/main/proj/.claude" && printf '{"permissions":{"allow":["Bash(ls:*)"]}}\n' > "$root/main/proj/.claude/settings.json"
    cwd=$root/wt; [ $c = wtsub ] && cwd=$root/wt/pkg; [ $c = main ] && cwd=$root/main
    case $c in psettings|pcwd) cwd=$root/main/proj;; esac
    key=; [ $c = wtpt ] && key=$root/wt; [ $c = wtroot ] && key=$root/main; [ $c = psettings ] && key=$root/main; [ $c = pcwd ] && key=$root/main/proj
    if [ -n "$key" ]; then python3 -I - "$home/.claude/.claude.json" "$key" <<'PY' || bad "pre-trust $key"
import json, sys
p, k = sys.argv[1:]; o = json.load(open(p)); o.setdefault("projects", {}).setdefault(k, {})["hasTrustDialogAccepted"] = True; json.dump(o, open(p, "w"))
PY
    fi
    WITHKEY=1 start $n 2.1.$v "$home" "$cwd" || bad "start $n"
  done
done
sleep 12
for v in $OLD $NEW; do for c in $cases; do cap tw$c-$v | sed 's/[[:space:]]*$//' > "$A/cap/$v-98-trust-wt-$c.txt"; done; done
for v in $OLD $NEW; do keys twwt-$v Down; done; sleep 2
for v in $OLD $NEW; do cap twwt-$v | sed 's/[[:space:]]*$//' > "$A/cap/$v-98-trust-wt-wt-down.txt"; done
for v in $OLD $NEW; do keys twwt-$v Enter; done; sleep 6
for v in $OLD $NEW; do cap twwt-$v | sed 's/[[:space:]]*$//' > "$A/cap/$v-98-trust-wt-wt-after.txt"; done
for v in $OLD $NEW; do for c in $cases; do kill1 tw$c-$v; done; done
for l in wt wtpt wtroot wtsub main psettings pcwd wt-down wt-after; do
  if diff <(norm $A/cap/$OLD-98-trust-wt-$l.txt) <(norm $A/cap/$NEW-98-trust-wt-$l.txt) > $A/cap/diff-98-trust-wt-$l.txt; then echo "[98-trust-wt-$l] SAME"; else echo "[98-trust-wt-$l] DIFF ($(wc -l < $A/cap/diff-98-trust-wt-$l.txt) lines)"; fi
done
[ $fail = 0 ] || exit 1
