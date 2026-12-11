/**
 * M-4349 (#5089 review): the door_operation marker names the agent a Fleet door operation made. Only handleCreate's exact
 * path writes it: a Settings write, a fleet default and a replace never write or carry it.
 */
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeProbeWorker } from "./helpers/probe-worker.js";
import { FleetManager } from "../src/fleet-manager.js";
import { handleSettingsRequest } from "../src/settings-api.js";
import { getEffectiveInstanceDefaults } from "../src/config.js";

const dirs: string[] = [];
const managers: FleetManager[] = [];
beforeEach(() => { FakeProbeWorker.reset(); FakeProbeWorker.answer = () => null; });
afterEach(() => {
  for (const fm of managers.splice(0)) (fm as unknown as { stopCliEnvProbes(): void }).stopCliEnvProbes();
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function fixture(marker?: string) {
  const dir = mkdtempSync(join(tmpdir(), "agend-4349-marker-")); dirs.push(dir);
  const work = join(dir, "w"); mkdirSync(work);
  const path = join(dir, "fleet.yaml");
  writeFileSync(path, `instances:\n  dev:\n    working_directory: ${work}\n${marker ? `    door_operation: "${marker}"\n` : ""}  plain:\n    working_directory: ${work}\n`);
  const fm = new FleetManager(dir); managers.push(fm);
  fm.loadConfig(path);
  return { path, fm };
}
function settingsRequest(fm: FleetManager, path: string, method: string, body: Record<string, unknown>): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter() as EventEmitter & { method: string; destroy(): void };
    req.method = method; req.destroy = () => undefined;
    let status = 0;
    const res = { writeHead(code: number) { status = code; }, end(payload: string) { resolve({ status, body: JSON.parse(payload) }); } };
    try {
      expect(handleSettingsRequest(req as never, res as never, new URL(`http://localhost${path}`), fm as unknown as Parameters<typeof handleSettingsRequest>[3])).toBe(true);
      queueMicrotask(() => { req.emit("data", Buffer.from(JSON.stringify(body))); req.emit("end"); });
    } catch (err) { reject(err); }
  });
}
const saved = (path: string) => yaml.load(readFileSync(path, "utf8")) as any;

describe("door_operation is written only by a Fleet door create", () => {
  it("a Settings instance write can neither set nor change it; the rest of the write is saved", async () => {
    const { fm, path } = fixture("tok-1:op-1");
    expect((await settingsRequest(fm, "/api/settings/fleet/instances/plain", "PATCH", { description: "x", door_operation: "tok-1:op-1" })).status).toBe(200);
    expect((await settingsRequest(fm, "/api/settings/fleet/instances/dev", "PATCH", { description: "y", door_operation: "tok-9:op-9" })).status).toBe(200);
    expect(fm.fleetConfig!.instances["plain"]).toMatchObject({ description: "x" });
    expect(fm.fleetConfig!.instances["plain"]!.door_operation).toBeUndefined();
    expect(fm.fleetConfig!.instances["dev"]).toMatchObject({ description: "y", door_operation: "tok-1:op-1" });
    expect(saved(path).instances.plain.door_operation).toBeUndefined();
    expect(saved(path).instances.dev.door_operation).toBe("tok-1:op-1");
  });
  it("is never a fleet default: Settings does not save it, and one in fleet.yaml reaches no agent", async () => {
    const { fm, path } = fixture();
    expect((await settingsRequest(fm, "/api/settings/fleet/defaults", "PUT", { door_operation: "tok-1:op-1" })).status).toBe(200);
    expect(saved(path).defaults?.door_operation).toBeUndefined();
    expect((getEffectiveInstanceDefaults({ door_operation: "tok-1:op-1" } as never) as Record<string, unknown>).door_operation).toBeUndefined();
  });
  it("replace_instance does not carry it to the replacement", async () => {
    const { fm, path } = fixture("tok-1:op-1");
    (fm.lifecycle as unknown as { daemons: Map<string, unknown> }).daemons.set("dev", { collectHandoverContext: () => "" });
    vi.spyOn(fm.lifecycle, "stop").mockResolvedValue(undefined);
    vi.spyOn(fm.lifecycle, "start").mockResolvedValue(undefined);
    vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined);
    let result: unknown;
    await fm.lifecycle.handleReplace({ name: "dev", reason: "test" }, (value) => { result = value; });
    expect(result).toMatchObject({ success: true, new_name: "dev" });
    expect(fm.fleetConfig!.instances["dev"]!.door_operation).toBeUndefined();
    expect(saved(path).instances.dev.door_operation).toBeUndefined();
  });
});
