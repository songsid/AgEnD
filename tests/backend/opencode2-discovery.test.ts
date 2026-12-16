import { afterEach, expect, it, vi } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BackendAvailabilityStore, hostAvailabilityProbes, resolveBackendBinary } from "../../src/backend-availability.js";
import { discoverOpenCode2, managedOpenCode2Path, diagnoseOpenCode2 } from "../../src/backend/opencode2-probe.js";
import { binaryProbe } from "../../src/binary-probe.js";
import { setLocale } from "../../src/locale.js";
import { collectDoctorReport } from "../../src/doctor.js";
import { FleetManager } from "../../src/fleet-manager.js";
import { OpenCode2Backend } from "../../src/backend/opencode2.js";

const roots: string[] = [];
function scratch() {
  const home = mkdtempSync(join(tmpdir(), "oc2-discovery-"));
  roots.push(home);
  vi.stubEnv("HOME", home);
  return home;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const home of roots.splice(0)) rmSync(home, { recursive: true, force: true });
});

it("finds the private copy in /login and diagnostics without a PATH alias", async () => {
  const home = scratch();
  vi.spyOn(binaryProbe, "probe").mockResolvedValue({ known: true, path: null });
  const path = managedOpenCode2Path(home);
  const modules = join(home, ".opencode/agend-v2/node_modules");
  const pkg = join(modules, "@opencode/cli");
  mkdirSync(pkg, { recursive: true });
  mkdirSync(join(modules, ".bin"));
  const bin = join(pkg, "opencode.exe");
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@opencode/cli", version: "2.5.1" }));
  writeFileSync(bin, "stub", { mode: 0o755 });
  symlinkSync(bin, path);
  const fm = new FleetManager(home);
  expect(fm.isCliInstalled("opencode2")).toBe(false);
  writeFileSync(bin, "x".repeat(5000));
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "other-cli", version: "2.5.1" }));
  expect(fm.isCliInstalled("opencode2")).toBe(false);
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@opencode/cli", version: "2.5.1" }));
  expect(fm.isCliInstalled("opencode2")).toBe(true);
  expect(await fm.isCliInstalledOffLoop("opencode2")).toBe(true);
  expect(await (fm as any).probeInstalledBackends()).toContain("opencode2");
  expect(await diagnoseOpenCode2()).toEqual({ status: "ok", detail: path + " (2.5.1)" });
  writeFileSync(join(home, "fleet.yaml"), "defaults:\n  backend: opencode2\ninstances: {}\n");
  const report = await collectDoctorReport(home, {
    installed: false, path: "", manager: "systemd --user", enabled: false, active: false,
  }, { run: () => ({ status: 1, stdout: "", stderr: "", output: [], pid: 1, signal: null }), fetchFleetHealth: async () => ({}) });
  expect(report.checks).toContainEqual(expect.objectContaining({ label: "OpenCode 2", status: "ok", detail: path + " (2.5.1)" }));
});

it("rechecks executable access and file type for a cached external installation", () => {
  const home = scratch();
  const path = join(home, "opencode2");
  const fm = new FleetManager(home);
  vi.spyOn((fm as any).backendAvailability, "get").mockReturnValue({ path });
  writeFileSync(path, "fixture", { mode: 0o755 });
  expect(fm.isCliInstalled("opencode2")).toBe(true);
  chmodSync(path, 0o644);
  expect(fm.isCliInstalled("opencode2")).toBe(false);
  rmSync(path);
  mkdirSync(path);
  expect(fm.isCliInstalled("opencode2")).toBe(false);
});

it("localizes both inconclusive and missing doctor results", async () => {
  scratch();
  const probe = vi.spyOn(binaryProbe, "probe").mockResolvedValue({ known: false });
  try {
    setLocale("zh-TW");
    expect((await diagnoseOpenCode2()).detail).toContain("無法確認");
    probe.mockResolvedValue({ known: true, path: null });
    expect((await diagnoseOpenCode2()).detail).toContain("AI 帳號與金鑰");
  } finally { setLocale("en"); }
});

it("preserves an inconclusive PATH lookup instead of reporting absence", async () => {
  scratch();
  vi.spyOn(binaryProbe, "probe").mockResolvedValue({ known: false });
  expect(await resolveBackendBinary("opencode2")).toBeUndefined();
  expect((await diagnoseOpenCode2()).status).toBe("warn");
});

it("reuses only unchanged candidates, rechecks on force and keeps the last answer on timeout", async () => {
  const home = scratch();
  const bin = join(home, "opencode2");
  writeFileSync(bin, "v2");
  const probe = vi.fn(async (name: string, _opts?: { fresh?: boolean }) =>
    ({ known: true as const, path: name === "opencode2" ? bin : null }));
  const version = vi.fn(async (path: string): Promise<string | null | undefined> => path === bin ? "2.5.1" : null);
  const duplicate = vi.fn(async () => null);
  const store = new BackendAvailabilityStore(["opencode2"], {
    ...hostAvailabilityProbes, version: duplicate,
    openCode2: opts => discoverOpenCode2({ ...opts, home, paths: { probe }, version }),
  });
  const refresh = (force = false) => store.refresh(["opencode2"], { force });
  await refresh();
  await refresh();
  expect(version).toHaveBeenCalledTimes(1);
  expect(duplicate).not.toHaveBeenCalled();
  expect(store.get("opencode2")).toMatchObject({ state: "usable", version: "2.5.1" });
  writeFileSync(bin, "v2 updated");
  version.mockResolvedValueOnce("2.5.2");
  await refresh();
  expect(store.get("opencode2")?.version).toBe("2.5.2");
  version.mockResolvedValueOnce(undefined);
  await refresh(true);
  expect(probe).toHaveBeenCalledWith("opencode2", { fresh: true });
  expect(probe).toHaveBeenCalledWith("opencode", { fresh: true });
  expect(store.get("opencode2")).toMatchObject({ state: "usable", version: "2.5.2" });
  version.mockResolvedValueOnce(undefined);
  expect(await store.freshVersion("opencode2")).toBeNull();
  expect(version).toHaveBeenCalledTimes(4);
});

it("freshVersion sees a new PATH selection without publishing it over the cached snapshot", async () => {
  const home = scratch();
  const old = join(home, "old");
  const next = join(home, "next");
  writeFileSync(old, "old");
  writeFileSync(next, "new");
  let selected = old;
  const paths = {
    probe: async (name: string, opts?: { fresh?: boolean }) => ({
      known: true as const, path: name === "opencode2" ? (opts?.fresh ? selected : old) : null,
    }),
  };
  const version = async (path: string) => path === next ? "2.5.2" : "2.5.1";
  const store = new BackendAvailabilityStore(["opencode2"], {
    ...hostAvailabilityProbes,
    openCode2: opts => discoverOpenCode2({ ...opts, home, paths, version }),
  });
  await store.refresh();
  expect(store.get("opencode2")).toMatchObject({ path: old, version: "2.5.1" });
  selected = next;
  expect(await store.freshVersion("opencode2")).toEqual({ path: next, version: "2.5.2" });
  expect(store.get("opencode2")).toMatchObject({ path: old, version: "2.5.1" });
});

it("keeps model tags and rejects whitespace in model IDs", async () => {
  const home = scratch();
  const bin = join(home, "models");
  writeFileSync(bin, "#!/bin/sh\nprintf '%s\\n' ollama/llama3.2:8b openrouter/example/model:free 'bad/id with spaces'\n", { mode: 0o755 });
  const backend = new OpenCode2Backend(home);
  expect(await (backend as any).readModels(bin)).toEqual(["ollama/llama3.2:8b", "openrouter/example/model:free"].map(id => ({ id, label: id })));
});
