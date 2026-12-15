import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as processes from "../src/child-process.js";
import * as atomic from "../src/atomic-write.js";
import { validInventory } from "../src/linux-runtime-inventory.js";
import { enrollLinuxAccount, linuxInventory, linuxReadiness, type LinuxPolicy } from "../src/linux-runtime-readiness.js";

const owner = vi.hoisted(() => ({ changed: "" }));
vi.mock("node:fs", async original => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, lstatSync(path: string, options: { bigint: true }) {
    const st = fs.lstatSync(path, options);
    if (path === owner.changed) st.uid = st.uid === 0n ? 1n : 0n;
    return st;
  } };
});

describe.skipIf(process.platform !== "linux")("local launcher updates", () => {
  let home: string, root: string, launcher: string, policy: LinuxPolicy;
  const marker = () => join(home, "probed");
  function point(path: string) {
    rmSync(launcher, { force: true });
    symlinkSync(path, launcher);
  }
  function release(v: string, suffix = "", body = "") {
    const path = join(root, v + suffix);
    mkdirSync(dirname(path), { recursive: true, mode: 0o755 });
    writeFileSync(path, '#!/bin/sh\necho ran >> "$HOME/probed"\n' + body +
      '\ncase "$*" in\n"login status") echo "Logged in" >&2;;\n"auth status") echo \'{"loggedIn":true}\';;\n*) exit 2;; esac', { mode: 0o700 });
    point(path);
    return path;
  }
  function enroll(suffix = "", v = "2.1.9") {
    if (suffix) root = join(home, "packages/standalone/releases");
    release(v, suffix);
    return enrollLinuxAccount({ backend: suffix ? "codex" : "claude-code", name: "test", profile: home, executable: launcher }, home);
  }
  const persisted = (index = 0) => JSON.parse(readFileSync(policy.accounts[index].pin!.file, "utf8"));
  const ready = () => linuxReadiness(JSON.parse(JSON.stringify(policy)), {
    backend: policy.accounts[0].backend, name: "test", agentId: randomUUID(), workspace: { kind: "private" },
  });
  async function refused(reason: string) {
    const inventory = await linuxInventory(policy);
    expect(inventory.accounts[0]).toMatchObject({ status: "missing", reason });
    expect(validInventory(inventory)).toBe(true);
    inventory.accounts[0].status = "ready";
    expect(validInventory(inventory)).toBe(false);
    inventory.accounts[0].status = "missing";
    Object.assign(inventory.accounts[0], { reason: "rebind-required:unexpected" });
    expect(validInventory(inventory)).toBe(false);
    await expect(ready()).rejects.toThrow(reason);
  }

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "linux-update-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("AGEND_HOME", home);
    root = join(home, "claude/versions");
    launcher = join(home, "launcher");
    policy = { home, machineId: randomUUID(), roots: [], accounts: [] };
  });
  afterEach(() => {
    owner.changed = "";
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it.each(["", "/bin/codex", "/codex"])("pins numeric bumps across restarts and refuses rollback (%s)", async suffix => {
    policy.accounts = [enroll(suffix)];
    const old = policy.accounts[0].executable;
    const newer = release("2.1.10", suffix);
    // A fixture named codex must never be executed by the test process.
    if (suffix) vi.spyOn(processes, "execFile").mockImplementation(((file: string, args: string[], _options: unknown,
      cb: (err: null, out: string, stderr: string) => void) => {
      expect(file).toBe(newer);
      expect(args).toEqual(["login", "status"]);
      writeFileSync(marker(), "ran\n", { flag: "a" });
      cb(null, "", "Logged in");
    }) as unknown as typeof processes.execFile);
    expect((await ready()).binary).toBe(newer);
    const state = persisted();
    expect(state).toMatchObject({ version: "2.1.10", lastUpdate: { from: "2.1.9", to: "2.1.10" } });
    expect((await ready()).binary).toBe(newer);
    expect(persisted()).toEqual(state);
    point(old);
    await refused("rebind-required:downgrade");
    expect(readFileSync(marker(), "utf8")).toBe("ran\nran\n");
  });

  it("compares higher-order segments and keeps only the most recent note", async () => {
    policy.accounts = [enroll()];
    release("2.2.0");
    await ready();
    release("3.0.0");
    await ready();
    expect(persisted()).toEqual({ version: "3.0.0", lastUpdate: { from: "2.2.0", to: "3.0.0", at: expect.any(Number) } });
    release("2.99.99");
    await refused("rebind-required:downgrade");
  });

  it.each(["2.1.010", "2.1", "2.2.0x", "3.0.0-beta.1", "3.0.0-01", "v3.0.0", "3.0.0+build"])("refuses malformed %s", async v => {
    policy.accounts = [enroll()];
    release(v);
    await refused("rebind-required:outside-root");
  });

  it.each(["sibling", "elsewhere", "layout"])("rejects %s despite a higher version", async kind => {
    policy.accounts = [enroll("/bin/codex")];
    if (kind === "sibling") root += "-evil";
    if (kind === "elsewhere") root = join(home, "other/packages/standalone/releases");
    release("9.0.0", kind === "layout" ? "/codex" : "/bin/codex");
    await refused("rebind-required:outside-root");
  });

  it.each(["replaced", "root owner", "root mode", "file owner", "writable root", "writable bin", "writable file", "lock", "lost pin"])("fails closed on %s", async kind => {
    policy.accounts = [enroll("/bin/codex")];
    if (kind === "replaced") renameSync(root, root + ".old");
    const target = release("2.1.10", "/bin/codex");
    const file = policy.accounts[0].pin!.file;
    if (kind === "root owner") owner.changed = root;
    if (kind === "root mode") chmodSync(root, 0o711);
    if (kind === "file owner") owner.changed = target;
    if (kind === "writable root") chmodSync(root, 0o777);
    if (kind === "writable bin") chmodSync(dirname(target), 0o775);
    if (kind === "writable file") chmodSync(target, 0o775);
    if (kind === "lock") mkdirSync(file + ".lock");
    if (kind === "lost pin") rmSync(file);
    await refused("rebind-required");
    if (kind !== "lost pin") expect(persisted()).toEqual({ version: "2.1.9" });
    expect(() => readFileSync(marker())).toThrow();
  });

  it("does not probe or advance if the pin and note cannot be committed", async () => {
    policy.accounts = [enroll()];
    release("2.1.10");
    const write = vi.spyOn(atomic, "atomicWriteFileSync").mockImplementation(() => { throw Error("disk-full"); });
    await expect(ready()).rejects.toThrow("rebind-required");
    expect(write).toHaveBeenCalledTimes(1);
    expect(persisted()).toEqual({ version: "2.1.9" });
    expect(() => readFileSync(marker())).toThrow();
  });

  it("refuses a new target if the launcher changes before the atomic rename", async () => {
    policy.accounts = [enroll()];
    const old = policy.accounts[0].executable;
    release("2.1.10");
    const commit = atomic.atomicWriteFileSync;
    vi.spyOn(atomic, "atomicWriteFileSync").mockImplementationOnce((...args) => {
      point(old);
      return commit(...args);
    });
    await expect(ready()).rejects.toThrow("rebind-required");
    expect(persisted()).toEqual({ version: "2.1.9" });
    expect(() => readFileSync(marker())).toThrow();
  });

  it("advances only the selected account on a shared launcher", async () => {
    const a = enroll();
    const b = enrollLinuxAccount({ ...a, name: "other", executable: launcher }, home);
    policy.accounts = [a, b];
    release("3.0.0");
    await ready();
    expect(persisted(0).version).toBe("3.0.0");
    expect(persisted(1).version).toBe("2.1.9");
  });

  it("refuses another retarget during the auth probe without advancing twice", async () => {
    policy.accounts = [enroll()];
    release("3.0.0");
    release("2.1.10", "", 'ln -sfn "$HOME/claude/versions/3.0.0" "$HOME/launcher"');
    await expect(ready()).rejects.toThrow("rebind-required");
    expect(persisted().version).toBe("2.1.10");
  });
});
