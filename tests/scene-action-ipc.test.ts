import { describe, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";

describe("asynchronous scene action IPC replies", () => {
  it.each([false, true])("handles a disconnected transport for a rejected=%s action", async (rejected) => {
    const err = new Error("IPC disconnected");
    const send = vi.fn(() => { throw err; });
    const warn = vi.fn();
    const sceneTool = vi.fn(() => rejected ? Promise.reject(new Error("scene unavailable")) : Promise.resolve({ ok: true }));
    const manager = {
      instanceIpcClients: new Map([["atlas", { send }]]),
      sceneTool,
      requestContextCallOf: () => undefined,
      logger: { warn },
    };
    const handle = (FleetManager.prototype as unknown as {
      handleWebTheme(instanceName: string, message: Record<string, unknown>): void;
    }).handleWebTheme;
    expect(handle.call(manager, "atlas", { type: "fleet_scene_act", fleetRequestId: "request" })).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
    expect(send).toHaveBeenCalledExactlyOnceWith({
      type: "fleet_web_theme_response",
      fleetRequestId: "request",
      ...(rejected ? { error: "scene unavailable" } : { result: { ok: true } }),
    });
    expect(warn).toHaveBeenCalledWith({ err, instanceName: "atlas", tool: "scene_act" }, expect.any(String));
  });
});
