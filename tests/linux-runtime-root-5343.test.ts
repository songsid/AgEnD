import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { diagnoseLinux, type LinuxHost } from "../src/linux-runtime-host.js";
import { linuxUnit, serviceCommand } from "../src/linux-runtime-service.js";

// Simulate only ownership of this test's scratch paths. No service or real user changes.
const owner = vi.hoisted(() => ({ home: "", foreign: "" }));
vi.mock("node:fs", async original => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, lstatSync(path: string) {
    const st = fs.lstatSync(path);
    if (owner.home && (path === owner.home || path.startsWith(owner.home + "/")))
      st.uid = path === owner.foreign ? 1001 : 0;
    return st;
  } };
});

const profile = "d".repeat(32);
const host: LinuxHost = { platform: "linux", arch: "x64", node: "22.22.3", glibc: "2.35", uid: 0,
  kernel: "6.6-microsoft-standard-WSL2", osRelease: "ID=ubuntu\nVERSION_ID=22.04",
  freeBytes: 5000000, userManager: true, systemd: true };
function fixture() {
  const home = owner.home = mkdtempSync(join(tmpdir(), "linux-root-"));
  const unit = join(home, ".config/systemd/user", "agend-linux-" + profile + ".service");
  const folder = join(home, ".agend-linux-runtime", profile);
  const entry = join(folder, "agend-runtime.mjs");
  const node = "/usr/bin/node", bundle = Buffer.from("test"), digest = createHash("sha256").update(bundle).digest("hex");
  let active = false;
  const manage = vi.fn((...args: string[]) => {
    if (args[1] === "--property=FragmentPath") return unit;
    if (args[1] === "--property=ActiveState") return active ? "active" : "inactive";
    if (args[0] === "enable") active = true;
    if (args[0] === "stop") active = false;
    return "";
  });
  const worker = { ready: () => true, run: vi.fn(async () => {}), disconnect: vi.fn() };
  const run = (cmd: string, allowRoot = false) =>
    serviceCommand({ home, node, bundle, host, manage, worker }, cmd, profile, digest, allowRoot);
  return { home, folder, entry, unit, node, manage, run, worker };
}
afterEach(() => {
  if (owner.home) rmSync(owner.home, { recursive: true, force: true });
  owner.home = owner.foreign = "";
});

describe.skipIf(process.platform !== "linux")("explicit per-profile Linux root choice", () => {
  it("explains the default refusal without creating state, even after an opted-in doctor", async () => {
    const { home, run, manage } = fixture();
    expect(diagnoseLinux(host, 1)).toMatchObject({ ok: false, root: true, checks: { user: false } });
    expect(diagnoseLinux(host, 1, true)).toMatchObject({ ok: true, root: true });
    expect(diagnoseLinux({ ...host, uid: -1 }, 1, true).ok).toBe(false);
    expect(diagnoseLinux({ ...host, userManager: false }, 1, true).ok).toBe(false);
    expect(await run("install")).toMatchObject({ ok: false, error: "unsupported-user",
      message: expect.stringContaining("--allow-root"), warning: expect.stringContaining("as root") });
    expect(existsSync(join(home, ".agend-linux-runtime"))).toBe(false);
    expect(manage).not.toHaveBeenCalled();
  });
  it("round trips under the user manager, then forgets the choice and preserves unrelated files", async () => {
    const { folder, entry, unit, run, worker } = fixture();
    expect(await run("install", true)).toMatchObject({ root: true, enabled: false, warning: expect.stringContaining("as root") });
    expect(await run("start")).toMatchObject({ active: true });
    expect(await run("status")).toMatchObject({ active: true, root: true });
    await run("run");
    expect(worker.run).toHaveBeenCalledWith(folder, "wsl2");
    expect(await run("stop")).toMatchObject({ active: false });
    await run("disconnect");
    expect(worker.disconnect).toHaveBeenCalledWith(folder);
    const note = join(folder, "keep");
    writeFileSync(note, "keep");
    expect(await run("uninstall")).toMatchObject({ retained: true });
    expect(readFileSync(note, "utf8")).toBe("keep");
    expect(existsSync(entry) || existsSync(unit)).toBe(false);
    expect(await run("install")).toMatchObject({ ok: false });
  });
  it("refuses a non-root unit even on a direct foreground run", async () => {
    const { entry, node, unit, run, worker } = fixture();
    await run("install", true);
    writeFileSync(unit, linuxUnit(node, entry, profile));
    await expect(run("start")).rejects.toThrow("installation-mismatch");
    await expect(run("run")).rejects.toThrow("installation-mismatch");
    await expect(run("run", true)).rejects.toThrow("invalid-command");
    expect(worker.run).not.toHaveBeenCalled();
  });
  it.each(["home", "folder", "unit", "entry"] as const)("keeps the owner and mode checks for %s", async key => {
    const f = fixture();
    await f.run("install", true);
    owner.foreign = f[key];
    await expect(f.run("start")).rejects.toThrow("unsafe-path");
    owner.foreign = "";
    chmodSync(f[key], 0o777);
    await expect(f.run("run")).rejects.toThrow("unsafe-path");
    expect(f.worker.run).not.toHaveBeenCalled();
  });
});
