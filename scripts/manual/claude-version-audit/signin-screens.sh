#!/bin/bash
# 2.1.337 audit (M-4172): the sign-in code steps AgEnD reads from a raw pty stream, offline (no account, no network).
# 2.1.337 "Changed dialogs to take fewer lines: text fields have no border": the OAuth screen's paste-code field lost its box.
# For each version, a fresh scratch home, run in the private tmux socket at 240×48 (the setup-token transport's size):
#   setup-token  `claude setup-token`  (Get a token for me; claude-setup-token-transport.ts reads the stripped stream)
#   authlogin    `claude auth login --claudeai`  (runtime-signin.ts reads its line output)
# A dead HTTPS proxy keeps it offline and BROWSER=false keeps a browser from opening. The raw stream is recorded with
# pipe-pane into $A/signin/<case>-<v>.raw; the rendered screen goes to $A/signin/<case>-<v>.txt.
set -u; . "$(dirname "$0")/lib.sh"
mkdir -p "$A/signin"
for c in setup-token authlogin; do for v in $OLD $NEW; do
  s=si-$c-$v; home=$A/h/$s; rm -rf "${A:?}/h/$s"; mkdir -p "$home/.claude"
  args=setup-token; [ $c = authlogin ] && args="auth login --claudeai"
  envs="HOME=$home CLAUDE_CONFIG_DIR=$home/.claude XDG_CONFIG_HOME=$home/.config XDG_DATA_HOME=$home/.local/share XDG_CACHE_HOME=$home/.cache XDG_STATE_HOME=$home/.local/state DISABLE_AUTOUPDATER=1 HTTPS_PROXY=http://127.0.0.1:9 HTTP_PROXY=http://127.0.0.1:9 BROWSER=false TERM=xterm-256color"
  rm -f "$A/signin/$c-$v.raw"
  t new-session -d -s "$s" -x 240 -y 48 "sleep 1.5; exec env -i PATH=/usr/bin:/bin $envs $A/2.1.$v $args"
  t pipe-pane -o -t "$s" "cat >> $A/signin/$c-$v.raw"
done; done
sleep 14
for c in setup-token authlogin; do for v in $OLD $NEW; do
  s=si-$c-$v; cap $s | sed 's/[[:space:]]*$//' > "$A/signin/$c-$v.txt"; echo "-- $c 2.1.$v:"; grep -v '^$' "$A/signin/$c-$v.txt" | tail -6; kill1 $s
done; done
