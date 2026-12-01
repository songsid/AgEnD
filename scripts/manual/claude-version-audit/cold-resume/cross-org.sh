#!/bin/bash
# cross-org.sh <name> <org-uuid> <account-uuid> <flags-json> [version] [-p]
# 2.1.333 audit (M-4043): does a conversation carried to a profile signed in to ANOTHER organization still send?
# 2.1.333 adds "Nothing was sent: this session can't continue on your current sign-in …" (StoredLoginHeldBackError,
# reasons session_owner_*), checked against the transcript's `session-owner` record, behind the server flag
# tengu_calm_fern. This copies the rig's session home (rig.sh up: h1-aged-backup, org …0002) as AgEnD's carry does
# (claude-carry.ts: the same transcript under another CLAUDE_CONFIG_DIR), signs the copy in to a fake <org-uuid>, serves
# <flags-json> through the flag proxy, launches `--continue` (or `--continue -p` with a 6th argument -p), sends one
# message and writes the screen to $RIG/frames/<name>-*.txt. Same isolation as rig.sh: the namespace's private tmux
# server, the Messages mock, FAKE tokens, no real account.
#   RIG=<rig.sh dir> BIN=<dir with 2.1.<v>> cross-org.sh x1 00000000-0000-4000-8000-0000000000b2 00000000-0000-4000-8000-0000000000b1 '{"tengu_calm_fern":true}'
set -eu
R=${RIG:?set RIG to the rig.sh directory}; B=${BIN:?set BIN to the binaries directory}; T() { tmux -S "$R/sock" "$@"; }
n=$1 org=$2 acct=$3 flags=$4 v=${5:-333} mode=${6:-}
H=$R/$n; rm -rf "${H:?}"; cp -a "$R/h1-aged-backup" "$H"
# The flags are also seeded into the CLI's cached copy, so the first request already sees them (the fetch is async).
python3 -I - "$H/.claude/.claude.json" "$org" "$acct" "$flags" <<'PY'
import json, sys
path, org, acct, flags = sys.argv[1:]
o = json.load(open(path)); o["oauthAccount"]["organizationUuid"] = org; o["oauthAccount"]["accountUuid"] = acct
o["cachedGrowthBookFeatures"] = {**o.get("cachedGrowthBookFeatures", {}), **json.loads(flags)}
json.dump(o, open(path, "w"))
PY
printf '%s' "$flags" > "$R/flags.json"
sed "s#$R/h1 #$H #; s#$R/h1/#$H/#g" "$R/envs3" > "$R/env-$n"
T kill-session -t "$n" 2>/dev/null || true
if [ "$mode" = "-p" ]; then
  T new-session -d -s "$n" -x 160 -y 50 -c "$R/w1" "env -i PATH=/usr/bin:/bin $(cat "$R/env-$n") $B/2.1.$v --dangerously-skip-permissions --continue -p 'hello after switch' > $R/frames/$n-print.txt 2>&1; echo EXIT=\$? >> $R/frames/$n-print.txt; sleep 3600"
  sleep 15; cat "$R/frames/$n-print.txt"
else
  T new-session -d -s "$n" -x 160 -y 50 -c "$R/w1" "env -i PATH=/usr/bin:/bin $(cat "$R/env-$n") $B/2.1.$v --dangerously-skip-permissions --continue; sleep 3600"
  for _ in $(seq 1 40); do sleep 0.5; T capture-pane -p -t "$n" | grep -q '❯' && break; done
  sleep 3; T capture-pane -p -t "$n" > "$R/frames/$n-0-ready.txt"
  T send-keys -t "$n" -l "hello after switch"; sleep 0.5; T send-keys -t "$n" Enter; sleep 8
  T capture-pane -p -t "$n" > "$R/frames/$n-1-after.txt"
  grep -v '^\s*$' "$R/frames/$n-1-after.txt" | tail -n 8
fi
# The owner records the copy holds now, and whether the flag reached the CLI (its cached copy of the server flags).
python3 -I - "$H" <<'PY'
import glob, json, sys
home = sys.argv[1]
for f in glob.glob(home + "/.claude/projects/*/*.jsonl"):
    owners = {(o.get("accountUuid"), o.get("organizationUuid")) for o in map(json.loads, open(f)) if o.get("type") == "session-owner"}
    refused = "stored_login_refused" in open(f).read()
    print("owners", sorted(owners), "refused", refused)
cached = json.load(open(home + "/.claude/.claude.json")).get("cachedGrowthBookFeatures", {})
print("cached tengu_calm_fern:", cached.get("tengu_calm_fern"))
PY
T kill-session -t "$n" 2>/dev/null || true
