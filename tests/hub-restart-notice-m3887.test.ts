/**
 * M-3887 S3: before a Hub restarts for an update, it tells its members (hub.restarting { version, expectedBy }); members
 * that understand it say "restarting for an update" instead of "can't reach" while the link is down, until expectedBy.
 * Real local TLS/WSS for the wire; older members (no hub-restart-notice-v1) never get the frame and keep working.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { hubRig } from "./helpers/hub-rig.js";
import { HubSocket } from "../src/hub/socket.js";
import { hubWelcomeCapabilities } from "../src/hub/server.js";
import { HUB_OPTIONAL_CAPABILITIES, HUB_RESTART_NOTICE_CAPABILITY, parseServerFrame } from "../src/hub/protocol.js";
import { createMemberReceive, memberLinkCapabilities } from "../src/hub/compose/member.js";
import { HubMount } from "../src/hub/mount.js";
import { HubRestartNotice } from "../src/hub-restart-notice.js";
import type { HubMemberLink } from "../src/hub/client.js";
import { createHubMemberPairingApi } from "../src/hub/member/pairing-api.js";
import { HubMemberProfileStore } from "../src/hub/profile.js";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";

const rigs: Awaited<ReturnType<typeof hubRig>>[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const r of rigs.splice(0)) await r.close(); });
const NOTICE = { version: "2.4.1-beta.3", expectedBy: Date.now() + 300_000 };

describe("hub-restart-notice-v1 on the wire", () => {
  it("is bilateral: the Hub's welcome lists it only to a member that offered it", () => {
    const configured = ["welcome-caps-v1", HUB_RESTART_NOTICE_CAPABILITY];
    expect(hubWelcomeCapabilities(configured, ["welcome-caps-v1"])).toEqual(["welcome-caps-v1"]);
    expect(hubWelcomeCapabilities(configured, ["welcome-caps-v1", HUB_RESTART_NOTICE_CAPABILITY])).toEqual(configured);
    expect(memberLinkCapabilities({ updates: true, askerIdentity: true, roomAsk: true, roomPost: true })).toContain(HUB_RESTART_NOTICE_CAPABILITY);
  });
  it("the schema is strict and bounded", () => {
    const frame = (payload: unknown) => JSON.stringify({ v: 1, type: "hub.restarting", requestId: randomUUID(), linkEpoch: 1, payload });
    expect(parseServerFrame(frame(NOTICE)).type).toBe("hub.restarting");
    for (const bad of [{ ...NOTICE, extra: 1 }, { ...NOTICE, version: "1.0 && rm" }, { ...NOTICE, version: "" }, { version: "1.0.0" }, { ...NOTICE, expectedBy: -1 }, { ...NOTICE, expectedBy: 1.5 }]) {
      expect(() => parseServerFrame(frame(bad))).toThrow();
    }
  });
  it("an older member is never sent it (announce counts 0, a direct send is refused) and keeps working", async () => {
    const sent: unknown[] = [], original = HubSocket.prototype.send;
    vi.spyOn(HubSocket.prototype, "send").mockImplementation(function(this: HubSocket<any, any>, frame: unknown) { sent.push(frame); return original.call(this, frame); });
    const r = await hubRig({ serverCapabilities: [...HUB_OPTIONAL_CAPABILITIES, HUB_RESTART_NOTICE_CAPABILITY] }); rigs.push(r);
    const profile = await r.pair(), old = r.client(undefined, undefined, HUB_OPTIONAL_CAPABILITIES); await old.value.start();
    expect(old.state.link!.features.has(HUB_RESTART_NOTICE_CAPABILITY)).toBe(false);
    expect(await r.server.announceRestart(NOTICE)).toBe(0);
    await expect(r.server.send(profile.fleetId, { v: 1, type: "hub.restarting", requestId: randomUUID(), linkEpoch: old.state.link!.linkEpoch, payload: NOTICE })).rejects.toThrow("incompatible");
    expect(sent.filter((f: any) => f.type === "hub.restarting")).toEqual([]);
    const operationId = randomUUID();
    await expect(old.value.authorize({ messageId: randomUUID(), operationId, exposureRevision: 1, phase: "begin" })).resolves.toMatchObject({ operationId });
  });
  it("a member that offered it receives the notice once per announce; the link stays up", async () => {
    const caps = [...HUB_OPTIONAL_CAPABILITIES, HUB_RESTART_NOTICE_CAPABILITY];
    const r = await hubRig({ serverCapabilities: caps }); rigs.push(r);
    await r.pair();
    const got: unknown[] = [];
    const c = r.client(async frame => { if (frame.type === "hub.restarting") got.push(frame.payload); }, undefined, caps); await c.value.start();
    const link = c.state.link!;
    expect(link.features.has(HUB_RESTART_NOTICE_CAPABILITY)).toBe(true);
    expect(await r.server.announceRestart(NOTICE)).toBe(1);
    await vi.waitFor(() => expect(got).toEqual([NOTICE]));
    expect(c.state.link).toBe(link);
    expect(link.current()).toBe(true);
  });
  it("Fable #4865 note: a member whose send never settles does not hold the announce past its bound (default 1 s)", async () => {
    const caps = [...HUB_OPTIONAL_CAPABILITIES, HUB_RESTART_NOTICE_CAPABILITY];
    const r = await hubRig({ serverCapabilities: caps }); rigs.push(r);
    await r.pair();
    const c = r.client(async () => {}, undefined, caps); await c.value.start();
    expect(c.state.link!.features.has(HUB_RESTART_NOTICE_CAPABILITY)).toBe(true);
    vi.spyOn(HubSocket.prototype, "send").mockImplementation(() => new Promise<never>(() => {}));   // the link's send never answers
    // Fake timers after the real handshake: the bound is measured on the announce's own clock, not the CI worker's event
    // loop (Prism #4880: a busy loop pushed a wall-clock reading past 2 s on correct code).
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let settled = false, result: number | undefined;
      void r.server.announceRestart(NOTICE).then(n => { settled = true; result = n; });
      await vi.advanceTimersByTimeAsync(999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      expect(result).toBe(0);
    } finally { vi.useRealTimers(); }
  });
  it("a Hub that doesn't offer it sends nothing even to a member that does", async () => {
    const r = await hubRig({ serverCapabilities: HUB_OPTIONAL_CAPABILITIES }); rigs.push(r);
    await r.pair();
    const c = r.client(undefined, undefined, [...HUB_OPTIONAL_CAPABILITIES, HUB_RESTART_NOTICE_CAPABILITY]); await c.value.start();
    expect(c.state.link!.features.has(HUB_RESTART_NOTICE_CAPABILITY)).toBe(false);
    expect(await r.server.announceRestart(NOTICE)).toBe(0);
  });
});

describe("the member's receive", () => {
  const frame = { v: 1 as const, type: "hub.restarting" as const, requestId: randomUUID(), linkEpoch: 1, payload: NOTICE };
  const base = { admission: { admit: vi.fn(), fence: vi.fn(), rejectAdmission: vi.fn() }, journal: { acknowledge: vi.fn() }, live: () => true, log: vi.fn() } as never;
  const link = { current: () => true } as HubMemberLink;
  it("hands the notice to the host, and never fails the link without one", async () => {
    const hubRestarting = vi.fn();
    await createMemberReceive({ ...(base as object), hubRestarting } as never)(frame, link);
    expect(hubRestarting).toHaveBeenCalledWith(NOTICE);
    await expect(createMemberReceive(base)(frame, link)).resolves.toBeUndefined();
    await expect(createMemberReceive({ ...(base as object), hubRestarting: () => { throw new Error("display"); } } as never)(frame, link)).resolves.toBeUndefined();
  });
});

describe("HubRestartNotice (the member Fleet's record)", () => {
  const clock = () => { let now = 1_000_000, mono = 50; return { now: () => now, mono: () => mono, step(ms: number) { now += ms; mono += ms; }, skewWall(ms: number) { now += ms; } }; };
  it("shows while the link is down, until the notice's time, for its own binding only", () => {
    const c = clock(), n = new HubRestartNotice(15 * 60_000, c);
    n.received({ version: "2.4.1", expectedBy: c.now() + 300_000 }, "b1");
    expect(n.view("b1", true)).toBeNull();                       // still online: nothing to say
    expect(n.view("b1", false)).toEqual({ version: "2.4.1", expectedBy: c.now() + 300_000 });
    expect(n.view("b2", false)).toBeNull();
    c.step(299_999); expect(n.view("b1", false)).not.toBeNull();
    c.step(1); expect(n.view("b1", false)).toBeNull();
  });
  it("is kept on the monotonic clock: a wall-clock jump neither extends nor ends it", () => {
    const c = clock(), n = new HubRestartNotice(15 * 60_000, c);
    n.received({ version: "2.4.1", expectedBy: c.now() + 60_000 }, "b1");
    c.skewWall(3_600_000);
    expect(n.view("b1", false)).toMatchObject({ version: "2.4.1" });
  });
  it("is capped (a Hub claiming hours gets the maximum); a past expectedBy is nothing", () => {
    const c = clock(), n = new HubRestartNotice(15 * 60_000, c);
    n.received({ version: "2.4.1", expectedBy: c.now() + 10 * 3_600_000 }, "b1");
    expect(n.view("b1", false)!.expectedBy).toBe(c.now() + 15 * 60_000);
    n.received({ version: "2.4.1", expectedBy: c.now() - 1 }, "b1");
    expect(n.view("b1", false)).toBeNull();
  });
  it("a link that comes up again, or a different binding, ends it", () => {
    const c = clock(), n = new HubRestartNotice(15 * 60_000, c);
    n.received({ version: "2.4.1", expectedBy: c.now() + 60_000 }, "b1");
    n.linkChanged("offline", "b1", "b1"); expect(n.view("b1", false)).not.toBeNull();
    n.linkChanged("online", "b1", "b1"); expect(n.view("b1", false)).toBeNull();
    n.received({ version: "2.4.1", expectedBy: c.now() + 60_000 }, "b1");
    n.linkChanged("offline", "b2", "b1"); expect(n.view("b1", false)).toBeNull();
  });
});

describe("HubMount.announceRestart", () => {
  const mount = (server: any, on: boolean) => {
    const m = new HubMount({ home: "/nonexistent", planDigest: () => "d", createServer: async () => server, createMember: async () => server, hold: () => {} });
    Object.assign(m as any, { server, serverOn: on });
    return m;
  };
  it("only the enabled server announces; a failure or a missing method is 0, never a throw", async () => {
    const announceRestart = vi.fn(async () => 3);
    expect(await mount({ announceRestart }, true).announceRestart(NOTICE)).toBe(3);
    expect(await mount({ announceRestart }, false).announceRestart(NOTICE)).toBe(0);
    expect(await mount({}, true).announceRestart(NOTICE)).toBe(0);
    expect(await mount({ announceRestart: async () => { throw new Error("down"); } }, true).announceRestart(NOTICE)).toBe(0);
    expect(announceRestart).toHaveBeenCalledTimes(1);
  });
});

describe("the paired view carries the notice only while offline", () => {
  it("offline + a due notice for this binding → hubRestart; online → none; the binding asked is the profile's own", async () => {
    const r = await hubRig(); rigs.push(r);
    const profile = await r.pair();
    writeFileSync(join(r.memberHome, "hub-member/state.json"), JSON.stringify({ hubId: profile.hub.hubId }), { mode: 0o600 });
    const digest = new HubMemberProfileStore(r.memberHome, r.identity.hubId).profileDigest();
    const asked: unknown[] = [];
    const hubRestart = (d?: string | null) => { asked.push(d); return { version: "2.4.1", expectedBy: 123 }; };
    expect(createHubMemberPairingApi({ home: r.memberHome, link: () => "offline", hubRestart }).view()).toMatchObject({ state: "paired", link: "offline", hubRestart: { version: "2.4.1", expectedBy: 123 } });
    expect(asked).toEqual([digest]);
    const online = createHubMemberPairingApi({ home: r.memberHome, link: () => "online", hubRestart }).view();
    expect(online).toMatchObject({ state: "paired", link: "online" });
    expect("hubRestart" in online).toBe(false);
    expect("hubRestart" in createHubMemberPairingApi({ home: r.memberHome, link: () => "offline", hubRestart: () => null }).view()).toBe(false);
  });
});

describe("the fleet announces from its own update launch", () => {
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  it("announceHubRestart: the target version (no v), expectedBy +5 min; nothing without a runtime or a version; a failure is 0", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m3887b-")); dirs.push(dir);
    const fm = new FleetManager(dir) as any;
    const announceRestart = vi.fn(async () => 2);
    expect(await fm.announceHubRestart("2.4.1")).toBe(0);                 // no Hub runtime
    fm.hubRuntime = { announceRestart };
    const before = Date.now();
    expect(await fm.announceHubRestart("v2.4.1")).toBe(2);
    const [payload] = announceRestart.mock.calls[0] as unknown as [{ version: string; expectedBy: number }];
    expect(payload.version).toBe("2.4.1");
    expect(payload.expectedBy).toBeGreaterThanOrEqual(before + 300_000);
    expect(payload.expectedBy).toBeLessThanOrEqual(Date.now() + 300_000);
    expect(await fm.announceHubRestart(undefined)).toBe(0);                // no pin, no marker, no offer
    fm.hubRuntime = { announceRestart: async () => { throw new Error("down"); } };
    expect(await fm.announceHubRestart("2.4.1")).toBe(0);
  });
  it("launchInstalledUpdate announces after the pre-flight and the launch resolve, before the updater is spawned", () => {
    const src = readFileSync(new URL("../src/fleet-manager.ts", import.meta.url), "utf8");
    const body = src.slice(src.indexOf("private async launchInstalledUpdate("), src.indexOf("private async announceHubRestart("));
    const at = (needle: string) => { const i = body.indexOf(needle); expect(i, needle).toBeGreaterThan(0); return i; };
    expect(at("this.updatePreflightGate(kind ===")).toBeLessThan(at("await this.announceHubRestart(pin)"));
    expect(at("resolveUpdateLaunch(")).toBeLessThan(at("await this.announceHubRestart(pin)"));
    expect(at("await this.announceHubRestart(pin)")).toBeLessThan(at("spawn(launch.command"));
  });
});
