import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Daemon } from "../../src/daemon.js";
import { OpenCodeBackend } from "../../src/backend/opencode.js";
import { discoverOpenCode2 } from "../../src/backend/opencode2-probe.js";
import * as types from "../../src/backend/types.js";
import * as probes from "../../src/binary-probe.js";
import * as availability from "../../src/backend-availability.js";
import { setLocale, t } from "../../src/locale.js";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  setLocale("en");
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "oc-major-"));
  roots.push(dir);
  vi.stubEnv("AGEND_HOME", dir);
  const bin = join(dir, ".opencode", "bin");
  mkdirSync(bin, { recursive: true });
  const path = join(bin, "opencode");
  const wrapper = join(bin, "opencode2");
  writeFileSync(path, "synthetic", { mode: 0o755 });
  writeFileSync(wrapper, '#!/bin/sh\nexec "$(dirname "$0")/opencode" "$@"\n', { mode: 0o755 });
  vi.spyOn(types, "resolveBinary").mockReturnValue(path);
  const backend = new OpenCodeBackend(dir);
  return { dir, path, wrapper, backend };
}

describe("OpenCode major at admission", () => {
  it("discovers the wrapper and falls back to the replaced executable even with no PATH entries", async () => {
    const { dir, path, wrapper } = fixture();
    for (const alias of [wrapper, null]) {
      const paths = { probe: async (name: string) => ({ known: true as const, path: name === "opencode2" ? alias : null }) };
      const version = vi.fn(async () => "2.5.1");
      expect(await discoverOpenCode2({ home: dir, paths, version })).toEqual({ path: alias ?? path, version: "2.5.1" });
      expect(version).toHaveBeenCalledWith(alias ?? path);
    }
  });

  it.each(["en", "zh-TW"] as const)("stops the 1.x daemon before preparation or session changes on 2.x (%s)", async locale => {
    setLocale(locale);
    const { dir, path, backend } = fixture();
    const major = vi.spyOn(availability, "openCodeLaunchMajor").mockResolvedValue(2);
    const logger: any = { child: () => logger, debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const daemon: any = new Daemon("probe", { backend: "opencode", working_directory: dir } as any, dir, false, backend, undefined, logger);
    writeFileSync(join(dir, "session-id"), "ses_saved");
    daemon.buildBackendConfig = () => ({ instanceDir: dir, workingDirectory: dir, instructions: "test", mcpServers: {} });
    daemon.prepareWhatsNew = vi.fn(() => { throw Error("too late"); });
    const prepare = vi.spyOn(backend, "prepareLaunch").mockResolvedValue();
    await expect(daemon.trySpawn()).rejects.toThrow(t("opencode.installed2"));
    expect(major).toHaveBeenCalledWith(path);
    expect(prepare).not.toHaveBeenCalled();
    expect(daemon.prepareWhatsNew).not.toHaveBeenCalled();
    expect(readFileSync(join(dir, "session-id"), "utf8")).toBe("ses_saved");
    expect(existsSync(join(dir, "opencode.json"))).toBe(false);
  });

  it("admits npm 1.x even with a separate wrapper, then refuses an in-place upgrade", async () => {
    const { dir, path, backend } = fixture();
    const pkg = join(dir, "node_modules", "opencode-ai");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "opencode-ai", version: "1.19.6" }));
    renameSync(path, join(pkg, "opencode"));
    symlinkSync(join(pkg, "opencode"), path);
    await backend.assertLaunchSupported();
    const config = { workingDirectory: dir, instanceDir: dir, skipResume: true } as types.CliBackendConfig;
    expect(backend.buildCommand(config)).toBe(path);
    writeFileSync(path, "replaced binary");
    expect(() => backend.writeConfig(config)).toThrow(types.UnsupportedCliError);
    expect(() => backend.buildCommand(config)).toThrow(types.UnsupportedCliError);
  });

  it.runIf(process.platform === "linux")("keeps the snapshot's v2 verdict without a scope until the executable changes", async () => {
    const { backend, path, dir } = fixture();
    let banner = "opencode v2.5.1";
    const spawn = vi.spyOn(probes, "spawnProbeCommand").mockImplementation((command, args) => ({
      answer: Promise.resolve(command === "systemd-run" ? null : args.includes("--version") ? banner : "ok"),
      exited: Promise.resolve(), kill() {},
    }));
    expect(await availability.probeBackendVersion("opencode", path)).toBe("2.5.1");
    const logger: any = { child: () => logger, debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const daemon: any = new Daemon("probe", { backend: "opencode", working_directory: dir } as any, dir, false, backend, undefined, logger);
    daemon.buildBackendConfig = () => ({ instanceDir: dir, workingDirectory: dir, instructions: "test", mcpServers: {} });
    daemon.prepareWhatsNew = vi.fn(() => { throw Error("too late"); });
    const prepare = vi.spyOn(backend, "prepareLaunch").mockResolvedValue();
    const write = vi.spyOn(backend, "writeConfig").mockImplementation(() => {});
    await expect(daemon.trySpawn()).rejects.toThrow(t("opencode.installed2"));
    expect(prepare).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(existsSync(join(dir, "opencode.json"))).toBe(false);
    expect(spawn.mock.calls.filter(([, args]) => args.includes("--version"))).toHaveLength(1);

    // A real v1 replacement at the same path must not inherit the refusal.
    renameSync(path, path + ".old");
    writeFileSync(path, "synthetic", { mode: 0o755 });
    banner = "1.19.6";
    await backend.assertLaunchSupported();
    expect(await availability.probeBackendVersion("opencode", path)).toBe("1.19.6");
    await backend.assertLaunchSupported();
    expect(spawn.mock.calls.filter(([, args]) => args.includes("--version"))).toHaveLength(2);
  });

  it("retains non-npm 1.x launches without a systemd user scope", async () => {
    const { backend, path, dir } = fixture();
    const spawn = vi.spyOn(probes, "spawnProbeCommand").mockImplementation(command => ({
      answer: Promise.resolve(command === "systemd-run" ? null : "ok"), exited: Promise.resolve(), kill() {},
    }));
    await backend.assertLaunchSupported();
    expect(spawn.mock.calls.some(([, args]) => args.includes("--version"))).toBe(false);
    const config = { workingDirectory: dir, instanceDir: dir, skipResume: true } as types.CliBackendConfig;
    expect(backend.buildCommand(config)).toBe(path);
    writeFileSync(path, "replaced");
    expect(() => backend.buildCommand(config)).toThrow(types.UnsupportedCliError);
  });

  it("allows an unknown major after a probe error, but still rejects a missing executable", async () => {
    const { backend, path } = fixture();
    vi.spyOn(availability, "openCodeLaunchMajor").mockRejectedValue(Error("unavailable"));
    await backend.assertLaunchSupported();
    renameSync(path, path + ".old");
    await expect(backend.assertLaunchSupported()).rejects.toThrow(t("opencode.unverified"));
  });
});
