/**
 * M-4357: FleetManager.museDoorService keeps one owner-app service per door token (a retry with the operation_id a send
 * returned reaches that send), drops tokens that are no longer live, and starts over with a new owner-app host. The
 * local owner-app control keeps its own service.
 */
import { describe, expect, it } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { createOwnerAppService, OWNER_APP_SEND_RETAIN } from "../src/connect/service.js";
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
    const live = () => new Set(["a", "b"]);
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
    const s1 = await fm.museDoorService("a", () => new Set(["a"]), via("a"));
    expect(await fm.museDoorService("a", () => new Set(["a"]), via("a"))).toBe(s1);
    await fm.museDoorService("b", () => new Set(["b"]), via("b"));                 // a was revoked
    expect(fm.museDoorServices.has("a")).toBe(false);
    const s2 = await fm.museDoorService("b", () => new Set(["b"]), via("b"));
    fm.ownerAppHost = fakeHost([]);                                            // the control restarted
    expect(await fm.museDoorService("b", () => new Set(["b"]), via("b"))).not.toBe(s2);
  });
  it("is null before the owner control starts and while shutting down", async () => {
    expect(await manager(null).museDoorService("a", () => new Set(["a"]), via("a"))).toBeNull();
    const fm = manager(fakeHost([])) as any; fm.shuttingDown = true;
    expect(await fm.museDoorService("a", () => new Set(["a"]), via("a"))).toBeNull();
  });
  it("leaves the local owner-app control's own service alone", async () => {
    const fm = manager(fakeHost([])) as any;
    const local = { mine: true }; fm.ownerAppService = local;
    await fm.museDoorService("a", () => new Set(["a"]), via("a"));
    expect(fm.ownerAppService).toBe(local);
  });
});

describe("MuseDoorServices", () => {
  it("makes a service once per token", () => {
    const s = new MuseDoorServices<object>(), host = {};
    let made = 0;
    const make = () => ({ n: ++made });
    const a = s.get(host, "a", () => new Set(["a"]), make);
    expect(s.get(host, "a", () => new Set(["a"]), make)).toBe(a);
    expect(made).toBe(1);
  });
});

describe("MuseDoorServices: live ids are read at the change", () => {
  it("gives no service to a token that is not live, and drops it", () => {
    const s = new MuseDoorServices<object>(), host = {};
    expect(s.get(host, "a", () => new Set(["a"]), () => ({}))).not.toBeNull();
    expect(s.get(host, "a", () => new Set(["b"]), () => ({}))).toBeNull();
    expect(s.has("a")).toBe(false);
  });
});

describe("owner-app sends past the retained count (#5083 review)", () => {
  it("keeps sending past the old 512 cap: recent sends replay, forgotten ones are refused without a delivery", async () => {
    const delivered: string[] = [];
    const service = createOwnerAppService(fakeHost(delivered) as never);
    const results: any[] = [];
    for (let i = 0; i < OWNER_APP_SEND_RETAIN + 88; i++) results.push(await service.send({ agent: "general", text: `m${i}` }, () => true));
    expect(results.every(r => r.ok === true)).toBe(true);
    expect(delivered).toHaveLength(OWNER_APP_SEND_RETAIN + 88);
    const last = results.at(-1);
    expect(await service.send({ agent: "general", text: `m${OWNER_APP_SEND_RETAIN + 87}`, operation_id: last.operation_id }, () => true)).toEqual(last);
    expect(() => service.send({ agent: "general", text: "m0", operation_id: results[0].operation_id }, () => true)).toThrow(/no longer retained/);
    expect(delivered).toHaveLength(OWNER_APP_SEND_RETAIN + 88);
  });
  it("never forgets a send still in flight: a full set of them refuses the next send until one finishes", async () => {
    const waiting: Array<() => void> = [];
    const host = { ...fakeHost([]), deliver: () => new Promise<boolean>(r => { waiting.push(() => r(true)); }) };
    const service = createOwnerAppService(host as never);
    const pending = Array.from({ length: OWNER_APP_SEND_RETAIN }, (_, i) => service.send({ agent: "general", text: `p${i}` }, () => true));
    await new Promise(r => setTimeout(r, 0));
    expect(() => service.send({ agent: "general", text: "over" }, () => true)).toThrow(/still being handed off/);
    waiting[0]!();
    const first: any = await pending[0];
    await new Promise(r => setTimeout(r, 0));
    const over: any = service.send({ agent: "general", text: "over" }, () => true);
    expect(() => service.send({ agent: "general", text: "p0", operation_id: first.operation_id }, () => true)).toThrow(/no longer retained/);
    await new Promise(r => setTimeout(r, 0));
    for (const w of waiting.slice(1)) w();
    await expect(over).resolves.toMatchObject({ ok: true });
    // the sends that were still in flight when "over" came in were kept: a retry reads them back
    const second: any = await pending[1];
    expect(await service.send({ agent: "general", text: "p1", operation_id: second.operation_id }, () => true)).toEqual(second);
  });
});
