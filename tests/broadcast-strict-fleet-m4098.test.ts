/**
 * M-4098, Prism R1 on #4749, through the FleetManager entry points (no fleet is started):
 * - the tool-call activity line is written before validateArgs: malformed tags/targets must reach the validation
 *   answer, not throw in the summary;
 * - schedules from an agent never ran the tool schema: a misspelt `silent` was dropped and the schedule posted to the
 *   channel. Unknown keys are refused there, and nothing is created or changed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function manager() {
  const root = mkdtempSync(join(tmpdir(), "agend-m4098-")); roots.push(root);
  const m = new FleetManager(root) as any;
  m.fleetConfig = { defaults: {}, instances: { source: { tool_set: "worker", working_directory: root }, worker: { tool_set: "worker", working_directory: root } } };
  m.adapter = {};
  m.worlds.set("default-world", { id: "default-world", adapter: {} });
  const ipc = { send: vi.fn(() => true) };
  m.instanceIpcClients.set("source", ipc);
  m.instanceIpcClients.set("worker", { send: vi.fn(() => true) });
  m.eventLog = { logActivity: vi.fn(), insert: vi.fn() };
  const admit = vi.fn(() => ({ deliveryId: "d-1", state: "queued", duplicate: false }));
  m.admitDurableDelivery = admit;
  m.scheduler = { create: vi.fn((p: any) => ({ id: "s-1", ...p })), update: vi.fn((id: string, p: any) => ({ id, ...p })), get: vi.fn(() => ({ id: "s-1", target: "source", source: "source" })), list: vi.fn(() => []) };
  return { m, ipc, admit };
}
const answer = (ipc: { send: ReturnType<typeof vi.fn> }) => ipc.send.mock.calls.map(c => c[0] as any).find(x => x.type === "fleet_outbound_response");

describe("M-4098 R1: the tool-call summary reads only well-formed broadcast selectors", () => {
  it.each([
    ["tags as a string", { tags: "ops" }, "tags"],
    ["targets as a string", { targets: "worker" }, "targets"],
    ["targets with a number", { targets: [7] }, "targets.0"],
  ])("%s: the call gets the validation answer, the activity line is written, nothing is sent", async (_, bad, path) => {
    const { m, ipc, admit } = manager();
    await m.handleOutboundFromInstance("source", { tool: "broadcast", args: { message: "hi", ...bad }, requestId: 1, fleetRequestId: "f-1" });
    expect(answer(ipc)).toMatchObject({ error: expect.stringContaining(`Invalid args for broadcast: ${path}`) });
    expect(m.eventLog.logActivity).toHaveBeenCalledWith("tool_call", "source", "broadcast(no recipients)");
    expect(admit).not.toHaveBeenCalled();
  });

  it("a well-formed scoped broadcast is summarised by its scope", async () => {
    const { m, ipc } = manager();
    await m.handleOutboundFromInstance("source", { tool: "broadcast", args: { message: "hi", tags: ["ops", "web"] }, requestId: 1, fleetRequestId: "f-1" });
    expect(m.eventLog.logActivity).toHaveBeenCalledWith("tool_call", "source", "broadcast(tags ops, web)");
    expect(answer(ipc).error).toBeUndefined();
  });
});

describe("M-4098 R1: an agent's schedule refuses keys it does not know", () => {
  it("create with `silnet` (for silent) is refused, names the valid keys, and creates nothing", async () => {
    const { m } = manager();
    const r = await m.handleScheduleCrudHttp("source", "create", { cron: "0 7 * * *", message: "beat", silnet: true }).catch((e: Error) => ({ thrown: e.message }));
    expect(r.thrown).toBe('create_schedule: unknown key "silnet". Valid keys: cron, at, message, target, label, timezone, silent. Nothing was changed.');
    expect(m.scheduler.create).not.toHaveBeenCalled();
  });

  it("over IPC too (the MCP path): the schedule response carries the refusal", () => {
    const { m, ipc } = manager();
    m.handleScheduleCrud("source", { type: "fleet_schedule_create", fleetRequestId: "s-req", payload: { at: "2026-12-04T09:00:00+08:00", message: "x", Silent: true }, meta: {} });
    expect(ipc.send).toHaveBeenCalledWith({ type: "fleet_schedule_response", fleetRequestId: "s-req", error: expect.stringContaining('unknown key "Silent"') });
    expect(m.scheduler.create).not.toHaveBeenCalled();
  });

  it("update with an unknown key changes nothing", async () => {
    const { m } = manager();
    const r = await m.handleScheduleCrudHttp("source", "update", { id: "s-1", enabeld: false }).catch((e: Error) => ({ thrown: e.message }));
    expect(r.thrown).toContain('update_schedule: unknown key "enabeld". Valid keys: id, cron, at, message, target, label, timezone, enabled.');
    expect(m.scheduler.update).not.toHaveBeenCalled();
  });

  it("controls: silent: true and the ignored `source` still create; a known update still applies", async () => {
    const { m } = manager();
    m.handleScheduleCrud("source", { type: "fleet_schedule_create", fleetRequestId: "s-ok", payload: { cron: "0 7 * * *", message: "beat", silent: true, source: "someone-else" }, meta: {} });
    expect(m.scheduler.create).toHaveBeenCalledWith(expect.objectContaining({ silent: true, source: "source", target: "source" }));
    await m.handleScheduleCrudHttp("source", "update", { id: "s-1", enabled: false });
    expect(m.scheduler.update).toHaveBeenCalledWith("s-1", { id: "s-1", enabled: false });
  });

  // Prism R2: the agent endpoint (HTTP) never passed `silent` on, so a silent schedule was stored as posting to the chat.
  const viaHttp = async (m: any, extra: object) => m.handleScheduleCrudHttp("source", "create", { cron: "0 7 * * *", message: "beat", ...extra });
  const viaIpc = async (m: any, extra: object) => m.handleScheduleCrud("source", { type: "fleet_schedule_create", fleetRequestId: "s", payload: { cron: "0 7 * * *", message: "beat", ...extra }, meta: {} });
  it.each([
    ["HTTP", "true", true], ["HTTP", "false", false], ["HTTP", "omitted", undefined],
    ["IPC", "true", true], ["IPC", "false", false], ["IPC", "omitted", undefined],
  ] as const)("%s: create keeps silent: %s exactly as sent", async (adapter, _, silent) => {
    const via = adapter === "HTTP" ? viaHttp : viaIpc;
    const { m } = manager();
    await via(m, silent === undefined ? {} : { silent });
    const params = m.scheduler.create.mock.calls[0][0];
    if (silent === undefined) expect(params).not.toHaveProperty("silent"); else expect(params.silent).toBe(silent);
  });
  it("a non-boolean silent is refused on both adapters, not coerced", async () => {
    const { m, ipc } = manager();
    await expect(viaHttp(m, { silent: "yes" })).rejects.toThrow('create_schedule: "silent" must be true or false. Nothing was changed.');
    await viaIpc(m, { silent: 1 });
    expect(ipc.send).toHaveBeenCalledWith(expect.objectContaining({ error: 'create_schedule: "silent" must be true or false. Nothing was changed.' }));
    expect(m.scheduler.create).not.toHaveBeenCalled();
  });
});
