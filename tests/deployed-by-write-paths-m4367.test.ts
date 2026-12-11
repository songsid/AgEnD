/**
 * M-4367 (found in #5089's write-path audit): deployed_by records who deployed an agent, and teardown_deployment lets
 * that agent tear the deployment down (M-4283 H2). Only deploy_template writes it. A fleet default carried it into every
 * agent, so one defaults.deployed_by made any agent look like the creator of every tagged agent. A fleet default never
 * carries it, the Settings defaults PUT does not save it, and a Settings instance write keeps the stored value.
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
import { outboundHandlers } from "../src/outbound-handlers.js";
import { normalizeSettingsInstancePatch } from "../src/settings-instance-patch.js";
import { prepareSettingsEffect } from "../src/settings-effect.js";

const dirs: string[] = [];
const managers: FleetManager[] = [];
beforeEach(() => { FakeProbeWorker.reset(); FakeProbeWorker.answer = () => null; });
afterEach(() => {
  for (const fm of managers.splice(0)) (fm as unknown as { stopCliEnvProbes(): void }).stopCliEnvProbes();
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function fixture(yamlFor: (work: string) => string) {
  const dir = mkdtempSync(join(tmpdir(), "agend-4367-")); dirs.push(dir);
  const work = join(dir, "w"); mkdirSync(work);
  const path = join(dir, "fleet.yaml");
  writeFileSync(path, yamlFor(work));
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

describe("deployed_by is written only by deploy_template (M-4367)", () => {
  it("is never a fleet default: getEffectiveInstanceDefaults drops it, the rest of the defaults stay", () => {
    const eff = getEffectiveInstanceDefaults({ deployed_by: "lead", description: "d" } as never) as Record<string, unknown>;
    expect(eff.deployed_by).toBeUndefined();
    expect(eff.description).toBe("d");
  });

  it("the Settings defaults PUT does not save it; the rest of the write is saved", async () => {
    const { fm, path } = fixture(work => `instances:\n  dev:\n    working_directory: ${work}\n`);
    expect((await settingsRequest(fm, "/api/settings/fleet/defaults", "PUT", { deployed_by: "lead", description: "d" })).status).toBe(200);
    expect(saved(path).defaults?.deployed_by).toBeUndefined();
    expect(saved(path).defaults?.description).toBe("d");
  });

  it("a Settings instance write can neither set nor change it; the rest of the write is saved", async () => {
    const { fm, path } = fixture(work => `instances:\n  dev:\n    working_directory: ${work}\n    deployed_by: lead\n  plain:\n    working_directory: ${work}\n`);
    expect((await settingsRequest(fm, "/api/settings/fleet/instances/plain", "PATCH", { description: "x", deployed_by: "lead" })).status).toBe(200);
    expect((await settingsRequest(fm, "/api/settings/fleet/instances/dev", "PATCH", { description: "y", deployed_by: "other" })).status).toBe(200);
    expect(fm.fleetConfig!.instances["plain"]).toMatchObject({ description: "x" });
    expect(fm.fleetConfig!.instances["plain"]!.deployed_by).toBeUndefined();
    expect(fm.fleetConfig!.instances["dev"]).toMatchObject({ description: "y", deployed_by: "lead" });
    expect(saved(path).instances.plain.deployed_by).toBeUndefined();
    expect(saved(path).instances.dev.deployed_by).toBe("lead");
  });

  it("the shared instance patch (persistence and a held change's summary) keeps the stored values and gives a new agent none", () => {
    const base = { working_directory: "/w", deployed_by: "lead", door_operation: "tok-1:op-1" };
    expect(normalizeSettingsInstancePatch(base, { description: "y", deployed_by: "other", door_operation: "tok-9:op-9" }))
      .toMatchObject({ description: "y", deployed_by: "lead", door_operation: "tok-1:op-1" });
    const fresh = normalizeSettingsInstancePatch({}, { working_directory: "/w", deployed_by: "other", door_operation: "tok-9:op-9" });
    expect([fresh.deployed_by, fresh.door_operation]).toEqual([undefined, undefined]);
  });

  it("a change held for confirmation shows neither key: its summary matches what the apply saves (Fable, #5108)", () => {
    const { fm } = fixture(work => `instances:\n  dev:\n    working_directory: ${work}\n    deployed_by: lead\n`);
    const { diff } = prepareSettingsEffect("PATCH", "/api/settings/fleet/instances/dev",
      { office_access: true, deployed_by: "other", door_operation: "tok-9:op-9" }, { config: fm.fleetConfig!, classic: {} } as never);
    expect(diff).not.toBeNull();                                            // office_access is held for confirmation
    const shown = JSON.stringify(diff);
    expect(shown).toMatch(/office\\*_access/);                                // the summary escapes "_" for Markdown
    expect(shown).not.toMatch(/deployed\\*_by|door\\*_operation|tok-9/);
  });

  it("a defaults.deployed_by in fleet.yaml reaches no agent, so it lets no one tear down a deployment", async () => {
    const { fm } = fixture(work => `defaults:\n  deployed_by: lead\ninstances:\n  lead:\n    working_directory: ${work}\n  a:\n    working_directory: ${work}\n    tags: ["deployment:pack"]\n`);
    expect(fm.fleetConfig!.instances["a"]!.deployed_by).toBeUndefined();
    const handleDelete = vi.fn(async (_a: unknown, respond: (r: unknown) => void) => { respond({}); });
    const ctx = { fleetConfig: fm.fleetConfig, saveFleetConfig: vi.fn(), lifecycle: { handleDelete },
      logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() } } as any;
    let error: string | undefined;
    await outboundHandlers.get("teardown_deployment")!(ctx, { name: "pack" }, (_r, e) => { error = e; }, { instanceName: "lead" } as any);
    expect(error).toBe('teardown_deployment denied: AgEnD has no record of who deployed "pack", so only General can tear it down. Nothing was deleted.');
    expect(handleDelete).not.toHaveBeenCalled();
  });
});
