#!/bin/bash
# Offline muse capture run (1.4.14 audit 2026-10-28; 1.4.15 additions 2026-11-10; 1.4.23: the quit menu, 2026-11-17). Run INSIDE a disposable container as an unprivileged user (1.4.15: the image's `rh`, uid 1000, with /home/u owned by it):
#   docker run -d --name m --network none --memory 2g --cpus 2 --pids-limit 256 \
#     -v <dir with this script and mock.py>:/rig:ro -v <binary dir>:/opt/musebin:ro -v <out>:/home/u/out <node+tmux+python3 image> sleep infinity
#   docker exec m sh -c 'mkdir -p /home/u/bin && cp /opt/musebin/muse /home/u/bin/muse && chmod +x /home/u/bin/muse'
#   docker exec m bash /rig/capture.sh
# mock.py is used with its /home/rh/audit paths rewritten to /home/u/audit (sed). Nothing reaches a network or account.
A=/home/u/audit; T="tmux -L audit"; MUSE=/home/u/bin/muse; W=/home/u/work
mkdir -p $A $W /home/u/out
mode(){ printf '%s' "$1" > $A/mockmode; }
args(){ printf '%s' "$1" > $A/mockargs; }
fresh(){ H=/home/u/h-$1; rm -rf $H; mkdir -p $H/.config; }
envline(){ echo "env -i HOME=$H XDG_CONFIG_HOME=$H/.config PATH=/usr/local/bin:/usr/bin:/bin TERM=xterm-256color LANG=C.UTF-8 MUSE_UPDATE_INTERVAL_SECONDS=31536000 $1"; }
start(){ local keyenv=$1; shift; $T kill-session -t m 2>/dev/null || true
  $T new-session -d -s m -x 120 -y 36 -c $W; $T set-option -t m remain-on-exit on >/dev/null
  $T send-keys -t m "clear; $(envline "$keyenv") $MUSE $*; echo EXITED=\$?" Enter; picker; }
# Since 1.5.4 a fresh home starts with a colour picker. Kept once; Escape skips it, as AgEnD does. Any other first screen is left alone.
picker(){ local i s free=0; for i in $(seq 1 24); do sleep 0.25; s=$($T capture-pane -p -t m)
  if grep -q 'Match my terminal' <<<"$s"; then sleep 0.5; [ -e /home/u/out/first-run-colors.pane.txt ] || cap first-run-colors; $T send-keys -t m Escape; sleep 0.5; return; fi
  if grep -qE '^❯|Trust this|Log in with|^EXITED=[0-9]' <<<"$s"; then free=$((free+1)); [ $free -ge 5 ] && return; fi; done; }
paste(){ $T set-buffer -- "$1"; $T paste-buffer -p -t m; sleep 0.3; $T send-keys -t m Enter; }
cap(){ $T capture-pane -p -t m | sed 's/[[:space:]]*$//' | grep -v '^Pane is dead' > /home/u/out/$1.pane.txt; echo "captured $1"; }
memtool(){ printf '%s' "$1" > $A/mocktool; }
# The approval prompts themselves: with the judge ("Auto-review") off, as before it existed. Nothing is approved: Escape, or left.
person(){ # person <name> <tool> <args> <words> [more flags]
  fresh $1; mode tool; memtool $2; args "$3"; start "$KEY" $META --trust-workspace --approval-judge off $5; sleep 9; paste "$4"; sleep 8; cap $1; $T send-keys -t m Escape; sleep 3; cap $1-after-esc; paste "/quit"; sleep 2; }
approvals(){ person person-escalated bash '{"command":"echo hi","sandbox_permissions":"require_escalated","justification":"audit"}' "do it"
  person person-untrusted bash '{"command":"ls -la"}' "do it" "--approval-mode untrusted"
  person person-memory-write add_memory '{"path":"notes.md","content":"remember the audit"}' "save a note about the audit"
  person person-memory-edit edit_memory '{"path":"notes.md","old_str":"a","new_str":"b"}' "fix the note please" "--approval-mode untrusted"
  rm -f $A/mocktool; }
ask(){ fresh $1; mode tool; memtool request_user_input; args "{\"questions\":[$2]}"; start "$KEY" $META $PROD; sleep 9; [ -n "$3" ] && { $T resize-window -t m -x $3 -y 36; sleep 1; }; paste "ask me"; sleep 6; cap $1; }
leave(){ $T send-keys -t m Escape; sleep 2; paste "/quit"; sleep 2; }
# Sessions live under sessions/YYYY/MM/DD/<id> (AgEnD's museSessionDirs walks the same layout).
sid(){ find $H/.local/share/muse/sessions -mindepth 4 -maxdepth 4 -type d -printf "%T@ %f\n" 2>/dev/null | sort -n | tail -1 | cut -d" " -f2; }
sfile(){ find $H/.local/share/muse/sessions -path "*/$1/session.jsonl" | head -1; }
META="--provider meta --base-url http://127.0.0.1:18800 --model mock-model"; PROD="--disable-approval --trust-workspace"; KEY="META_API_KEY=dummy-key"
sed 's#/home/rh/audit#/home/u/audit#g' /rig/mock.py > $A/mock.py
printf '{"data":[{"id":"mock-model"}]}' > $A/mockcatalog
mode text; (python3 $A/mock.py >/home/u/out/mock.stderr 2>&1 &); sleep 1
$T new-session -d -s keep "sleep 100000"          # the server stays: ending the last session ended it too, and the next start could come a moment too early
# ONLY=prompts: the prompts for a person, and the workspace question in a narrow pane too; nothing else.
if [ "${ONLY:-}" = prompts ]; then
  approvals
  fresh trust; start "$KEY" $META; sleep 8; cap first-run-trust-dialog; $T resize-window -t m -x 72 -y 36; sleep 1; cap first-run-trust-narrow
  fresh untr; mode tool; args '{"command":"ls -la"}'; start "$KEY" $META --trust-workspace --approval-mode untrusted; sleep 9; paste "do it"; sleep 8; cap approval-untrusted-staged; $T send-keys -t m 1; sleep 6; cap approval-untrusted-after-1; paste "/quit"; sleep 2
  printf effort > $A/tipid; fresh tipeffort; mode text; start "$KEY" $META $PROD; sleep 9; paste "summarise the readme please"; sleep 14; cap tip-effort; paste "/quit"; sleep 2
  $T kill-server 2>/dev/null; echo RUN-DONE; exit 0
fi
fresh echo; start "" --provider echo $PROD --echo-delay-ms 3000; sleep 8; cap echo-idle
paste "hello echo"; sleep 1.2; cap echo-busy; sleep 6; cap echo-done
paste "cancel me"; sleep 1; $T send-keys -t m Escape; sleep 1.5; cap echo-after-escape
$T send-keys -t m C-u; sleep 0.3; paste "/quit"; sleep 3; cap echo-quit; ID=$(sid)
start "" --provider echo $PROD --echo-delay-ms 3000 resume $ID; sleep 8; cap echo-resumed; paste "/quit"; sleep 2
fresh rm; start "" --provider echo $PROD resume 01a00000-0000-7000-8000-000000000000; sleep 6; cap resume-missing
fresh trust; start "$KEY" $META; sleep 8; cap first-run-trust-dialog
fresh lo; start "" --trust-workspace; sleep 8; cap logged-out
fresh meta; mode text; start "$KEY" $META $PROD; sleep 9; cap meta-idle; paste "say something"; sleep 6; cap meta-done; paste "/quit"; sleep 2
fresh esc; mode tool; args '{"command":"echo hi","sandbox_permissions":"require_escalated","justification":"audit"}'; start "$KEY" $META $PROD; sleep 9; paste "do it"; sleep 8; cap prod-escalation-denied; paste "/quit"; sleep 2
fresh appr; start "$KEY" $META --trust-workspace; sleep 9; paste "do it"; sleep 8; cap approval-escalated; $T send-keys -t m Escape; sleep 4; cap approval-escalated-after-esc; paste "/quit"; sleep 2
fresh untr; args '{"command":"ls -la"}'; start "$KEY" $META --trust-workspace --approval-mode untrusted; sleep 9; paste "do it"; sleep 8; cap approval-untrusted-staged; $T send-keys -t m 1; sleep 6; cap approval-untrusted-after-1; paste "/quit"; sleep 2
fresh rl; mode 429; start "$KEY" $META $PROD; sleep 9; paste "do it"; sleep 7; cap prod-rate-limited; $T send-keys -t m Escape; sleep 1; paste "/quit"; sleep 2
fresh ul; mode 402; start "$KEY" $META $PROD; sleep 9; paste "do it"; sleep 7; cap prod-usage-limit; paste "/quit"; sleep 2
# 1.4.15 audit: the memory-write approval ("Would you like to allow this memory write?"), under AgEnD's production
# flags and with approval on (the prompt itself), via muse.add_memory / muse.edit_memory.
fresh memprod; mode tool; memtool add_memory; args '{"path":"notes.md","content":"remember the audit"}'; start "$KEY" $META $PROD; sleep 9; paste "save a note about the audit"; sleep 8; cap prod-memory-write; paste "/quit"; sleep 2
fresh memappr; memtool add_memory; args '{"path":"notes.md","content":"remember the audit"}'; start "$KEY" $META --trust-workspace; sleep 9; paste "save a note about the audit"; sleep 8; cap approval-memory-write; $T send-keys -t m Escape; sleep 4; cap approval-memory-write-after-esc; paste "/quit"; sleep 2
fresh memok; memtool add_memory; args '{"path":"notes.md","content":"remember the audit"}'; start "$KEY" $META --trust-workspace; sleep 9; paste "save a note about the audit"; sleep 8; $T send-keys -t m Enter; sleep 5; cap approval-memory-write-after-enter; paste "/quit"; sleep 2
for sc in project personal; do
  fresh mp$sc; memtool add_memory; args "{\"path\":\"notes.md\",\"content\":\"remember\",\"scope\":\"$sc\"}"; start "$KEY" $META --trust-workspace; sleep 9; paste "save a note about the audit"; sleep 8; cap approval-memory-$sc; $T send-keys -t m Escape; sleep 3; paste "/quit"; sleep 2
  fresh pp$sc; start "$KEY" $META $PROD; sleep 9; paste "save a note about the audit"; sleep 8; cap prod-memory-$sc; paste "/quit"; sleep 2
done
fresh mu; memtool add_memory; args '{"path":"notes.md","content":"remember"}'; start "$KEY" $META --trust-workspace --approval-mode untrusted; sleep 9; paste "save a note about the audit"; sleep 8; cap approval-memory-untrusted; $T send-keys -t m Escape; sleep 3; paste "/quit"; sleep 2
fresh memedit; memtool edit_memory; args '{"path":"notes.md","old_str":"a","new_str":"b"}'; start "$KEY" $META $PROD; sleep 9; paste "fix the note please"; sleep 8; cap prod-memory-edit; paste "/quit"; sleep 2
rm -f $A/mocktool
# 1.4.15 audit: the transient post-turn "Double checking" phase (echo, captured at 10 / 15 s after the reply).
fresh dbl; start "" --provider echo $PROD --echo-delay-ms 3000; sleep 8; paste "hello echo"; sleep 1.2; sleep 10; cap echo-double-checking; sleep 5; cap echo-done-later; paste "/quit"; sleep 2
# 1.4.15 audit: the post-turn feature tip drawn in the empty composer (the mock answers the tip picker with tipid).
for tip in side-chat resume effort; do
  printf '%s' "$tip" > $A/tipid; fresh tip$tip; mode text; start "$KEY" $META $PROD; sleep 9; paste "summarise the readme please"; sleep 14; cap tip-$tip; paste "/quit"; sleep 2
done
rm -f $A/tipid
orphan(){ local name=$1 m=$2 a=$3; fresh $name; mode $m; [ -n "$a" ] && args "$a"; start "$KEY" $META $PROD --disable-sandbox; sleep 9; paste "please do the long thing"; sleep 6; cap $name-inflight
  local id=$(sid); pkill -9 -f "^$MUSE"; sleep 2; mode text; start "$KEY" $META $PROD --disable-sandbox resume $id; sleep 9; cap $name-resumed
  paste "carry on"; sleep 7; cap $name-after-turn; paste "/quit"; sleep 3; cap $name-quit
  local f=$(sfile $id); { grep -m1 route_facts $f; grep orphaned_by_process_loss $f; } > /home/u/out/$name-session.jsonl 2>/dev/null; pkill -f "^$MUSE" 2>/dev/null; sleep 1; }
orphan orphan-stream slow ""
orphan orphan-tool tool '{"command":"sleep 300"}'
orphan orphan-bg tool '{"command":"sleep 300","yield_time_ms":1000}'
# 1.4.23 audit: the quit menu with local work still running (MUSE_QUIT_HINT / museLocalWorkQuitActive) — a background task, /quit,
# Down once, Escape. Never "Exit anyway". --disable-sandbox only so the task runs in this container (as the orphan runs).
fresh quitlw; mode tool; args '{"command":"sleep 300","yield_time_ms":100}'; start "$KEY" $META $PROD --disable-sandbox; sleep 9
paste "start background work"; sleep 8; cap prod-background-work
paste "/quit"; sleep 2; cap prod-quit-with-local-work; $T send-keys -t m Down; sleep 1; cap quit-menu-cursor2
$T send-keys -t m Escape; sleep 1.5; cap quit-menu-after-esc; pkill -f "^$MUSE" 2>/dev/null; sleep 1
# 1.5.x: structured questions (request_user_input): one answer, a narrow pane, several answers, two pages with the review. Nothing is submitted.
Q1='{"id":"scope","header":"Scope","question":"Which scope should the audit cover?","options":[{"label":"Detectors only"},{"label":"Detectors and docs"}]}'
Q2='{"id":"tone","header":"Tone","question":"Which tone should the docs use?","options":[{"label":"Plain"},{"label":"Formal"}]}'
QM='{"id":"parts","header":"Parts","question":"Which parts should change?","options":[{"label":"Detectors only"},{"label":"Detectors and docs"}],"selection":{"mode":"multiple","min_selections":1,"max_selections":2}}'
approvals
ask question-single "$Q1"; $T send-keys -t m Tab; sleep 1; cap question-note; leave; leave
ask question-narrow "$Q1" 72; leave
ask question-multi "$QM"; $T send-keys -t m Enter; sleep 1; cap question-multi-toggled; leave
ask question-two "$Q1,$Q2"; $T send-keys -t m Enter; sleep 1.5; cap question-two-second; $T send-keys -t m Enter; sleep 1.5; cap question-two-review; leave
rm -f $A/mocktool
$T kill-server 2>/dev/null; echo RUN-DONE
