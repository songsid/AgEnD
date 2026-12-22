/**
 * The bounds of the end-to-end test's container, as the 3.0 team's leader set them for this prototype. They are
 * checked here, in the unit tests, because the container run itself cannot tell a wrapper that became looser.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// dist-test/test/unit → the package folder, where the wrapper and the profile are kept as they are in the repository.
const e2e = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "test", "e2e");
const wrapper = readFileSync(join(e2e, "docker-run.sh"), "utf-8");
/** The wrapper without its comments: what it does, not what it says it never does. */
const commands = wrapper.split("\n").filter(line => !line.trimStart().startsWith("#")).join("\n");

interface Rule { names: string[]; action: string; args?: unknown[]; includes?: Record<string, unknown>; excludes?: Record<string, unknown> }
const profile = JSON.parse(readFileSync(join(e2e, "seccomp-chromium.json"), "utf-8")) as { defaultAction: string; syscalls: Rule[] };
const unconditional = (rule: Rule): boolean => rule.action === "SCMP_ACT_ALLOW" && !(rule.args?.length) && !Object.keys(rule.includes ?? {}).length && !Object.keys(rule.excludes ?? {}).length;

test("the container is offline, without capabilities, capped, removed afterwards, and never privileged", () => {
  for (const needed of ["--network none", "--cap-drop ALL", "--security-opt no-new-privileges", "--memory 3g", "--cpus 2", "--rm", `"seccomp=$here/seccomp-chromium.json"`]) {
    assert.ok(commands.includes(needed), `missing ${needed}`);
  }
  for (const banned of ["--privileged", "--cap-add", "unconfined", "docker.sock", "--network host", "--net host", "--net=host", "--network=host", "--pid ", "--pid=", "--ipc", "--device", "--userns"]) {
    assert.ok(!commands.includes(banned), `must not use ${banned}`);
  }
});

test("every mount is read-only except the one results folder, and none is a home folder", () => {
  const literal = [...commands.matchAll(/-v\s+"([^"]+)"/g)].map(match => match[1]!);
  assert.deepEqual(literal.sort(), ["$desktop/$part:$desktop/$part:ro", "$desktop/$part:$desktop/$part:ro", "$out:/out", "$repo/$part:$repo/$part:ro"]);
  assert.match(commands, /out="\$desktop\/out\/e2e"/);
  const parts = [...commands.matchAll(/for part in ([^;]+);/g)].flatMap(match => match[1]!.trim().split(/\s+/));
  // The last one is the pinned Chromium, mounted for the agent-browser suite only.
  assert.deepEqual(parts.sort(), [".agend-runtime.json", ".agend-runtime.key", ".agend-tmux.json", ".browsers", "dist", "dist", "dist-test", "launcher", "node_modules", "node_modules", "package.json", "package.json", "templates", "test/e2e/run.mjs"].sort());
  assert.match(commands, /if \[ "\$want_browser" -eq 1 \]; then\n  for part in \.browsers; do/);
  for (const banned of ["$HOME", "~", "/home/", ".agend\"", ".agend/", ".config", ".ssh", ".claude", "/var/run", "/tmp:"]) {
    for (const mount of [...literal, ...parts]) assert.ok(!mount.includes(banned) || mount === ".agend-runtime.json" || mount === ".agend-runtime.key" || mount === ".agend-tmux.json", `${mount} must not mount ${banned}`);
  }
  // Nothing may be mounted outside the three loops and the results folder.
  assert.equal((commands.match(/-v\s/g) ?? []).length, 4);
  assert.ok(!commands.includes("--mount") && !commands.includes("--volume") && !commands.includes("--volumes-from"));
});

test("the image is built with no stored login and nothing from this computer in it", () => {
  assert.match(commands, /DOCKER_CONFIG="\$anonymous" docker build /);
  assert.match(commands, /-f "\$here\/Dockerfile" "\$context"/);
  const dockerfile = readFileSync(join(e2e, "Dockerfile"), "utf-8");
  assert.ok(!/^\s*(COPY|ADD)\b/m.test(dockerfile));
});

test("the syscall filter still denies by default, and adds exactly clone, unshare and chroot to Docker's own rules", () => {
  assert.equal(profile.defaultAction, "SCMP_ACT_ERRNO");
  const last = profile.syscalls.at(-1)!;
  assert.deepEqual([...last.names].sort(), ["chroot", "clone", "unshare"]);
  assert.ok(unconditional(last));
  // In Docker's own rules (all but ours), none of the calls that create or enter namespaces, change the root, load
  // code into the kernel or mount anything is allowed without a condition.
  const sensitive = ["chroot", "clone", "clone3", "unshare", "setns", "mount", "umount2", "pivot_root", "bpf", "init_module", "finit_module", "kexec_load", "open_by_handle_at", "perf_event_open", "userfaultfd", "io_uring_setup", "keyctl", "add_key"];
  const open = profile.syscalls.slice(0, -1).filter(unconditional).flatMap(rule => rule.names).filter(name => sensitive.includes(name));
  assert.deepEqual(open, []);
  assert.ok(profile.syscalls.length > 30 && profile.syscalls.slice(0, -1).some(rule => rule.names.includes("read") && unconditional(rule)));
});
