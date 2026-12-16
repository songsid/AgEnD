#!/usr/bin/env bash
# Run from the repository root via agend-lock rig after a matching GO.
set -euo pipefail
mode=${1:?mode}
kit=${2:?absolute scratch directory}
head=${3:?approved commit}
image=sha256:61bcdd3309ca3324e32aa4d78683d5d3d618fd943609ce4b9a96450807b3c235
case "$mode" in calibrate|calibrate-codex|muse|codex|control-muse|control-codex) ;; *) exit 2 ;; esac
test "$(git rev-parse HEAD)" = "$head"
test -z "$(git status --porcelain -- scripts/manual/offline-replay)"
test -d "$kit/bin"
mkdir "$kit/$mode"
awk '{print "load",$1;exit !($1<7.5)}' /proc/loadavg
if docker ps -a --format '{{.Names}}' | grep -E '^(agend-acc-|rh-|m4)' ||
   pgrep -af '^(.*/)?(chromium|chrome-headless-shell) ' || pgrep -af '^docker (build|buildx)'; then exit 2; fi
tag=agend.replay=$$
cleanup(){
  id=$(docker ps -aq --filter "label=$tag")
  if [[ -n "$id" ]]; then docker rm -f "$id"; fi
  echo "cleanup $(date -u +%FT%TZ) left=$(docker ps -aq --filter "label=$tag" | wc -l)"
}
trap cleanup EXIT
echo "lock $(date -u +%FT%TZ)"
timeout -k 5 225 docker run --init --rm --label "$tag" --name "agend-acc-replay-$$" \
  --network none --cpus 2 --memory 3g --pids-limit 512 --cap-drop ALL --security-opt no-new-privileges \
  --read-only --tmpfs /tmp:rw,exec,mode=1777 --tmpfs /home/u:rw,exec,mode=1777 --user "$(id -u):$(id -g)" \
  -v "$PWD/tests/fixtures/muse-1.4.28/rig/mock.py:/mock.py:ro" \
  -v "$PWD/scripts/manual/codex-version-audit/mock.mjs:/mock.mjs:ro" \
  -v "$kit/bin:/versions:ro" -v "$PWD/scripts/manual/offline-replay:/pilot:ro" -v "$kit/$mode:/home/u/out" \
  -e HOME=/home/u -e TERM=xterm-256color -e LANG=C.UTF-8 -w /home/u --entrypoint /usr/bin/python3 \
  "$image" -Bu /pilot/record.py "$mode"
