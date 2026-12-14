import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staticBackendVersion } from "../../src/backend-version-static.js";
import { discoverOpenCode2 } from "../../src/backend/opencode2-probe.js";

const spawn = vi.hoisted(() => vi.fn<(command: string, args: string[]) => string | null | Promise<string | null>>());
vi.mock("../../src/binary-probe.js", async original => ({
  ...await original<typeof import("../../src/binary-probe.js")>(),
  spawnProbeCommand(command: string, args: string[]) {
    return { answer: Promise.resolve(spawn(command, args)), exited: Promise.resolve(), kill() {} };
  },
}));

function discover(path: string) {
  const paths = { probe: async () => ({ known: true as const, path }) };
  return discoverOpenCode2({ paths, home: "/fixture" });
}
afterEach(() => {
  spawn.mockReset();
  vi.resetModules(); // discard cached namespace and scope capability answers
});

describe("OpenCode 2 uses the #2078 version probe", () => {
  it("reads the npm package version without starting any child", async () => {
    const root = mkdtempSync(join(tmpdir(), "oc2-version-"));
    try {
      const pkg = join(root, "node_modules", "@opencode", "cli");
      mkdirSync(join(pkg, "bin"), { recursive: true });
      const path = join(pkg, "bin", "opencode.exe");
      writeFileSync(path, "", { mode: 0o755 });
      writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@opencode/cli", version: "2.5.1" }));
      expect(await discover(path)).toEqual({ path, version: "2.5.1" });
      expect(spawn).not.toHaveBeenCalled();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("rejects a shared opencode executable owned by a different 2.x npm package", async () => {
    const root = mkdtempSync(join(tmpdir(), "oc2-owner-"));
    try {
      const pkg = join(root, "node_modules", "other-cli");
      mkdirSync(join(pkg, "bin"), { recursive: true });
      const path = join(pkg, "bin", "opencode");
      writeFileSync(path, "", { mode: 0o755 });
      writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "other-cli", version: "2.5.1" }));
      expect(await staticBackendVersion("opencode2", path)).toBeNull();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("does not infer OpenCode 2 from a non-npm releases directory", async () => {
    const root = mkdtempSync(join(tmpdir(), "oc2-layout-"));
    try {
      const dir = join(root, "releases", "2.5.1");
      mkdirSync(dir, { recursive: true });
      const path = join(dir, "opencode");
      writeFileSync(path, "", { mode: 0o755 });
      expect(await staticBackendVersion("opencode2", path)).toBeNull();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it.runIf(process.platform === "linux")("requires a capped, netless exact-banner probe even for the shared name", async () => {
    const path = "/fixture/.opencode/bin/opencode";
    for (const banner of ["opencode v2.5.1", "opencode v1.19.6", "other v2.5.1", "2.5.1"]) {
      spawn.mockImplementation((_command, args) => args.includes("--version") ? banner : "ok");
      const result = await discover(path);
      expect(result).toEqual(banner === "opencode v2.5.1" ? { path, version: "2.5.1" } : null);
    }
    const probes = spawn.mock.calls.filter(([, args]) => args.includes("--version"));
    expect(probes).toHaveLength(4);
    for (const call of probes) expect(call).toEqual(["systemd-run", [
      "--user", "--scope", "-q", "-p", "MemoryMax=512M", "--", "unshare", "-rn", "--", "env",
      "DISABLE_AUTOUPDATER=1", "OPENCODE_DISABLE_AUTOUPDATE=1", "NO_UPDATE_NOTIFIER=1", "CI=1", path, "--version",
    ]]);
  });

  it.runIf(process.platform === "linux")("checks the exact shared executable for 1.x launch admission", async () => {
    const { openCodeLaunchMajor } = await import("../../src/backend-availability.js");
    const path = "/fixture/.opencode/bin/opencode";
    for (const [banner, major] of [["opencode v2.5.1", 2], ["1.19.6", 1], ["other 1.19.6", null]] as const) {
      spawn.mockImplementation((_command, args) => args.includes("--version") ? banner : "ok");
      expect(await openCodeLaunchMajor(path)).toBe(major);
      const [command, args] = spawn.mock.calls.at(-1)!;
      expect(command).toBe("systemd-run");
      expect(args).toContain("MemoryMax=512M");
      expect(args).toContain("OPENCODE_DISABLE_AUTOUPDATE=1");
      expect(args.slice(-2)).toEqual([path, "--version"]);
    }
  });

  it("leaves legacy admission unknown when network isolation is unavailable", async () => {
    const { openCodeLaunchMajor } = await import("../../src/backend-availability.js");
    spawn.mockReturnValue(null);
    expect(await openCodeLaunchMajor("/fixture/.opencode/bin/opencode")).toBeNull();
    expect(spawn.mock.calls.some(([, args]) => args.includes("--version"))).toBe(false);
  });

  it.runIf(process.platform === "linux")("keeps availability unknown after a netless capability timeout and retries", async () => {
    const { BackendAvailabilityStore, hostAvailabilityProbes } = await import("../../src/backend-availability.js");
    const store = new BackendAvailabilityStore(["opencode2"], {
      ...hostAvailabilityProbes, openCode2: () => discover("/fixture/shared"),
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      spawn.mockImplementationOnce(() => {
        queueMicrotask(() => vi.advanceTimersByTime(3000));
        return new Promise<string | null>(() => {});
      });
      await store.refresh();
      expect(spawn.mock.calls.map(([command]) => command)).toEqual(["unshare"]);
      expect(store.get("opencode2")?.state).toBe("unknown");
      spawn.mockImplementation((_command, args) => args.includes("--version") ? "opencode v2.5.1" : "ok");
      await store.refresh();
      expect(store.get("opencode2")).toMatchObject({ state: "usable", version: "2.5.1" });
    } finally { vi.useRealTimers(); }
  });

  it.runIf(process.platform === "linux")("keeps a version deadline distinct from a wrong major", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      spawn.mockImplementation((_command, args) => {
        if (!args.includes("--version")) return "ok";
        queueMicrotask(() => vi.advanceTimersByTime(5000));
        return new Promise<string | null>(() => {});
      });
      expect(await discover("/fixture/shared")).toBeUndefined();
      spawn.mockReturnValue("opencode v1.19.6");
      expect(await discover("/fixture/shared")).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it.each(["unshare", "systemd-run"])("does not execute a CLI without %s", async unavailable => {
    spawn.mockImplementation(command => command === unavailable ? null : "ok");
    expect(await discover("/fixture/.opencode/bin/opencode")).toBeNull();
    expect(spawn.mock.calls.some(([, args]) => args.includes("--version"))).toBe(false);
  });
});
