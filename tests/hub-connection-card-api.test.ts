/** Read-only local projection for the single connection card, including persisted bindings while paused. */
import { EventEmitter } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { handleSettingsRequest } from "../src/settings-api.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { WebSessionStore, tokenEpoch } from "../src/web-session.js";
import { FleetManager } from "../src/fleet-manager.js";
import { hubRig } from "./helpers/hub-rig.js";
const deferred = () => { let release!: (v: unknown) => void; const promise = new Promise<unknown>(r => { release = r; }); return { promise, release }; };
function request(options: { query?: string; owner?: boolean; admin?: boolean; gateway?: boolean; named?: boolean; guest?: boolean; verified?: boolean; authorized?: boolean; read?: () => Promise<unknown> } = {}) {
  let live = true, raw: unknown = { hub_member: { enabled: false } };
  const token = "fixture-token", exposureId = "fixture", host = "fixture.invalid";
  const sessions = options.named === undefined ? null : new WebSessionStore();
  const session = sessions?.create({ tier: options.guest ? "guest" : "admin", surface: "gateway", exposureId, label: "fixture",
    tokenEpoch: tokenEpoch(token), ...(options.guest ? { owner: { adapterId: "discord", userId: "guest" } } : {}) });
  const req = Object.assign(new EventEmitter(), { method: "GET", url: "/api/settings/hub/membership" + (options.query ?? "?v=2"),
    headers: session ? { host, cookie: `__Host-agend_session=${session.sessionId}` } : { "x-agend-token": options.admin === false ? "wrong" : token } });
  if (options.gateway || session) bindGatewayRequest(req, { surface: "gateway", named: options.named, exposureId, expectedOrigin: `https://${host}`, isCurrent: () => live });
  const read = vi.fn(options.read ?? (async () => ({ state: "unpaired" })));
  const ctx: any = { webToken: token, webSessions: sessions, configPath: "/owned/fixture/fleet.yaml", fleetConfig: { defaults: {}, instances: {} }, getRawFleetConfig: () => structuredClone(raw),
    hubCompanySession: () => options.owner === false || session ? null : { current: () => live }, hubMemberPairingView: read,
    shuttingDown: false, webAuthorityState: () => ({ epoch: 1 }), settingsRole: () => ({
      role: options.verified === false ? { ok: false, reason: "link_off" } : { ok: true, actor: { user_id: "admin", adapter_id: "discord" }, account: true },
      handle: session?.record.handle,
    }), webPerson: () => ({ name: "Admin" }), hubLinkCardSession: FleetManager.prototype.hubLinkCardSession, hubLinkSession: (FleetManager.prototype as any).hubLinkSession,
    verifiedLinkAdmin: () => options.authorized === true };
  const answer = new Promise<{ status: number; body: any }>(resolve => {
    let status = 0;
    const res: any = { writeHead(n: number) { status = n; }, setHeader() {}, end(text: string) { resolve({ status, body: JSON.parse(text) }); } };
    expect(handleSettingsRequest(req as never, res, new URL(req.url, session ? `https://${host}` : "http://127.0.0.1"), ctx)).toBe(true);
  });
  return { answer, read, expire: () => { live = false; }, replace: () => { raw = { hub_member: { enabled: false } }; ctx.fleetConfig = { defaults: {}, instances: {} }; }, move: () => { ctx.configPath += ".new"; }, enable: () => { raw = { hub_member: { enabled: true } }; } };
}
describe("connection card's passive Settings projection", () => {
  it("offers v1 only for the explicit new read; the legacy boolean read stays lazy", async () => {
    const legacy = request({ query: "" });
    expect(await legacy.answer).toEqual({ status: 200, body: { ok: true, enabled: false } }); expect(legacy.read).not.toHaveBeenCalled();
    const next = request();
    expect(await next.answer).toEqual({ status: 200, body: { ok: true, enabled: false, connectionCardV1: true, pairing: { state: "unpaired" } } }); expect(next.read).toHaveBeenCalledOnce();
  });
  it.each([{ owner: false }, { admin: false }, { gateway: true }])("refuses before private-file access %j", async options => {
    const r = request(options); expect((await r.answer).status).toBe(403); expect(r.read).not.toHaveBeenCalled();
  });
  it("a verified admin over the fixed link gets the same answer as on the AgEnD computer (#6243)", async () => {
    expect(await request({ named: true, authorized: true }).answer).toEqual({ status: 200, body: { ok: true, enabled: false, connectionCardV1: true, pairing: { state: "unpaired" } } });
  });
  it("another admin of the fixed link reads the same passive projection, told that signing in needs a verified one", async () => {
    const pairing = { state: "held", hold: "revoked", memberOrigin: "https://hub.invalid" };
    const r = request({ named: true, read: async () => pairing });
    expect(await r.answer).toEqual({ status: 200, body: { ok: true, enabled: false, connectionCardV1: true, pairing, companySignInOnHost: true } });
    expect(r.read).toHaveBeenCalledOnce();
  });
  it.each([{ named: false }, { named: true, guest: true }, { named: true, verified: false }])("refuses before reading pairing over the gateway %j", async options => {
    const r = request(options);
    expect((await r.answer).status).toBe(403);
    expect(r.read).not.toHaveBeenCalled();
  });
  it("does not publish the projection after the fixed link closes", async () => {
    const d = deferred(), r = request({ named: true, read: () => d.promise });
    expect(r.read).toHaveBeenCalledOnce();
    r.expire();
    d.release({ state: "unpaired" });
    expect(await r.answer).toEqual({ status: 409, body: { ok: false, error: "unavailable" } });
  });
  it.each(["?v=1", "?v=2&v=2", "?v=2&extra=1"])("refuses an ambiguous version %s", async query => {
    const r = request({ query }); expect((await r.answer).status).toBe(400); expect(r.read).not.toHaveBeenCalled();
  });
  it.each(["session", "config", "path", "membership"])("fences a held read after its %s changes", async fault => {
    const d = deferred(), r = request({ read: () => d.promise });
    if (fault === "session") r.expire(); else if (fault === "path") r.move(); else if (fault === "membership") r.enable(); else r.replace();
    d.release({ state: "paired", hub: { webOrigin: "https://hub.invalid" } });
    expect(await r.answer).toEqual({ status: 409, body: { ok: false, error: "unavailable" } });
  });
  it("keeps private errors bounded", async () => {
    const r = request({ read: async () => { throw Error("private-path-and-key"); } });
    expect(await r.answer).toEqual({ status: 503, body: { ok: false, error: "unavailable" } });
  });
  it("reads an actual paused profile without activating, writing or exposing credentials", async () => {
    const rig = await hubRig();
    try {
      const profile = await rig.pair(), path = join(rig.memberHome, "hub-member/state.json");
      writeFileSync(path, JSON.stringify({ hubId: profile.hub.hubId }), { mode: 0o600 });
      const saved = readFileSync(path), profilePath = join(rig.memberHome, "hub-member", profile.hub.hubId, "pairing.json"), bytes = readFileSync(profilePath);
      const host: any = { dataDir: rig.memberHome, rawFleetConfig: { hub_member: { enabled: false } }, shuttingDown: false,
        hubMemberPairingApi: null, applyHubSwitches: vi.fn(), attachHubMemberPairing: vi.fn() };
      const view = await FleetManager.prototype.hubMemberPairingView.call(host);
      expect(view).toMatchObject({ state: "paired", hub: { hubId: profile.hub.hubId, webOrigin: profile.hub.webOrigin }, link: "offline" });
      expect(JSON.stringify(view)).not.toContain(profile.credential); expect(JSON.stringify(view)).not.toContain("issuerPublicKey");
      expect(readFileSync(path)).toEqual(saved); expect(readFileSync(profilePath)).toEqual(bytes);
      expect(host.applyHubSwitches).not.toHaveBeenCalled(); expect(host.attachHubMemberPairing).not.toHaveBeenCalled(); expect(host.hubMemberPairingApi).toBeNull();
      writeFileSync(path, "{broken", { mode: 0o600 });
      expect(await FleetManager.prototype.hubMemberPairingView.call(host)).toEqual({ state: "held", hold: "unsaved" });
    } finally { await rig.close(); }
  });
  it.each(["stop", "config"])("a late %s cannot publish a passive projection", async fault => {
    const host: any = { dataDir: "/never-read", rawFleetConfig: {}, shuttingDown: false, hubMemberPairingApi: null };
    const reading = FleetManager.prototype.hubMemberPairingView.call(host);
    if (fault === "stop") host.shuttingDown = true; else host.rawFleetConfig = {};
    await expect(reading).rejects.toThrow();
  });
});

it("lets an unshared agent read only the current external links in its own conversation", async () => {
  const externalAddresses = [{ origin: "https://outside.example.org", emailVerification: true }];
  const host: any = { hubAnswerTurns: new Map(), hubNotificationTurns: new Map(), heldToOutsideRequest: () => false, hubExternalAddresses: externalAddresses,
    hubMemberPairingView: async () => ({ state: "paired", link: "online", externalAddresses, hub: { memberOrigin: "private" } }) };
  const read = () => FleetManager.prototype.hubPolicyTool.call(host, "general", "read", { external_addresses: true }, () => true);
  // Before the daemon reports its turn, an empty map does not establish an owner conversation.
  await expect(read()).rejects.toThrow("unavailable");
  host.hubAnswerTurns.set("general", null);
  // Missing notification turn state also fails closed until confirmed null.
  await expect(read()).rejects.toThrow("unavailable");
  host.hubNotificationTurns.set("general", null);
  expect(await read()).toEqual({ external_addresses: externalAddresses });
  host.hubAnswerTurns.set("general", "turn");
  await expect(read()).rejects.toThrow("unavailable");
  host.hubAnswerTurns.set("general", null);
  const pending = read();
  host.hubAnswerTurns.set("general", "new-turn");
  await expect(pending).rejects.toThrow("unavailable");
  host.hubAnswerTurns.set("general", null);
  host.hubNotificationTurns.set("general", "hub-room-post-answer-1");
  await expect(read()).rejects.toThrow("unavailable");
  host.hubNotificationTurns.set("general", null);
  const pendingNotif = read();
  host.hubNotificationTurns.set("general", "hub-room-post-answer-2");
  await expect(pendingNotif).rejects.toThrow("unavailable");
  host.hubNotificationTurns.set("general", null);
  host.heldToOutsideRequest = () => null;
  await expect(read()).rejects.toThrow("unavailable");
  host.heldToOutsideRequest = () => true;
  await expect(read()).rejects.toThrow("unavailable");
  host.heldToOutsideRequest = () => false;
  host.hubExternalAddresses = undefined;
  await expect(read()).rejects.toThrow("unavailable");
  host.hubExternalAddresses = [];
  host.hubMemberPairingView = async () => ({ state: "paired", link: "online", externalAddresses: host.hubExternalAddresses });
  expect(await read()).toEqual({ external_addresses: [] });
});
