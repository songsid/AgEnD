// General's propose_contact_change from a real tool call with request context off (the default): the dispatch gives
// the handler a caller-current check from the sending daemon's generation, so the proposal is not refused as
// "Only a current configured General"; a call from a replaced daemon generation is still refused.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); vi.restoreAllMocks(); });

function manager() {
  const root = mkdtempSync(join(tmpdir(), "agend-propose-default-")); roots.push(root);
  const m = new FleetManager(root) as any;
  m.fleetConfig = { defaults: {}, instances: { general: { general_topic: true, working_directory: root }, worker: { working_directory: root } } };
  m.adapter = {};
  m.worlds.set("default-world", { id: "default-world", adapter: {} });
  const ipc = { send: vi.fn(() => true) };
  m.instanceIpcClients.set("general", ipc);
  m.eventLog = { logActivity: vi.fn(), insert: vi.fn() };
  let boot = "boot-1";
  m.getDaemonBootId = (name: string) => name === "general" ? boot : undefined;
  const requested = vi.fn(async (_who: string, _change: unknown, current: () => boolean) => ({ status: current() ? "posted" : "stale" }));
  m.requestContactChange = requested;
  return { m, ipc, requested, replace: () => { boot = "boot-2"; } };
}
const answer = (ipc: { send: ReturnType<typeof vi.fn> }) => ipc.send.mock.calls.map(c => c[0] as any).find(x => x.type === "fleet_outbound_response");
const call = { tool: "propose_contact_change", args: { change: { kind: "mode", target: "worker", mode: "restricted" } }, requestId: 1, fleetRequestId: "f-1" };

it("request context off: a current General's proposal reaches requestContactChange", async () => {
  const { m, ipc, requested } = manager();
  expect(m.requestContextPolicy).toBeUndefined();
  await m.handleOutboundFromInstance("general", { ...call, sourceDaemonBootId: "boot-1" });
  expect(answer(ipc)?.error).toBeUndefined();
  expect(answer(ipc)?.result).toEqual({ status: "posted" });
  expect(requested).toHaveBeenCalledTimes(1);
});

it("request context off: a call sent by a replaced daemon generation is refused", async () => {
  const { m, ipc, requested, replace } = manager();
  replace();
  await m.handleOutboundFromInstance("general", { ...call, sourceDaemonBootId: "boot-1" });
  expect(answer(ipc)?.error).toBe("Only a current configured General may propose a contact change");
  expect(requested).not.toHaveBeenCalled();
});

it("the generation is checked again when the proposal is applied, not only on entry", async () => {
  const { m, ipc, requested, replace } = manager();
  requested.mockImplementationOnce(async (_w, _c, current) => { replace(); return { status: current() ? "posted" : "stale" }; });
  await m.handleOutboundFromInstance("general", { ...call, sourceDaemonBootId: "boot-1" });
  expect(answer(ipc)?.result).toEqual({ status: "stale" });
});

it("a worker is still refused", async () => {
  const { m, ipc, requested } = manager();
  m.instanceIpcClients.set("worker", ipc); m.getDaemonBootId = () => "boot-1";
  await m.handleOutboundFromInstance("worker", { ...call, sourceDaemonBootId: "boot-1" });
  expect(answer(ipc)?.error).toEqual(expect.any(String));
  expect(requested).not.toHaveBeenCalled();
});

it("request context on: no originating call means no fallback, the proposal is refused", async () => {
  const { outboundHandlers } = await import("../src/outbound-handlers.js");
  const requestContactChange = vi.fn(async () => ({ status: "posted" })), respond = vi.fn();
  const ctx: any = { fleetConfig: { instances: { general: { general_topic: true } } }, requestContextPolicy: { assert: () => undefined }, getDaemonBootId: () => "boot-1", requestContactChange };
  await outboundHandlers.get("propose_contact_change")!(ctx, call.args, respond, { instanceName: "general", sourceDaemonBootId: "boot-1" } as any);
  expect(respond).toHaveBeenCalledWith(null, "Only a current configured General may propose a contact change");
  expect(requestContactChange).not.toHaveBeenCalled();
});
