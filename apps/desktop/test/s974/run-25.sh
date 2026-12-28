#!/usr/bin/env bash
# S-974: takes the pictures of the 2.5 web dashboard's first-use screens, in a container. A side branch's tool.
# Nothing of it runs on this computer: no server, no browser. See capture-25.mts for what runs inside.
#
#   Usage: run-25.sh <checkout of release/2.5-alpha>     (read only; it must have no tracked change)
#
# The container, within the same bounds as test/e2e/docker-run.sh and with its image:
#   --network none          loopback only: it cannot reach this computer's fleet, or anything else
#   read-only               the 2.5 checkout's source folders (no .git, no docs, no website), this checkout's
#                           node_modules (the two branches differ in one dependency's patch version, `ws`), the pinned
#                           Chromium, this folder, and two font files (copies in out/s974/fonts): one for Chinese,
#                           one for the arrow signs the dashboard uses, which the image's own fonts do not have
#   out/s974/pics-25        the one place on this computer the container can write
#   no home                 the container's user has an empty home of its own, in the container's /tmp
#   --cap-drop ALL, no-new-privileges, 3 GB, 2 CPUs, removed when it ends, and a time limit inside for every set
#   seccomp-chromium.json   the e2e container's profile, so that Chromium's own sandbox works; never --no-sandbox
# Never here: --privileged, --cap-add, seccomp=unconfined, the Docker socket, the host's network, a home folder.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
desktop=$(cd "$here/../.." && pwd -P)
repo=$(cd "$desktop/../.." && pwd -P)
target=$(cd "${1:?usage: run-25.sh <checkout of release/2.5-alpha>}" && pwd -P)
out="$desktop/out/s974/pics-25"
fonts="$desktop/out/s974/fonts"
image="agend3-desktop-e2e:$(sha256sum "$desktop/test/e2e/Dockerfile" | cut -c1-12)"
node=/repo/node_modules/@songsid/agend-node-linux-x64/bin/node

for needed in "$here/capture-25.mts" "$here/chrome-sandboxed.sh" "$here/stand-in/claude" "$desktop/test/e2e/seccomp-chromium.json" \
              "$repo/node_modules/tsx/dist/cli.mjs" "$repo/node_modules/@songsid/agend-node-linux-x64/bin/node" \
              "$desktop/node_modules/playwright-core/package.json" "$desktop/.browsers/chromium-1255/chrome-linux64/chrome" \
              "$fonts/NotoSansCJKtc-Regular.otf" "$fonts/DejaVuSans.ttf" "$target/src/fleet-manager.ts" "$target/scripts/manual/smoke-fixture/index.mts"; do
  [ -e "$needed" ] || { echo "missing $needed" >&2; exit 2; }
done
docker image inspect "$image" >/dev/null 2>&1 || { echo "missing image $image: build it once with test/e2e/docker-run.sh" >&2; exit 2; }
head=$(git -C "$target" rev-parse HEAD)
[ -z "$(git -C "$target" status --porcelain --untracked-files=no)" ] || { echo "the 2.5 checkout has tracked changes: not photographed" >&2; exit 2; }
echo "s974: photographing $head with the tools of $(git -C "$repo" rev-parse HEAD)"

mounts=(-v "$repo/node_modules:/repo/node_modules:ro" -v "$desktop/node_modules:/pw/node_modules:ro" -v "$desktop/.browsers:/browsers:ro"
        -v "$here:/work:ro" -v "$fonts:/usr/share/fonts/truetype/noto-cjk:ro")
for part in assets launcher package.json packages scripts src templates tests tsconfig.json vendor; do
  [ -e "$target/$part" ] || { echo "missing $target/$part" >&2; exit 2; }
  mounts+=(-v "$target/$part:/repo/$part:ro")
done

rm -rf "$out"
mkdir -p "$out"
name="agend3-s974-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT INT TERM
failed=0
for set in setup general empty; do
  path=/usr/bin:/bin
  [ "$set" = setup ] && path=/work/stand-in:/usr/bin:/bin
  echo "s974: set $set"
  code=0
  docker run --rm --init --name "$name" \
    --network none --memory 3g --memory-swap 3g --cpus 2 --pids-limit 2048 \
    --cap-drop ALL --security-opt no-new-privileges --security-opt "seccomp=$desktop/test/e2e/seccomp-chromium.json" \
    --shm-size 1g --tmpfs /tmp:exec,mode=1777,size=1500m \
    "${mounts[@]}" -v "$out:/out" \
    -e HOME=/tmp/home -e XDG_CONFIG_HOME=/tmp/home/.config -e CLAUDE_CONFIG_DIR=/tmp/home/.claude -e CODEX_HOME=/tmp/home/.codex \
    -e PATH="$path" -e LANG=C.UTF-8 -e TERM=dumb -e TZ=Asia/Taipei \
    -e REPO=/repo -e PW_DIR=/pw -e CHROME=/work/chrome-sandboxed.sh -e OUT=/out -e SET="$set" -e REPO_HEAD="$head" \
    -w /repo "$image" /bin/bash -c 'mkdir -p /tmp/home && exec timeout 420 "$0" /repo/node_modules/tsx/dist/cli.mjs /work/capture-25.mts' "$node" \
    > "$out/run-$set.log" 2>&1 || code=$?
  echo "s974: set $set ended with exit code $code; $(grep -c '^ok  ' "$out/run-$set.log" || true) ok, $(grep -c '^FAIL' "$out/run-$set.log" || true) failed"
  [ "$code" -eq 0 ] || failed=$((failed + 1))
done
echo "s974: $(find "$out" -name '*.png' | wc -l) pictures in $out; sets that did not end with 0: $failed"
[ -f "$out/chromium-starts.txt" ] && echo "s974: Chromium starts: $(wc -l < "$out/chromium-starts.txt"), with a sandbox-off switch left: $(grep -vc 'left=0$' "$out/chromium-starts.txt" || true)"
exit "$failed"
