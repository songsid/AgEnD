#!/bin/bash
# Run from an isolated worktree. Binaries supplied by the operator; no installs/accounts.
#   CLAUDE_BINARIES=<folder with one Linux x64 binary per version, named by it> GUARD_RIG_VERSIONS=2.1.357,2.1.358 GUARD_RIG_OUTPUT=<fresh folder> run.sh
# A version must be in CLASSIC_GUARD_CLAUDE_VERSIONS here to run the production launch: add it, run this, keep it only if every case passes.
# Versions don't share anything: give each its own output folder to run several at once.
set -euo pipefail
: "${CLAUDE_BINARIES:?folder with one Linux x64 Claude Code binary per version, named by the version}"
: "${GUARD_RIG_VERSIONS:?comma-separated versions to run}"
: "${GUARD_RIG_OUTPUT:?fresh owned output directory}"
rig_repo="$(cd "$(dirname "$0")/../../.." && pwd)"
rig_node="$(realpath "$(command -v node)")"
rig_modules="$(realpath "$rig_repo/node_modules")"
mkdir -p "$GUARD_RIG_OUTPUT/home"
rig_output="$(realpath "$GUARD_RIG_OUTPUT")"
rig_versions=()
for version in ${GUARD_RIG_VERSIONS//,/ }; do rig_versions+=(--ro-bind "$(realpath -e "$CLAUDE_BINARIES/$version")" "/versions/$version"); done
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -keyout "$rig_output/server.key" -out "$rig_output/server.crt" \
  -subj '/CN=guard-fixture' -addext 'subjectAltName=DNS:api.anthropic.com,DNS:claude.ai,DNS:example.com' > "$rig_output/cert.log" 2>&1
bwrap --unshare-all --die-with-parent \
  --ro-bind /usr /usr --ro-bind /bin /bin --ro-bind /lib /lib --ro-bind /lib64 /lib64 \
  --proc /proc --dev /dev --tmpfs /tmp --tmpfs /etc \
  --ro-bind "$rig_repo" /repo --ro-bind "$rig_modules" /node_modules --ro-bind "$rig_node" /audit-node \
  "${rig_versions[@]}" \
  --bind "$rig_output" /rig --clearenv --setenv HOME /rig/home --setenv PATH /usr/bin:/bin \
  --setenv LANG C.UTF-8 --setenv TERM dumb --chdir /repo \
  --setenv GUARD_RIG_CASE "${GUARD_RIG_CASE:-}" \
  --setenv GUARD_RIG_VERSIONS "$GUARD_RIG_VERSIONS" \
  /audit-node /node_modules/tsx/dist/cli.mjs /repo/scripts/manual/classic-cli-guard/rig.mts
