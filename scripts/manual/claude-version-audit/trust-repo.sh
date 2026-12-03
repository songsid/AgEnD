#!/bin/bash
# 2.1.334 audit (M-4089): the trust dialog for a folder inside a git repository. 2.1.334 adds "This folder is part of the
# repository at: … Saying yes trusts that whole repository" when the repository root is not the launch folder (flag
# tengu_quiet_zebra, default on), and labels the accept row "Yes, I trust this folder and its repository" when it fits.
# Fresh copies of pass1's onboarded k home, a scratch repo (git init, nothing committed):
#   sub     launched in <repo>/pkg/sub, 160 columns; then Down (cursor on accept) and Enter (ready)
#   narrow  the same at 40 columns (too narrow for the long label)
#   root    launched at the repository root (the control: a plain folder)
#   ptsub   launched in <repo>/pkg/sub with projects[<sub>] pre-trusted, as AgEnD's preTrust() writes it
#   ptroot  the same with projects[<root>] pre-trusted
# Needs pass1.sh run first (the k homes) and mockapi.py on $PORT. Captures go to a fresh folder and replace the earlier
# ones in $A/cap only when every expected screen was seen; otherwise it exits non-zero and earlier evidence is kept.
set -u; . "$(dirname "$0")/lib.sh"
fail=0; bad() { echo "FAIL: $*" >&2; fail=1; }
for v in $OLD $NEW; do
  [ -x "$A/2.1.$v" ] || bad "no executable binary $A/2.1.$v"
  [ -f "$A/h/k$v/.claude/.claude.json" ] || bad "no onboarded home $A/h/k$v (run pass1.sh first)"
done
command -v git >/dev/null || bad "git is not installed"
[ $fail = 0 ] || exit 2
out=$(mktemp -d "$A/cap/.trust-repo.XXXXXX")
cases="sub narrow root ptsub ptroot"
for v in $OLD $NEW; do
  for c in $cases; do
    n=tr$c-$v; home=$A/h/$n; repo=$A/w/$n
    rm -rf "${home:?}" "${repo:?}"; cp -a "$A/h/k$v" "$home"; mkdir -p "$repo/pkg/sub"; git -C "$repo" init -q || bad "git init $repo"
    cwd=$repo/pkg/sub; [ $c = root ] && cwd=$repo
    key=; [ $c = ptsub ] && key=$repo/pkg/sub; [ $c = ptroot ] && key=$repo
    if [ -n "$key" ]; then python3 -I - "$home/.claude/.claude.json" "$key" <<'PY' || bad "pre-trust $key"
import json, sys
p, k = sys.argv[1:]; o = json.load(open(p)); o.setdefault("projects", {}).setdefault(k, {})["hasTrustDialogAccepted"] = True; json.dump(o, open(p, "w"))
PY
    fi
    WITHKEY=1 start $n 2.1.$v "$home" "$cwd" || bad "start $n"
    [ $c = narrow ] && t resize-window -t $n -x 40 -y 50
  done
done
sleep 10
for v in $OLD $NEW; do for c in $cases; do cap tr$c-$v | sed 's/[[:space:]]*$//' > "$out/$v-95-trust-repo-$c.txt"; done; done
for v in $OLD $NEW; do keys trsub-$v Down; done; sleep 2
for v in $OLD $NEW; do cap trsub-$v | sed 's/[[:space:]]*$//' > "$out/$v-96-trust-repo-sub-accept.txt"; done
for v in $OLD $NEW; do keys trsub-$v Enter; done; sleep 6
for v in $OLD $NEW; do cap trsub-$v | sed 's/[[:space:]]*$//' > "$out/$v-97-trust-repo-sub-after.txt"; done
for v in $OLD $NEW; do for c in $cases; do kill1 tr$c-$v; done; done

# Every expected screen, or no success: decline cursor first, the accept cursor after Down, the ready prompt after Enter,
# the repository text where the root is not the launch folder, and no dialog at all when pre-trusted.
want() { grep -qE "$2" "$out/$1" || bad "$1: expected /$2/"; }
never() { ! grep -qE "$2" "$out/$1" || bad "$1: unexpected /$2/"; }
# The ready composer, not just the banner (a blocked startup screen also shows the banner): an empty `❯` input row
# between two full-width rules, below the version banner. (2.1.334 paints the empty row as `❯` + a no-break space.)
isready() { python3 -I - "$1" "$2" <<'PY'
import re, sys
rows = open(sys.argv[1], encoding="utf-8").read().split("\n"); banner = "Claude Code v2.1." + sys.argv[2]
rule = re.compile(r"^─{20,}$")
top = next((i for i, r in enumerate(rows) if banner in r), None)
ok = top is not None and any(rule.match(rows[i - 1]) and re.match(r"^❯[ \u00a0]*$", rows[i]) and rule.match(rows[i + 1]) for i in range(top + 1, len(rows) - 1))
sys.exit(0 if ok else 1)
PY
}
ready() { isready "$out/$1" "$2" || bad "$1: expected the ready composer (empty ❯ row between rules) under the 2.1.$2 banner"; }
for v in $OLD $NEW; do
  for c in sub narrow root; do want $v-95-trust-repo-$c.txt '^ ❯ No, exit$'; want $v-95-trust-repo-$c.txt '^   Yes, I trust this folder'; done
  want $v-96-trust-repo-sub-accept.txt '^ ❯ Yes, I trust this folder'
  ready $v-97-trust-repo-sub-after.txt $v; never $v-97-trust-repo-sub-after.txt 'Yes, I trust this folder'
  never $v-95-trust-repo-root.txt 'part of the repository'
  for c in ptsub ptroot; do ready $v-95-trust-repo-$c.txt $v; never $v-95-trust-repo-$c.txt 'Yes, I trust this folder'; done
done
want $NEW-95-trust-repo-sub.txt '^   Yes, I trust this folder and its repository$'
want $NEW-95-trust-repo-sub.txt 'This folder is part of the repository'
want $NEW-95-trust-repo-narrow.txt '^   Yes, I trust this folder$'
want $NEW-95-trust-repo-narrow.txt 'This folder is part of the repository'
# Negative control: the same ready screen with its composer rows removed (the banner alone) must NOT pass as ready.
for v in $OLD $NEW; do
  grep -v '^❯' "$out/$v-97-trust-repo-sub-after.txt" > "$out/control-$v-banner-only.txt"
  grep -q "Claude Code v2\\.1\\.$v" "$out/control-$v-banner-only.txt" || bad "control-$v: the banner is missing from the control"
  ! isready "$out/control-$v-banner-only.txt" $v || bad "control-$v: a banner-only screen passed as ready (the check is too weak)"
  rm -f "$out/control-$v-banner-only.txt"
done
if [ $fail != 0 ]; then echo "trust-repo: captures left in $out; earlier evidence in $A/cap unchanged" >&2; exit 1; fi

mv -f "$out"/*.txt "$A/cap/" && rmdir "$out"
for l in 95-trust-repo-sub 95-trust-repo-narrow 95-trust-repo-root 95-trust-repo-ptsub 95-trust-repo-ptroot 96-trust-repo-sub-accept 97-trust-repo-sub-after; do
  if diff <(norm $A/cap/$OLD-$l.txt) <(norm $A/cap/$NEW-$l.txt) > $A/cap/diff-$l.txt; then echo "[$l] SAME"; else echo "[$l] DIFF ($(wc -l < $A/cap/diff-$l.txt) lines)"; fi
done
for v in $OLD $NEW; do echo "$v:"; grep -h "trust this folder" $A/cap/$v-9[56]-trust-repo-*.txt | sort | uniq -c; done
echo "trust-repo: OK"
