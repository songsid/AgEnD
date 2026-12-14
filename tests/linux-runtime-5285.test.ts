import { randomUUID } from "node:crypto";
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { validateFleetConfig } from "../src/config-validator.js";
import { loadFleetConfigSource } from "../src/config.js";
import { supportsLinuxTarget, type LinuxMachine, type LinuxRuntimeTarget } from "../src/linux-runtime.js";
import { LinuxMachineStore } from "../src/linux-runtime-store.js";
import { linuxInstallRefusal } from "../src/linux-runtime-downgrade.js";
import { RuntimeCoordinator } from "../src/runtime-coordinator.js";
import { classify } from "../src/update-snapshot-scope.js";

const roots: string[] = [];
function scratch() {
  const home = mkdtempSync(join(tmpdir(), "linux-runtime-"));
  roots.push(home);
  return home;
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const machine: LinuxMachine = {
  id: randomUUID(), platform: "linux", environment: "native", name: "Build", generation: 2, status: "approved",
};
const target: LinuxRuntimeTarget = {
  runtime: "linux", machine_id: machine.id, native_agent_id: randomUUID(), backend: "codex",
};
const runtimeInfo = { protocolVersions: [1], capabilities: ["linux", "exec"] };
const hello = { type: "hello", v: 1, bootId: "boot", platform: "linux", runtimeInfo };
const connection = { machineId: machine.id, generation: 2, hello };

describe("runtime validation before local workspace selection", () => {
  it.each([{}, { a: { runtime: "wsl" } }])("rejects invalid defaults even without inheriting agents (%j)", instances => {
    const config = { defaults: { runtime: "linux" }, instances };
    expect.soft(validateFleetConfig(config).errors).toContainEqual(expect.objectContaining({ path: "defaults.runtime" }));
    expect(() => loadFleetConfigSource(JSON.stringify(config))).toThrow("defaults.runtime");
  });

  it.each(["Linux", "other", null])("rejects unknown instance runtime %j", runtime => {
    const config = { instances: { a: { runtime } } };
    expect(validateFleetConfig(config).errors).toContainEqual(expect.objectContaining({ path: "instances.a.runtime" }));
    expect(() => loadFleetConfigSource(JSON.stringify(config))).toThrow("instances.a.runtime");
  });
});

describe("paired Linux protocol compatibility", () => {
  it("requires matching approved identity and a current generation, even on the same PC", () => {
    expect(supportsLinuxTarget(machine, connection, target)).toBe(true);
    expect(supportsLinuxTarget({ ...machine, environment: "wsl2" }, connection, { ...target, backend: "claude-code" })).toBe(true);
    expect(supportsLinuxTarget(machine, connection, { ...target, backend: "kiro-cli" } as unknown as LinuxRuntimeTarget)).toBe(false);
    for (const status of ["pending", "revoked"] as const)
      expect(supportsLinuxTarget({ ...machine, status }, connection, target)).toBe(false);
    expect(supportsLinuxTarget(machine, { ...connection, machineId: randomUUID() }, target)).toBe(false);
    expect(supportsLinuxTarget(machine, connection, { ...target, machine_id: randomUUID() })).toBe(false);
    expect(supportsLinuxTarget(machine, { ...connection, generation: 1 }, target)).toBe(false);
    expect(supportsLinuxTarget(machine, connection, { ...target, native_agent_id: "" })).toBe(false);
  });

  it("rejects missing, malformed, legacy and wrong-platform hellos", () => {
    for (const patch of [
      { type: "welcome" }, { platform: "win32" }, { platform: undefined }, { v: 2 }, { bootId: "" },
      { runtimeInfo: undefined }, { runtimeInfo: { ...runtimeInfo, protocolVersions: [2] } },
      ...[["exec"], ["linux"], ["linux", "exec", "exec"]].map(capabilities => ({ runtimeInfo: { ...runtimeInfo, capabilities } })),
    ]) expect(supportsLinuxTarget(machine, { ...connection, hello: { ...hello, ...patch } }, target)).toBe(false);
  });

  it("negotiates pane separately without falling back to exec", () => {
    const pane = { ...target, native_adapter: "pane" as const };
    const info = { ...runtimeInfo, capabilities: [...runtimeInfo.capabilities, "panes"] };
    for (const frame of [hello, { ...hello, paneProtocol: 1 }, { ...hello, runtimeInfo: info }])
      expect(supportsLinuxTarget(machine, { ...connection, hello: frame }, pane)).toBe(false);
    expect(supportsLinuxTarget(machine, { ...connection, hello: { ...hello, paneProtocol: 1, runtimeInfo: info } }, pane)).toBe(true);
  });
});

describe("Linux identity metadata", () => {
  it("round trips same-name targets separately and leaves the Windows coordinator's file readable and untouched", () => {
    const home = scratch();
    const windows = join(home, "runtime-machines.json");
    const linux = join(home, "runtime-linux-machines.json");
    const first = new RuntimeCoordinator(home);
    let id: string;
    try {
      const { code } = first.createPairing();
      expect(() => first.pair({ code, name: machine.name, platform: "linux" })).toThrow();
      id = first.pair({ code, name: machine.name, platform: "win32" }).machineId;
    } finally { first.close(); }
    const before = readFileSync(windows);
    const store = new LinuxMachineStore(home);
    expect(store.read()).toEqual([]);
    expect(existsSync(linux)).toBe(false);
    const distro = { ...machine, id: randomUUID(), environment: "wsl2" as const };
    store.write([machine, distro]);
    expect(new LinuxMachineStore(home).read()).toEqual([machine, distro]);
    if (process.platform !== "win32") expect(statSync(linux).mode & 0o777).toBe(0o600);
    expect(classify("runtime-linux-machines.json")).toMatchObject({ included: false, kind: "user-state" });
    expect(readFileSync(windows)).toEqual(before);
    const restarted = new RuntimeCoordinator(home);
    try {
      expect(restarted.listMachines().map(m => m.id)).toEqual([id]);
      expect(restarted.machine(id)?.platform).toBe("win32");
    } finally { restarted.close(); }
    expect(linuxInstallRefusal(home, "2.5.0", "2.4.4")).toBeNull();
  });

  it("rejects duplicate IDs, foreign fields and malformed state without replacing good records", () => {
    const home = scratch(), store = new LinuxMachineStore(home);
    store.write([machine]);
    expect(() => store.write([machine, machine])).toThrow();
    for (const patch of [{ platform: "win32" }, { status: "online" }, { generation: -1 }, { environment: "wsl1" },
      { id: "bad" }, { name: "bad\nname" }, { credential: "private" }])
      expect(() => store.write([{ ...machine, ...patch } as LinuxMachine])).toThrow();
    expect(store.read()).toEqual([machine]);
    const file = join(home, "runtime-linux-machines.json");
    writeFileSync(file, '{"version":2,"machines":[]}');
    expect(() => store.read()).toThrow();
    linkSync(file, join(home, "alias"));
    expect(() => store.read()).toThrow();
    expect(() => store.write([])).toThrow();
  });
});

describe("Linux install preflight", () => {
  it("checks older and unresolved targets, including stopped agents and YAML merges", () => {
    const home = scratch(), file = join(home, "fleet.yaml");
    for (const yaml of [
      "instances: {a: {runtime: linux, paused: true}}",
      "defaults: {runtime: linux}\ninstances: {a: {}}",
      "a: &a {runtime: linux}\ninstances: {b: {<<: *a}}",
    ]) {
      expect(() => loadFleetConfigSource(yaml)).toThrow("must be wsl or windows");
      writeFileSync(file, yaml);
      for (const version of ["2.4.4", "2.5.0-alpha.1", null])
        expect(linuxInstallRefusal(home, "2.5.0", version)).toContain("paired Linux");
      for (const version of ["2.5.0", "2.5.1"])
        expect(linuxInstallRefusal(home, "2.5.0", version)).toBeNull();
    }
    writeFileSync(file, "instances: {a: {}, b: {runtime: wsl}, c: {runtime: windows, machine_id: x}}");
    expect(linuxInstallRefusal(home, "2.5.0", "2.4.4")).toBeNull();
    writeFileSync(file, "instances: [");
    expect(linuxInstallRefusal(home, "2.5.0", "2.4.4")).toContain("fleet.yaml");
  });
});
