#!/bin/bash
# 2.1.334 audit (M-4089): the trust dialog for a folder inside a git repository. 2.1.334 labels the accept row
# "Yes, I trust this folder and its repository" when the repository root is not the launch folder (flag
# tengu_quiet_zebra, default on) and the label fits. Fresh copies of pass1's onboarded k home, a scratch repo
# (git init, nothing committed), launched in its subfolder (sub) and at its root (root, the control); 160 columns,
# plus 40 columns for the subfolder (too narrow for the long label). Then Down (cursor on accept) and Enter.
set -u; . "$(dirname "$0")/lib.sh"
for v in $OLD $NEW; do
  for c in sub root narrow; do
    n=tr$c-$v; home=$A/h/$n; repo=$A/w/$n
    rm -rf "${home:?}" "${repo:?}"; cp -a "$A/h/k$v" "$home"; mkdir -p "$repo/pkg/sub"; git -C "$repo" init -q
    cwd=$repo/pkg/sub; [ $c = root ] && cwd=$repo
    WITHKEY=1 start $n 2.1.$v "$home" "$cwd"
    [ $c = narrow ] && t resize-window -t $n -x 40 -y 50
  done
done
sleep 10
for v in $OLD $NEW; do for c in sub root narrow; do cap tr$c-$v | sed 's/[[:space:]]*$//' > $A/cap/$v-95-trust-repo-$c.txt; done; done
for v in $OLD $NEW; do keys trsub-$v Down; done; sleep 2
for v in $OLD $NEW; do cap trsub-$v | sed 's/[[:space:]]*$//' > $A/cap/$v-96-trust-repo-sub-accept.txt; done
for v in $OLD $NEW; do keys trsub-$v Enter; done; sleep 6
for v in $OLD $NEW; do cap trsub-$v | sed 's/[[:space:]]*$//' > $A/cap/$v-97-trust-repo-sub-after.txt; done
for l in 95-trust-repo-sub 95-trust-repo-root 95-trust-repo-narrow 96-trust-repo-sub-accept 97-trust-repo-sub-after; do
  if diff <(norm $A/cap/$OLD-$l.txt) <(norm $A/cap/$NEW-$l.txt) > $A/cap/diff-$l.txt; then echo "[$l] SAME"; else echo "[$l] DIFF ($(wc -l < $A/cap/diff-$l.txt) lines)"; fi
done
grep -h "trust this folder" $A/cap/*-95-trust-repo-*.txt $A/cap/*-96-*.txt | sort | uniq -c
for v in $OLD $NEW; do for c in sub root narrow; do kill1 tr$c-$v; done; done
