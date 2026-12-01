#!/bin/bash
# cross-org.sh <label> <org-uuid> <account-uuid> <flags-json> [version] [tui|print] [file|token] [sent|refused]
# 2.1.333 audit (M-4043): does a conversation carried to a profile signed in to ANOTHER organization still send?
# 2.1.333 adds "Nothing was sent: this session can't continue on your current sign-in …" (StoredLoginHeldBackError,
# reasons session_owner_*), checked against the transcript's `session-owner` record, behind the server flag
# tengu_calm_fern. This copies the rig's session home (rig.sh up: h1-aged-backup, org …0002) into a fresh case directory,
# as AgEnD's carry does (claude-carry.ts: the same transcript under another CLAUDE_CONFIG_DIR), signs the copy in to a
# fake <org-uuid> and serves <flags-json> through the flag proxy (and the CLI's cached flags, as the fetch is async).
#   auth file:  the copy's .credentials.json (a claude.ai login), <account-uuid>/<org-uuid> in its oauthAccount;
#   auth token: no .credentials.json; a fake CLAUDE_CODE_OAUTH_TOKEN (AgEnD's managed setup-token launch,
#               claude-credential-launch.ts) with CLAUDE_CODE_ORGANIZATION_UUID=<org-uuid>.
# It launches --continue (tui) or --continue -p (print), sends one message with a unique marker, and checks the
# outcome against the last argument: sent = the mock answered THAT message (its request in requests.log, a reply after
# the marker in the transcript, exit 0 in print mode) and no refusal recorded; refused = no mock request for the marker
# and the refusal recorded. Exit 0 only when the outcome matches. Frames go to $RIG/frames/<label>-*.txt. Same
# isolation as rig.sh: the namespace's private tmux server, the Messages mock, FAKE tokens, no real account.
#   RIG=<rig.sh dir> BIN=<dir with 2.1.<v>> cross-org.sh co-on 00000000-0000-4000-8000-0000000000b2 00000000-0000-4000-8000-0000000000b1 '{"tengu_calm_fern":true}'
set -eu
usage() { echo "usage: RIG=… BIN=… cross-org.sh <label> <org-uuid> <account-uuid> <flags-json> [version] [tui|print] [file|token] [sent|refused]" >&2; exit 2; }
[ $# -ge 4 ] || usage
R=${RIG:?set RIG to the rig.sh directory}; B=${BIN:?set BIN to the binaries directory}; T() { tmux -S "$R/sock" "$@"; }
label=$1 org=$2 acct=$3 flags=$4 v=${5:-333} mode=${6:-tui} auth=${7:-file} expect=${8:-sent}
UUID='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
# Validate everything before anything is created or removed: a label is a plain name, never a path or a rig directory.
[[ $label =~ ^[a-z0-9][a-z0-9-]{0,31}$ ]] || { echo "bad label: $label" >&2; exit 2; }
case $label in h1|h1-aged-backup|w1|frames|bin|hold|first|acc-*|case-*) echo "reserved label: $label" >&2; exit 2;; esac
[[ $org =~ $UUID && $acct =~ $UUID ]] || { echo "org and account must be UUIDs" >&2; exit 2; }
[[ $v =~ ^[0-9]{3}$ ]] || usage
case $mode in tui|print) ;; *) usage;; esac
case $auth in file|token) ;; *) usage;; esac
case $expect in sent|refused) ;; *) usage;; esac
python3 -I -c 'import json,sys; assert isinstance(json.loads(sys.argv[1]), dict)' "$flags" || { echo "flags must be a JSON object" >&2; exit 2; }
for f in "$R/h1-aged-backup/.claude/.claude.json" "$R/envs3" "$R/sock" "$R/requests.log" "$B/2.1.$v"; do [ -e "$f" ] || { echo "missing $f (run rig.sh up first)" >&2; exit 2; }; done
mkdir -p "$R/frames"
H=$(mktemp -d "$R/case-$label.XXXX"); cp -a "$R/h1-aged-backup/." "$H/"
P="$R/frames/$(basename "$H")"   # this invocation's own output files: a repeated label never reads an earlier run's
marker="cross-org probe $label $(od -An -N4 -tx4 /dev/urandom | tr -d ' ')"
python3 -I - "$H/.claude/.claude.json" "$org" "$acct" "$flags" <<'PY'
import json, sys
path, org, acct, flags = sys.argv[1:]
o = json.load(open(path)); o["oauthAccount"]["organizationUuid"] = org; o["oauthAccount"]["accountUuid"] = acct
o["cachedGrowthBookFeatures"] = {**o.get("cachedGrowthBookFeatures", {}), **json.loads(flags)}
json.dump(o, open(path, "w"))
PY
printf '%s' "$flags" > "$R/flags.json"
envs=$(sed "s#$R/h1 #$H #; s#$R/h1/#$H/#g" "$R/envs3")
if [ "$auth" = token ]; then
  rm -f "$H/.claude/.credentials.json"
  envs="$envs CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-$(printf 'rig%.0s' $(seq 30)) CLAUDE_CODE_ORGANIZATION_UUID=$org"   # fake, built at run time
fi
session="cx-$label"; requests_before=$(wc -l < "$R/requests.log")
T kill-session -t "$session" 2>/dev/null || true
rc=""
if [ "$mode" = print ]; then
  T new-session -d -s "$session" -x 160 -y 50 -c "$R/w1" "env -i PATH=/usr/bin:/bin $envs $B/2.1.$v --dangerously-skip-permissions --continue -p '$marker' > $P-print.txt 2>&1; echo \$? > $P-print.rc; sleep 3600"
  for _ in $(seq 1 60); do [ -s "$P-print.rc" ] && break; sleep 0.5; done
  rc=$(cat "$P-print.rc" 2>/dev/null || echo timeout); sed 's/^/  print: /' "$P-print.txt"
else
  T new-session -d -s "$session" -x 160 -y 50 -c "$R/w1" "env -i PATH=/usr/bin:/bin $envs $B/2.1.$v --dangerously-skip-permissions --continue; echo EXITED rc=\$?; sleep 3600"
  for _ in $(seq 1 40); do sleep 0.5; T capture-pane -p -t "$session" | grep -q '❯' && break; done
  sleep 3; T capture-pane -p -t "$session" > "$P-0-ready.txt"
  T send-keys -t "$session" -l "$marker"; sleep 0.5; T send-keys -t "$session" Enter; sleep 8
  T capture-pane -p -t "$session" > "$P-1-after.txt"
fi
T kill-session -t "$session" 2>/dev/null || true
# The verdict: the mock's log since this case began, the transcript (the marker's turn) and the screen.
python3 -I - "$H" "$R/requests.log" "$requests_before" "$marker" "$mode" "$rc" "$expect" "$([ "$mode" = print ] && echo "$P-print.txt" || echo "$P-1-after.txt")" <<'PY'
import glob, json, os, sys
home, log, before, marker, mode, rc, expect, frame = sys.argv[1:]
asked = [r for r in map(json.loads, open(log).read().splitlines()[int(before):]) if marker in (r.get("last") or "")]
# Bound to this turn: the one transcript that holds the marker, and in it only the rows after the marker's own row.
files = glob.glob(home + "/.claude/projects/*/*.jsonl")
text = lambda r: json.dumps(r.get("message", {}).get("content", ""), ensure_ascii=False)
turns = []
for f in files:
    rows = [json.loads(l) for l in open(f) if l.strip()]
    hits = [i for i, r in enumerate(rows) if r.get("type") == "user" and marker in text(r)]
    if hits: turns.append((f, rows, hits))
replied = refused_rows = False
rows = []
if len(turns) == 1 and len(turns[0][2]) == 1:
    _, rows, (at,) = turns[0]
    # The turn ends at the next independent prompt: a user row that is not only tool results (those continue the turn).
    def prompt(r):
        c = r.get("message", {}).get("content")
        return r.get("type") == "user" and not r.get("isMeta") and not (isinstance(c, list) and c and all(isinstance(x, dict) and x.get("type") == "tool_result" for x in c))
    end = next((i for i in range(at + 1, len(rows)) if prompt(rows[i])), len(rows))
    turn = rows[at + 1:end]
    chain = {rows[at].get("uuid")}                            # the marker's row and the turn's rows descended from it
    for r in turn:
        if r.get("parentUuid") in chain and r.get("uuid"): chain.add(r["uuid"])
    replied = any(r.get("type") == "assistant" and r.get("uuid") in chain and "mock reply" in text(r) for r in turn)
    refused_rows = any("stored_login_refused" in json.dumps(r) or "Nothing was sent" in json.dumps(r) for r in turn)
# The screen after the typed marker (tui), or this run's own print output (print: the CLI never echoes the prompt).
screen = open(frame).read() if os.path.exists(frame) else ""
screen_after = screen if mode == "print" else (screen.split(marker, 1)[1] if marker in screen else "")
refused = refused_rows or "Nothing was sent" in screen_after
owners = sorted({(r.get("accountUuid"), r.get("organizationUuid")) for r in rows if r.get("type") == "session-owner"})
print(f"  transcripts holding the marker {len(turns)}, requests for the marker {len(asked)}, reply in its turn {replied}, refusal recorded {refused}, print exit {rc or '-'}, owners {owners}")
sent = len(asked) >= 1 and replied and not refused and (mode != "print" or rc == "0")
held = len(asked) == 0 and refused and len(turns) <= 1   # a refused send may never reach the transcript
ok = sent if expect == "sent" else held
print(("PASS" if ok else "FAIL") + f" expected {expect}")
sys.exit(0 if ok else 1)
PY
