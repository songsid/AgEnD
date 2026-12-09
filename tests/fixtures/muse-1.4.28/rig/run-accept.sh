#!/bin/bash
# M-4287 acceptance: run.sh plus read-only node and the AgEnD checkout (src; its node_modules link is ../AgEnD/node_modules), so AgEnD's own card
# reader and answerRemoteCard drive the real muse. Usage: run-accept.sh <binary> <output> <repo> <node-prefix>
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
binary="$(realpath "$1")"; output="$(realpath "$2")"; repo="$(realpath "$3")"; nodeprefix="$(realpath "$4")"
nice -n 10 ionice -c 2 -n 7 bwrap --unshare-all --hostname offline-muse-audit --die-with-parent --ro-bind /usr /usr --ro-bind /lib /lib --ro-bind /lib64 /lib64 --ro-bind /bin /bin --proc /proc --dev /dev --tmpfs /tmp --bind "$output" /home/u --ro-bind "$root/rig" /harness --ro-bind "$binary" /audit-muse --ro-bind "$nodeprefix" /opt/node --tmpfs /w --ro-bind "$repo" /w/repo --ro-bind "$(realpath "$repo/node_modules")" /w/AgEnD/node_modules --clearenv --setenv AUDIT_PHASE accept --setenv HOME /home/u --setenv PATH /usr/bin:/bin --setenv TERM xterm-256color --setenv LANG C.UTF-8 --chdir /home/u /usr/bin/python3 /harness/controller.py
