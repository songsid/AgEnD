#!/usr/bin/env bash
# Runs the end-to-end test in a container. Nothing of the test runs on this computer: no fleet, no Electron, no X.
#
#   --network none          the container has loopback only: it cannot reach this computer's fleet, or anything else
#   built parts, read-only  only what the run reads (the lists below), each at the SAME path as here, because
#                           AgEnD's bundled Node and tmux are verified by path. Sources, tests, docs, .git and
#                           .claude are not in the container.
#   out/e2e, read-write     results, logs and screenshots: the one place on this computer the container can write
#   no home, no ~/.agend    the container's user has an empty home of its own
#   --cap-drop ALL, no-new-privileges, 3 GB, 2 CPUs, removed when it ends (--rm)
#   seccomp-chromium.json   Docker's default syscall filter plus ONE rule: clone, unshare and chroot, the three calls
#                           Chromium's own sandbox is built on, which the default refuses a container without
#                           capabilities. Without them Electron runs only with --no-sandbox, which the shell
#                           refuses by design. Where the file comes from: see README.md, "Build and test".
#
# Never here: --privileged, --cap-add, seccomp=unconfined, the Docker socket, the host's network, or a mount of a
# home folder (~/.agend, ~/.config, ~/.ssh, ~/.claude). test/unit/e2e-bounds.test.ts fails if one of them appears.
#
# Build first: `npm ci && npm run build` at the repository root, then `npm ci && npm run build` in apps/desktop.
#
# Usage: docker-run.sh [shell] [browser]     no argument: both suites.
#   shell     the window, the fleet and the dashboard (M1)
#   browser   the agent browser (M2). It needs the pinned Chromium in apps/desktop/.browsers (see README.md), which
#             is then mounted too, read-only. Without this suite the container sees exactly what it saw for M1.
set -euo pipefail

suites=("$@")
want_browser=1
if [ "${#suites[@]}" -gt 0 ]; then
  want_browser=0
  for suite in "${suites[@]}"; do
    case "$suite" in
      shell) ;;
      browser) want_browser=1 ;;
      *) echo "unknown suite: $suite (shell, browser)" >&2; exit 2 ;;
    esac
  done
fi

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
desktop=$(cd "$here/../.." && pwd -P)
repo=$(cd "$desktop/../.." && pwd -P)
out="$desktop/out/e2e"
node="$repo/node_modules/@songsid/agend-node-linux-x64/bin/node"
image="agend3-desktop-e2e:$(sha256sum "$here/Dockerfile" | cut -c1-12)"

for needed in "$here/seccomp-chromium.json" "$repo/dist/cli.js" "$repo/dist/e2e-isolation.js" "$node" \
              "$desktop/dist/main.cjs" "$desktop/dist-test/test/e2e/harness.js" "$desktop/node_modules/electron/dist/electron"; do
  [ -e "$needed" ] || { echo "missing $needed: build first (see the header of this file)" >&2; exit 2; }
done

# Which commit this checkout is at, and whether tracked files differ from it: in the log, so that a result can be tied
# to a head. The builds themselves are not checked against it: build at the commit you mean to test.
echo "e2e: checkout at $(git -C "$repo" rev-parse HEAD 2>/dev/null || echo "an unknown commit")$([ -z "$(git -C "$repo" status --porcelain --untracked-files=no 2>/dev/null)" ] || echo ", with uncommitted changes")"

# What the container sees of this computer, all read-only. From the repository: what the published AgEnD package
# holds (the built CLI, its templates, its launcher, its dependencies) and the receipts its install step wrote.
# From this folder: the built shell, the built tests, Electron, and the runner.
mounts=()
for part in dist templates launcher node_modules package.json .agend-runtime.json .agend-runtime.key .agend-tmux.json; do
  [ -e "$repo/$part" ] || { echo "missing $repo/$part: run npm ci and npm run build at the repository root" >&2; exit 2; }
  mounts+=(-v "$repo/$part:$repo/$part:ro")
done
for part in dist dist-test node_modules package.json test/e2e/run.mjs; do
  [ -e "$desktop/$part" ] || { echo "missing $desktop/$part: run npm ci and npm run build in apps/desktop" >&2; exit 2; }
  mounts+=(-v "$desktop/$part:$desktop/$part:ro")
done
# The agent-browser suite adds one thing: the pinned Chromium it drives.
if [ "$want_browser" -eq 1 ]; then
  for part in .browsers; do
    [ -d "$desktop/$part" ] || { echo "missing $desktop/$part: download the pinned Chromium first (see README.md, \"Build and test\")" >&2; exit 2; }
    mounts+=(-v "$desktop/$part:$desktop/$part:ro")
  done
fi

if ! docker image inspect "$image" >/dev/null 2>&1; then
  # The one step that uses the network: a public base image and public packages. It runs with an empty Docker
  # configuration, so no registry login stored on this computer can be sent with the pull. The build context is an
  # empty folder: the Dockerfile copies nothing in.
  anonymous=$(mktemp -d)
  context=$(mktemp -d)
  # Both folders go away however the build ends.
  cleanup() {
    [ -n "${context:-}" ] && [ -d "$context" ] && rmdir -- "$context"
    [ -n "${anonymous:-}" ] && [ -d "$anonymous" ] && rm -rf -- "$anonymous"
    return 0
  }
  trap cleanup EXIT
  DOCKER_CONFIG="$anonymous" docker build --build-arg UID="$(id -u)" --build-arg GID="$(id -g)" -t "$image" -f "$here/Dockerfile" "$context"
  cleanup
  trap - EXIT
fi

rm -rf "$out"
mkdir -p "$out"
# Which suites to run is told through the results folder, so the container's command line never changes.
if [ "${#suites[@]}" -gt 0 ]; then printf '%s\n' "${suites[*]}" > "$out/suites"; fi

exec docker run --rm --init --name "agend3-desktop-e2e-$$" \
  --network none --memory 3g --memory-swap 3g --cpus 2 --pids-limit 2048 \
  --cap-drop ALL --security-opt no-new-privileges --security-opt "seccomp=$here/seccomp-chromium.json" \
  --shm-size 1g --tmpfs /tmp:exec,mode=1777,size=1500m \
  "${mounts[@]}" -v "$out:/out" \
  -e AGEND_DESKTOP_E2E_CONTAINER=1 -e LANG=C.UTF-8 -e TERM=dumb \
  -w /home/rig "$image" "$node" "$desktop/test/e2e/run.mjs"
