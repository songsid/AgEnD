import { simulatedHost } from "./fixtures/linux-runtime-5285/host.js";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { diagnoseLinux, probeFleet, type LinuxHost } from "../src/linux-runtime-host.js";
import { linuxUnit, serviceCommand, type LinuxServiceEnv } from "../src/linux-runtime-service.js";

const roots: string[] = [];
function scratch() {
  const root = mkdtempSync(join(tmpdir(), "linux-runtime-"));
  roots.push(root);
  return root;
}
afterEach(() => { for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true }); });

const profile = "a".repeat(32);
const ubuntu = 'ID=ubuntu\nVERSION_ID="22.04"';
const native: LinuxHost = {
  platform: "linux", arch: "x64", osRelease: ubuntu, node: "22.14.0", glibc: "2.35", kernel: "6.8.0",
  uid: 1000, systemd: true, userManager: true, freeBytes: 5_000_000,
};

describe("Linux target diagnostics", () => {
  it.each([{}, { osRelease: ubuntu.replace("22.04", "24.04"), node: "23.6.0" },
    { kernel: "5.15-microsoft-standard-WSL2", osRelease: "ID=debian", node: "24.0.0" },
    { kernel: "6.6-microsoft-standard-WSL2" }])("accepts supported hosts %j", patch => {
    expect(diagnoseLinux({ ...native, ...patch }, 10).ok).toBe(true);
  });
  it.each([{ platform: "darwin" }, { arch: "arm64" }, { kernel: "4.4-Microsoft" }, { osRelease: "ID=debian" },
    { osRelease: "ID=ubuntu\nVERSION_ID=20.04" }, { kernel: "microsoft-WSL2", osRelease: "ID=other" },
    { node: "22.13.1" }, { node: "23.5.1" }, { node: "20.19.0" }, { glibc: undefined }, { uid: 0 },
    { systemd: false }, { userManager: false }, { freeBytes: 1024 * 1024 }])("refuses %j", patch => {
    expect(diagnoseLinux({ ...native, ...patch }, 10).ok).toBe(false);
  });
  it("probes only an explicit HTTPS origin, with a bounded HEAD and no redirect", async () => {
    const request = vi.fn();
    for (const bad of ["http://localhost", "https://a:b@example.test", "https://example.test/path", "https://example.test/?q=x"])
      expect(() => probeFleet(bad, request)).toThrow("invalid-origin");
    expect(request).not.toHaveBeenCalled();
    const req = { on: vi.fn(), destroy: vi.fn() };
    request.mockImplementation((_url, _opts, done) => {
      queueMicrotask(() => done({ statusCode: 302, destroy: vi.fn() }));
      return req;
    });
    await expect(probeFleet("https://example.test", request)).resolves.toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][1]).toEqual({ method: "HEAD", agent: false, rejectUnauthorized: true });
    expect(req.destroy).toHaveBeenCalled();
    vi.useFakeTimers();
    try {
      request.mockReturnValue(req);
      const pending = probeFleet("https://example.test", request);
      await vi.advanceTimersByTimeAsync(5000);
      await expect(pending).resolves.toBe(false);
    } finally { vi.useRealTimers(); }
  });
  it("quotes systemd paths and rejects injected directives and invalid profiles", () => {
    const unit = linuxUnit("/path with %/node", "/a/$HOME/run", profile);
    expect(unit).toContain('ExecStart="/path with %%/node" "/a/$$HOME/run" run ' + profile);
    expect(unit).toContain("UMask=0077");
    expect(() => linuxUnit("/node", "/a\nExecStart=x", profile)).toThrow();
    expect(() => linuxUnit("/node", "/a", "../other")).toThrow();
  });
});

const unitName = "agend-linux-" + profile + ".service";
const unitPath = (home: string) => join(home, ".config/systemd/user", unitName);
const folder = (home: string) => join(home, ".agend-linux-runtime", profile);
function setup() {
  const home = scratch(), bundle = Buffer.from("fixture");
  let active = false;
  const manage = vi.fn((...args: string[]) => {
    if (args[1] === "--property=FragmentPath") return unitPath(home);
    if (args[1] === "--property=ActiveState") return active ? "active" : "inactive";
    if (args[0] === "enable") active = true;
    if (args[0] === "stop") active = false;
    return "";
  });
  const worker = { ready: vi.fn(() => true), run: vi.fn(async () => {}), disconnect: vi.fn() };
  const env: LinuxServiceEnv = { home, host: { ...native, uid: process.getuid!() }, node: "/usr/bin/node", manage, worker, bundle };
  const digest = createHash("sha256").update(bundle).digest("hex");
  const run = (command: string) => serviceCommand(env, command, profile, digest);
  return { home, run, manage, worker, env };
}

describe.skipIf(process.platform !== "linux" || !process.getuid?.())("Linux user service with a recording manager", () => {
  it("allows foreground startup on either side of service lock removal", async () => {
    const { home, run, worker } = setup();
    await run("install");
    const lock = folder(home) + ".lock";
    mkdirSync(lock);
    await run("run");
    rmSync(lock, { recursive: true });
    await run("run");
    expect(worker.run).toHaveBeenCalledTimes(2);
    symlinkSync("missing", lock);
    await expect(run("run")).rejects.toThrow("unavailable");
    expect(worker.run).toHaveBeenCalledTimes(2);
  });

  it("blocks ordinary start and foreground run during unfinished handoff", async () => {
    const { home, run, worker, manage } = setup();
    await run("install");
    manage.mockClear();
    const journal = folder(home) + ".lock";
    writeFileSync(journal, "pending", { mode: 0o600 });
    await expect(run("run")).rejects.toThrow("unavailable");
    await expect(run("start")).rejects.toThrow();
    expect(worker.run).not.toHaveBeenCalled();
    expect(manage).not.toHaveBeenCalled();
    expect(readFileSync(journal, "utf8")).toBe("pending");
  });

  it("keeps registration separate from start, stops before disconnect and preserves unrelated data", async () => {
    const { home, run, manage, worker } = setup();
    await run("install");
    expect(manage.mock.calls.map(args => args[0])).toEqual(["daemon-reload", "show"]);
    expect(statSync(folder(home)).mode & 0o777).toBe(0o700);
    expect(statSync(unitPath(home)).mode & 0o777).toBe(0o600);
    expect(await run("start")).toMatchObject({ active: true });
    expect(manage).toHaveBeenCalledWith("enable", "--now", unitName);
    expect(await run("status")).toMatchObject({ active: true, paired: true });
    await run("run");
    expect(worker.run).toHaveBeenCalledWith(folder(home), "native");
    await run("stop");
    expect(worker.disconnect).not.toHaveBeenCalled();
    await run("disconnect");
    expect(worker.disconnect).toHaveBeenCalledWith(folder(home));
    expect(manage.mock.calls.slice(-3).map(a => a[0])).toEqual(["stop", "show", "disable"]);
    const keep = join(folder(home), "notes");
    writeFileSync(keep, "keep");
    expect(await run("uninstall")).toMatchObject({ retained: true, installed: false });
    expect(readFileSync(keep, "utf8")).toBe("keep");
    expect(existsSync(unitPath(home))).toBe(false);
  });
  it("leaves a prior installation untouched when preflight fails or its bytes change", async () => {
    const { home, run, manage, env } = setup();
    await run("install");
    const entry = join(folder(home), "agend-runtime.mjs");
    const original = readFileSync(entry);
    manage.mockClear();
    env.host.systemd = false;
    expect(await run("install")).toMatchObject({ ok: false, checks: { systemd: false } });
    expect(readFileSync(entry)).toEqual(original);
    env.host.systemd = true;
    writeFileSync(entry, "changed");
    await expect(run("uninstall")).rejects.toThrow("installation-mismatch");
    expect(manage).not.toHaveBeenCalled();
    expect(readFileSync(entry, "utf8")).toBe("changed");
  });
  it("refuses a foreign unit and removes only new files on a failed registration", async () => {
    const { home, run, manage } = setup();
    manage.mockImplementation(() => "/somewhere/else");
    await expect(run("install")).rejects.toThrow("wrong-unit");
    expect(existsSync(folder(home))).toBe(false);
    expect(existsSync(unitPath(home))).toBe(false);
    writeFileSync(unitPath(home), "foreign");
    await expect(run("install")).rejects.toThrow();
    expect(readFileSync(unitPath(home), "utf8")).toBe("foreign");
  });
  it.each(["stop", "disconnect", "uninstall"])("clears a failed unit before %s completes", async command => {
    const { home, run, manage, worker } = setup();
    await run("install");
    manage.mockClear();
    manage.mockImplementation((...args) => {
      if (args[1] === "--property=FragmentPath") return unitPath(home);
      if (args[1] === "--property=ActiveState") return "failed";
      return "";
    });
    expect(await run(command)).toMatchObject({ ok: true });
    expect(manage.mock.calls.slice(1, 5)).toEqual([
      ["stop", unitName], ["show", "--property=ActiveState", "--value", unitName],
      ["reset-failed", unitName], ["disable", unitName],
    ]);
    expect(worker.disconnect).toHaveBeenCalledTimes(command === "stop" ? 0 : 1);
    expect(existsSync(unitPath(home))).toBe(command !== "uninstall");
  });
  it("preserves the installation and pairing if reset-failed fails", async () => {
    const { home, run, manage, worker } = setup();
    await run("install");
    manage.mockImplementation((...args) => {
      if (args[0] === "reset-failed") throw Error("manager unavailable");
      return args[1] === "--property=FragmentPath" ? unitPath(home) : "failed";
    });
    await expect(run("uninstall")).rejects.toThrow("manager unavailable");
    expect(manage).not.toHaveBeenCalledWith("disable", unitName);
    expect(worker.disconnect).not.toHaveBeenCalled();
    expect(existsSync(unitPath(home))).toBe(true);
  });
  it.each(["hard link", "different owner"])("refuses a profile with a %s before contacting the manager", async kind => {
    const { home, run, manage, env } = setup();
    await run("install");
    manage.mockClear();
    const entry = join(folder(home), "agend-runtime.mjs");
    if (kind === "hard link") linkSync(entry, join(home, "alias"));
    else env.host.uid = statSync(home).uid + 1;
    await expect(run("uninstall")).rejects.toThrow("unsafe-path");
    expect(manage).not.toHaveBeenCalled();
    expect(existsSync(entry)).toBe(true);
  });
  it("does not start, disconnect or remove a different service, or continue on uncertain stop", async () => {
    const { home, run, manage, worker } = setup();
    await run("install");
    manage.mockImplementation(() => "/foreign");
    await expect(run("stop")).rejects.toThrow("wrong-unit");
    expect(manage).not.toHaveBeenCalledWith("stop", unitName);
    manage.mockImplementation((...args) => args[1] === "--property=FragmentPath" ? unitPath(home) : "deactivating");
    await expect(run("uninstall")).rejects.toThrow("stop-unconfirmed");
    expect(worker.disconnect).not.toHaveBeenCalled();
    expect(existsSync(unitPath(home))).toBe(true);
    writeFileSync(unitPath(home), "foreign");
    await expect(run("start")).rejects.toThrow("installation-mismatch");
  });
  it("rejects unsafe paths, concurrent mutations and replacement in place", async () => {
    const { home, run, env } = setup();
    const path = join(home, ".agend-linux-runtime");
    await expect(serviceCommand(env, "install", profile, "bad")).rejects.toThrow("digest-mismatch");
    expect(existsSync(path)).toBe(false);
    symlinkSync(scratch(), path);
    await expect(run("install")).rejects.toThrow("unsafe-path");
    rmSync(path);
    mkdirSync(path, { mode: 0o700 });
    chmodSync(path, 0o755);
    await expect(run("install")).rejects.toThrow("unsafe-path");
    chmodSync(path, 0o700);
    await run("install");
    await expect(run("install")).rejects.toThrow();
    mkdirSync(join(path, profile + ".lock"));
    await expect(run("uninstall")).rejects.toThrow();
    expect(existsSync(unitPath(home))).toBe(true);
  });
});

describe.skipIf(process.platform !== "linux" || !process.getuid?.() || process.arch !== "x64")("standalone package", () => {
  it("requires an explicit install flag, independent of doctor, and reports root in the installed package", () => {
    const out = scratch(), home = scratch();
    execFileSync(process.execPath, [resolve("scripts/build-linux-runtime.mjs"), out], { timeout: 15000 });
    const { file, sha256 } = JSON.parse(readFileSync(join(out, "bundle-manifest.json"), "utf8"));
    const preload = join(out, "root-fixture.mjs");
    // No privilege change. Report uid 0 and root ownership only in the scratch child.
    writeFileSync(preload, simulatedHost + `
      os.userInfo = () => ({ uid: 0, homedir: home });
      const stat = fs.lstatSync;
      fs.lstatSync = (path, ...args) => {
        const st = stat(path, ...args);
        if (st && (path === home || String(path).startsWith(home + "/"))) st.uid = 0;
        return st;
      };
      syncBuiltinESMExports();
    `);
    let entry = join(out, file);
    function call(code: number, ...args: string[]) {
      const p = spawnSync(process.execPath, ["--import", preload, entry, ...args], {
        cwd: home, encoding: "utf8", timeout: 5000, env: { HOME: home },
      });
      expect(p.status, p.stderr + p.stdout).toBe(code);
      return JSON.parse(p.stdout);
    }
    expect(call(78, "doctor")).toMatchObject({ root: true, checks: { user: false } });
    expect(call(0, "doctor", "--allow-root")).toMatchObject({ root: true, checks: { user: true } });
    {
      const dir = join(home, ".claude");
      mkdirSync(dir, { mode: 0o700 });
      chmodSync(dir, 0o755);
      const credential = join(dir, ".credentials.json");
      writeFileSync(credential, "fixture", { mode: 0o600 });
      expect(call(0, "doctor", "--allow-root").issues).toBeUndefined();
      chmodSync(credential, 0o644);
      const info = call(78, "doctor", "--allow-root");
      expect(info.issues).toEqual([{ backend: "claude-code", reason: "credential-permissions", hint: expect.stringContaining("chmod 600") }]);
      expect(JSON.stringify(info)).not.toContain(home);
      chmodSync(dir, 0o775);
      expect(call(78, "doctor", "--allow-root").issues).toEqual([{ backend: "claude-code", reason: "unsafe-profile" }]);
      rmSync(dir, { recursive: true });
    }
    expect(call(78, "install", profile, sha256)).toMatchObject({ error: "unsupported-user",
      message: expect.stringContaining("--allow-root"), warning: expect.stringContaining("can change anything") });
    expect(call(78, "install", profile, sha256, "--other").error).toBe("usage");
    expect(existsSync(folder(home))).toBe(false);
    expect(call(0, "install", profile, sha256, "--allow-root")).toMatchObject({ installed: true, root: true });
    entry = join(folder(home), file);
    expect(call(0, "status", profile)).toMatchObject({ root: true, paired: false });
    expect(call(78, "start", profile, "--allow-root").error).toBe("usage");
    expect(call(78, "start", profile).error).toBe("unavailable");
    expect(call(0, "uninstall", profile)).toMatchObject({ installed: false });
  });

  it("rejects an unexpected bundle input before writing an entry", () => {
    const home = scratch();
    for (const sub of ["scripts", "src", "node_modules"]) mkdirSync(join(home, sub));
    const script = join(home, "scripts/build-linux-runtime.mjs");
    writeFileSync(script, readFileSync(resolve("scripts/build-linux-runtime.mjs")));
    const require = createRequire(import.meta.url);
    symlinkSync(dirname(require.resolve("esbuild/package.json")), join(home, "node_modules/esbuild"), "dir");
    writeFileSync(join(home, "package.json"), '{"version":"fixture"}');
    writeFileSync(join(home, "src/linux-runtime-cli.ts"), 'import "./unexpected.js";');
    writeFileSync(join(home, "src/unexpected.ts"), 'console.log("fixture");');
    const out = join(home, "out");
    const result = spawnSync(process.execPath, [script, out], {
      cwd: home, encoding: "utf8", timeout: 15000, env: { HOME: home, AGEND_HOME: join(home, "agend") },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Unexpected standalone Linux package dependency");
    expect(existsSync(join(out, "agend-runtime.mjs"))).toBe(false);
  });

  it("runs outside the repo in native and WSL2 homes without starting a worker", () => {
    const out = scratch();
    execFileSync(process.execPath, [resolve("scripts/build-linux-runtime.mjs"), out], { timeout: 15000 });
    const manifest = JSON.parse(readFileSync(join(out, "bundle-manifest.json"), "utf8"));
    const entry = join(out, manifest.file);
    const bytes = readFileSync(entry);
    expect(bytes.toString("utf8").startsWith("// agend-runtime linux x64 " + manifest.version + "\n")).toBe(true);
    expect(manifest).toMatchObject({ platform: "linux", arch: "x64", bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex") });
    const preload = join(out, "simulate.mjs");
    writeFileSync(preload, simulatedHost);
    for (const distro of ["ubuntu", "debian"]) {
      const home = scratch();
      function call(expected: number, ...args: string[]) {
        const p = spawnSync(process.execPath, ["--import", preload, entry, ...args], {
          cwd: home, encoding: "utf8", timeout: 5000, env: { HOME: home, TEST_DISTRO: distro },
        });
        expect(p.status, p.stderr + p.stdout).toBe(expected);
        return JSON.parse(p.stdout);
      }
      expect(call(0, "--version").version).toBe(manifest.version);
      {
        const dir = join(home, ".claude");
        mkdirSync(dir, { mode: 0o700 });
        chmodSync(dir, 0o755);
        const credential = join(dir, ".credentials.json");
        writeFileSync(credential, "fixture", { mode: 0o600 });
        expect(call(0, "doctor").issues).toBeUndefined();
        chmodSync(credential, 0o644);
        const info = call(78, "doctor");
        expect(info.issues).toEqual([{ backend: "claude-code", reason: "credential-permissions", hint: expect.stringContaining("chmod 600") }]);
        expect(JSON.stringify(info)).not.toContain(home);
        chmodSync(dir, 0o775);
        expect(call(78, "doctor").issues).toEqual([{ backend: "claude-code", reason: "unsafe-profile" }]);
        rmSync(dir, { recursive: true });
      }
      expect(call(0, "doctor").environment).toBe(distro === "ubuntu" ? "native" : "wsl2");
      expect(call(78, "install", profile, manifest.sha256, "--allow-root").error).toBe("invalid-command");
      expect(call(0, "install", profile, manifest.sha256)).toMatchObject({ installed: true, enabled: false });
      expect(readFileSync(join(folder(home), manifest.file))).toEqual(bytes);
      expect(call(0, "status", profile)).toMatchObject({ active: false, paired: false });
      for (const command of ["start", "run"]) expect(call(78, command, profile).error).toBe("unavailable");
      expect(call(0, "stop", profile).active).toBe(false);
      expect(call(0, "disconnect", profile).paired).toBe(false);
      expect(call(0, "uninstall", profile)).toMatchObject({ installed: false, retained: false });
      expect(existsSync(folder(home))).toBe(false);
      expect(existsSync(unitPath(home))).toBe(false);
      const calls = readFileSync(join(home, "calls"), "utf8");
      expect(calls).toContain("--user daemon-reload");
      // Exercise each cleanup command independently with failed vs inactive units.
      expect(calls.split("\n").filter(line => line === "--user reset-failed " + unitName))
        .toHaveLength(distro === "debian" ? 3 : 0);
      expect(calls).not.toMatch(/--user (start|enable)/);
    }
  }, 30000);
});
