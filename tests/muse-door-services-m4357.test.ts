/**
 * M-4357: FleetManager.museDoorService keeps one owner-app service per door token (a retry with the operation_id a send
 * returned reaches that send), drops tokens that are no longer live, and starts over with a new owner-app host. The
 * local owner-app control keeps its own service.
 */
import { describe, expect, it } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { MuseDoorServices } from "../src/muse-door.js";

const via = (n: string) => ({ user: `${n} (via Muse)`, userId: `muse-door:${n}`, source: "muse-door" });
const fakeHost = (delivered: string[]) => ({
  current: () => true,
  agents: () => [{ name: "general", backend: "claude-code", status: "idle" }],
  identity: (name: string) => name,
  deliver: async (_agent: string, text: string) => { delivered.push(text); return true; },
  history: { pollCursor: () => "c0-0" } as never,
  board: () => null,
});
// A bare FleetManager with only what museDoorService reads (its private fields, set directly).
function manager(host: unknown): any {
  const fm = Object.create(FleetManager.prototype) as any;
  fm.ownerAppHost = host; fm.shuttingDown = false; fm.museDoorServices = null;
  return fm;
}

describe("FleetManager.museDoorService", () => {
  it("returns the same service for one token across calls, and its retry delivers once", async () => {
    const delivered: string[] = [];
    const fm = manager(fakeHost(delivered));
    const live = new Set(["a", "b"]);
    const s1 = await fm.museDoorService("a", live, via("a"));
    const s2 = await fm.museDoorService("a", live, via("a"));
    expect(s1).toBe(s2);
    const first: any = await s1!.send({ agent: "general", text: "hi" }, () => true);
    const again: any = await s2!.send({ agent: "general", text: "hi", operation_id: first.operation_id }, () => true);
    expect(again).toEqual(first);
    expect(delivered).toEqual(["hi"]);
    expect(await fm.museDoorService("b", live, via("b"))).not.toBe(s1);
  });
  it("drops a token that is no longer live, and starts over when the owner-app host changes", async () => {
    const fm = manager(fakeHost([])) as any;
    const s1 = await fm.museDoorService("a", new Set(["a"]), via("a"));
    expect(await fm.museDoorService("a", new Set(["a"]), via("a"))).toBe(s1);
    await fm.museDoorService("b", new Set(["b"]), via("b"));                 // a was revoked
    expect(fm.museDoorServices.has("a")).toBe(false);
    const s2 = await fm.museDoorService("b", new Set(["b"]), via("b"));
    fm.ownerAppHost = fakeHost([]);                                            // the control restarted
    expect(await fm.museDoorService("b", new Set(["b"]), via("b"))).not.toBe(s2);
  });
  it("is null before the owner control starts and while shutting down", async () => {
    expect(await manager(null).museDoorService("a", new Set(["a"]), via("a"))).toBeNull();
    const fm = manager(fakeHost([])) as any; fm.shuttingDown = true;
    expect(await fm.museDoorService("a", new Set(["a"]), via("a"))).toBeNull();
  });
  it("leaves the local owner-app control's own service alone", async () => {
    const fm = manager(fakeHost([])) as any;
    const local = { mine: true }; fm.ownerAppService = local;
    await fm.museDoorService("a", new Set(["a"]), via("a"));
    expect(fm.ownerAppService).toBe(local);
  });
});

describe("MuseDoorServices", () => {
  it("makes a service once per token", () => {
    const s = new MuseDoorServices<object>(), host = {};
    let made = 0;
    const make = () => ({ n: ++made });
    const a = s.get(host, "a", new Set(["a"]), make);
    expect(s.get(host, "a", new Set(["a"]), make)).toBe(a);
    expect(made).toBe(1);
  });
});
