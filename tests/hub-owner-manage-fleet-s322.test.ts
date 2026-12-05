// M-4183 S-322: the Fleet side of owner-manage-v1 (docs/design/hub-owner-management-in-fleet.md §2 G1/G2/G9/G10, §5 "Fleet side").
import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hubRig } from "./helpers/hub-rig.js";
import { hubListenerPorts } from "./helpers/hub-listener-ports.js";
import { hubLinkCapabilities } from "../src/hub/compose/server.js";
import { HUB_FLEET_UPDATE_CAPABILITY, HUB_OPTIONAL_CAPABILITIES } from "../src/hub/protocol.js";
import { HUB_OWNER_MANAGE_CAPABILITY, OWNER_REQUEST_TIMEOUT_MS, type HubOwnerRequest, type HubOwnerResult } from "../src/hub/owner-manage-model.js";
import { createHubMemberOwnerApi, HubMemberOwnerManage, HubOwnerRefusal, OWNER_CHANGES_MAX, type HubMemberOwnerApi } from "../src/hub/member/owner-manage.js";
import type { HubMemberLink } from "../src/hub/client.js";
import { handleSettingsRequest } from "../src/settings-api.js";
import { cacheSettingsBody, createSettingsReplay } from "../src/settings-request-capability.js";
import { SettingsExecution } from "../src/settings-transaction.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { isSettingsMutation, prepareSettingsEffect } from "../src/settings-effect.js";
import { isPublicWebRoute } from "../src/public-web-gateway.js";

let net: Awaited<ReturnType<typeof hubRig>> | undefined, net2: Awaited<ReturnType<typeof hubRig>> | undefined, ports: ReturnType<typeof hubListenerPorts> | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await net?.close(); await net2?.close(); await ports?.close(); net = net2 = ports = undefined;
});

const E = randomUUID(), G = randomUUID(), P = { realm: "corp", objectId: randomUUID() };
const person = { kind: "person", person: P };
const grantInput = { exposureId: E, exposureRevision: 1, subject: person, login: "ada", days: 7 };
/** The offer a real Fleet makes (compose/member.ts memberLinkCapabilities): fleet-update-v1, and no owner-manage-v1 hello slot. */
const FLEET_OFFER = [...HUB_OPTIONAL_CAPABILITIES, HUB_FLEET_UPDATE_CAPABILITY];

describe("over a real link", () => {
  async function rig(o: { hubOffers: boolean; optIn?: boolean; seen?: HubOwnerRequest[]; answer?: (r: HubOwnerRequest) => HubOwnerResult }) {
    ports ??= hubListenerPorts();
    const r = await hubRig({ memberPort: await ports.next(), clientOwnerManage: o.optIn !== false,
      serverCapabilities: hubLinkCapabilities({ ...(o.hubOffers ? { ownerManageV1: true as const } : {}), features: [HUB_FLEET_UPDATE_CAPABILITY] }),
      ...(o.hubOffers ? { serverOwner: async (request: HubOwnerRequest) => { o.seen?.push(request); return { result: o.answer!(request) }; } } : {}) });
    await r.pair();
    const member = r.client(async frame => { throw new Error(`unexpected ${frame.type} frame`); }, undefined, FLEET_OFFER); await member.value.start();
    return { r, link: member.state.link! as HubMemberLink };
  }

  it("negotiates owner-manage-v1 without a hello slot and carries a write's operation id (G9, G10)", async () => {
    const seen: HubOwnerRequest[] = [];
    const answer = (q: HubOwnerRequest): HubOwnerResult => q.op === "view" ? { ok: true, op: "view", value: { exposures: [], canGrantGroups: false, ownerName: "Owner" } }
      : q.op === "revoke" ? { ok: true, op: "revoke", value: {} } : { ok: false, code: "conflict", retryable: false };
    const { r, link } = await rig({ hubOffers: true, seen, answer }); net = r;
    expect(FLEET_OFFER).not.toContain(HUB_OWNER_MANAGE_CAPABILITY);
    expect(link.features.has(HUB_OWNER_MANAGE_CAPABILITY)).toBe(true);
    const owner = new HubMemberOwnerManage({ current: () => true }); owner.connected(link);
    expect(owner.state()).toBe("ready");
    const timers = vi.spyOn(globalThis, "setTimeout");
    expect(await owner.call("view", {})).toEqual({ exposures: [], canGrantGroups: false, ownerName: "Owner" });
    // An owner call waits the owner bound (a group grant re-resolves against the directory), not the 5 s RPC bound.
    expect(timers.mock.calls.map(c => c[1])).toContain(OWNER_REQUEST_TIMEOUT_MS);
    timers.mockRestore();
    const op = randomUUID(), grantId = randomUUID();
    expect(await owner.call("revoke", { grantId, revision: 2 }, op)).toEqual({});
    await expect(owner.call("extend", { grantId, revision: 2, days: 7 }, randomUUID())).rejects.toMatchObject({ code: "conflict", retryable: false });
    expect(seen).toEqual([{ op: "view", input: {} }, { op: "revoke", input: { grantId, revision: 2 }, operationId: op },
      { op: "extend", input: { grantId, revision: 2, days: 7 }, operationId: expect.any(String) }]);
  });

  it("drops an owner result that no call waits for, and the link goes on", async () => {
    const seen: HubOwnerRequest[] = [];
    const { r, link } = await rig({ hubOffers: true, seen, answer: () => ({ ok: true, op: "activity", value: { activity: [] } }) }); net = r;
    // Sent without waiting, as after a call that timed out: the Hub's answer arrives with nobody waiting for it.
    await link.send({ v: 1, type: "owner.request", requestId: randomUUID(), linkEpoch: link.linkEpoch, payload: { op: "activity", input: { exposureId: E } } });
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    const owner = new HubMemberOwnerManage({ current: () => true }); owner.connected(link);
    expect(await owner.call("activity", { exposureId: E })).toEqual({ activity: [] });
    expect(link.current()).toBe(true);
  });

  it("leaves owner-manage-v1 off for a member that did not opt in, even when the Hub offers it", async () => {
    const { r, link } = await rig({ hubOffers: true, optIn: false, answer: () => ({ ok: false, code: "denied", retryable: false }) }); net = r;
    expect(link.features.has(HUB_OWNER_MANAGE_CAPABILITY)).toBe(false);
  });

  it("sends no owner frame to an older Hub: the state is hub-too-old (hubTooOld)", async () => {
    const { r, link } = await rig({ hubOffers: false }); net2 = r;
    const send = vi.spyOn(link, "send"), exchange = vi.spyOn(link, "exchange");
    const owner = new HubMemberOwnerManage({ current: () => true }); owner.connected(link);
    expect(link.features.has(HUB_OWNER_MANAGE_CAPABILITY)).toBe(false);
    expect(owner.state()).toBe("hub-too-old");
    await expect(owner.call("view", {})).rejects.toMatchObject({ code: "hub-too-old" });
    await expect(owner.call("revoke", { grantId: randomUUID(), revision: 1 }, randomUUID())).rejects.toMatchObject({ code: "hub-too-old" });
    expect(send).not.toHaveBeenCalled(); expect(exchange).not.toHaveBeenCalled();
    // The link refuses the frame on its own too.
    await expect(link.send({ v: 1, type: "owner.request", requestId: randomUUID(), linkEpoch: link.linkEpoch, payload: { op: "view", input: {} } })).rejects.toMatchObject({ code: "incompatible" });
  });
});

/** A link stand-in: `features` says what was negotiated; `exchange` answers as the test says. */
function fakeLink(o: { offers?: boolean; current?: () => boolean; exchange?: (frame: any) => Promise<any> } = {}) {
  const exchange = vi.fn(o.exchange ?? (async (frame: any) => ({ type: "owner.result", payload: { ok: true, op: frame.payload.op, value: {} } })));
  const link = { linkEpoch: 1, features: new Set(o.offers === false ? [] : [HUB_OWNER_MANAGE_CAPABILITY]), current: o.current ?? (() => true), send: vi.fn(), exchange } as unknown as HubMemberLink;
  return { link, exchange };
}

describe("the owner call", () => {
  it("checks a request before sending: a write needs its operation id, a read takes none, the input must be the protocol's", async () => {
    const { link, exchange } = fakeLink(), owner = new HubMemberOwnerManage({ current: () => true }); owner.connected(link);
    await expect(owner.call("revoke", { grantId: randomUUID(), revision: 1 })).rejects.toMatchObject({ code: "invalid" });
    await expect(owner.call("view", {}, randomUUID())).rejects.toMatchObject({ code: "invalid" });
    await expect(owner.call("revoke", { grantId: "not-a-uuid", revision: 1 }, randomUUID())).rejects.toMatchObject({ code: "invalid" });
    await expect(owner.call("grant", { ...grantInput, login: undefined }, randomUUID())).rejects.toMatchObject({ code: "invalid" });
    expect(exchange).not.toHaveBeenCalled();
  });

  it("reports a write whose answer never came as uncertain, and a read as unavailable", async () => {
    const { link } = fakeLink({ exchange: async () => { throw new Error("timed out"); } }), owner = new HubMemberOwnerManage({ current: () => true }); owner.connected(link);
    await expect(owner.call("revoke", { grantId: randomUUID(), revision: 1 }, randomUUID())).rejects.toMatchObject({ code: "uncertain", retryable: true });
    await expect(owner.call("view", {})).rejects.toMatchObject({ code: "unavailable", retryable: true });
    const other = fakeLink({ exchange: async () => ({ type: "owner.result", payload: { ok: true, op: "detail", value: {} } }) }); owner.connected(other.link);
    await expect(owner.call("revoke", { grantId: randomUUID(), revision: 1 }, randomUUID())).rejects.toMatchObject({ code: "uncertain" });
  });

  it("passes the Hub's refusal on, and is unavailable with no current link", async () => {
    const live = { on: true }, { link, exchange } = fakeLink({ exchange: async () => ({ type: "owner.result", payload: { ok: false, code: "owner-ineligible", retryable: false } }) });
    const owner = new HubMemberOwnerManage({ current: () => live.on });
    expect(owner.state()).toBe("unavailable");
    await expect(owner.call("view", {})).rejects.toMatchObject({ code: "unavailable" });
    owner.connected(link);
    await expect(owner.call("view", {})).rejects.toMatchObject({ code: "owner-ineligible", retryable: false });
    live.on = false; expect(owner.state()).toBe("unavailable");
    await expect(owner.call("view", {})).rejects.toMatchObject({ code: "unavailable" });
    expect(exchange).toHaveBeenCalledTimes(1);
  });
});

/** The API over a recorded owner: each call's op, input and operation id, answered by `answer`. */
function api(answer: (op: string, input: any) => unknown = () => ({})) {
  const calls: { op: string; input: any; operationId?: string }[] = [];
  const owner = new HubMemberOwnerManage({ current: () => true });
  vi.spyOn(owner, "call").mockImplementation(async (op: string, input: unknown, operationId?: string) => {
    calls.push({ op, input, ...(operationId ? { operationId } : {}) });
    const out = answer(op, input); if (out instanceof HubOwnerRefusal) throw out; return out as never;
  });
  vi.spyOn(owner, "state").mockReturnValue("ready");
  return { calls, owner, api: createHubMemberOwnerApi({ owner, exposureName: id => id === E ? "Atlas" : undefined }) };
}
const batch = <T,>(...items: T[]) => ({ items });
const item = (kind: string, input: unknown, operationId = randomUUID()) => ({ kind, operationId, input });

describe("the held change", () => {
  it("applies every item in order, each on its own: a failed item leaves the rest and is not retried", async () => {
    const { api: a, calls } = api(op => op === "extend" ? new HubOwnerRefusal("not-longer", false) : {});
    const body = batch(item("grant", grantInput), item("extend", { grantId: G, revision: 1, days: 3 }), item("resume", { exposureId: E, revision: 2, sharingEpoch: 4 }),
      item("findable", { exposureId: E, exposureRevision: 1, ifRevision: 0 }), item("previous", { exposureId: E, revision: 2, digest: "a".repeat(64) }));
    const out = await a.apply(body);
    expect(calls.map(c => c.op)).toEqual(["grant", "extend", "sharing", "room-discovery", "previous-use"]);
    expect(calls.map(c => c.operationId)).toEqual(body.items.map(i => i.operationId));
    expect(calls[2]!.input).toEqual({ exposureId: E, revision: 2, sharingEpoch: 4, paused: false });
    expect(calls[3]!.input).toEqual({ exposureId: E, exposureRevision: 1, ifRevision: 0, findable: true });
    expect(out.partial).toBe(true);
    expect(out.items.map(i => i.ok ? "ok" : i.error)).toEqual(["ok", "not-longer", "ok", "ok", "ok"]);
  });

  it("replays a retried Apply with the operation ids the held change carries", async () => {
    const { api: a, calls } = api(), body = batch(item("grant", grantInput), item("extend", { grantId: G, revision: 1, days: 3 }));
    await a.apply(body); await a.apply(structuredClone(body));
    expect(calls.slice(2).map(c => c.operationId)).toEqual(calls.slice(0, 2).map(c => c.operationId));
  });

  it("refuses the whole change, sending nothing, when any item is not one the protocol takes", async () => {
    const { api: a, calls } = api(), op = randomUUID();
    for (const bad of [batch(), batch(item("grant", grantInput, op), item("extend", { grantId: G, revision: 1, days: 3 }, op)),
      batch(...Array.from({ length: OWNER_CHANGES_MAX + 1 }, () => item("grant", grantInput))), batch(item("revoke", { grantId: G, revision: 1 })),
      batch(item("grant", { ...grantInput, days: 0 })), batch(item("resume", { exposureId: E, revision: 2, sharingEpoch: 4, paused: true })), { items: [], extra: 1 }]) {
      await expect(a.apply(bad)).rejects.toMatchObject({ code: "invalid" });
      expect(() => a.preview(bad)).toThrow(expect.objectContaining({ code: "invalid" }));
    }
    expect(calls).toEqual([]);
  });

  it("summarizes from what the Hub checks again: the login, the group's DN, this Fleet's agent name", () => {
    const { api: a } = api();
    const out = a.preview(batch(item("grant", grantInput),
      item("grant", { exposureId: E, exposureRevision: 1, subject: { kind: "group", group: { realm: "corp", objectId: randomUUID() }, dn: "CN=Ops\\, East,OU=G,DC=corp" }, days: 30 }),
      item("extend", { grantId: G, revision: 1, days: 3 }), item("resume", { exposureId: randomUUID(), revision: 2, sharingEpoch: 4 })));
    expect(out.summary).toEqual([`Allow ada to ask "Atlas" for 7 days`, `Allow the group Ops\\, East to ask "Atlas" for 30 days`,
      `Extend grant ${G.slice(0, 8)} to 3 days from now`, expect.stringMatching(/^Resume sharing "[0-9a-f]{8}"$/), "Changes are made as this Fleet's Hub owner"]);
    expect(out.summary_i18n![0]).toMatchObject({ parts: [{ key: "hub.owner.summary.grant", args: ["ada", "Atlas", 7] }] });
  });

  it("keeps widening out of the at-once writes: findable on and resume go through the held change", async () => {
    const { api: a, calls } = api();
    await expect(a.write("room-discovery", { exposureId: E, exposureRevision: 1, ifRevision: 0, findable: true }, randomUUID())).rejects.toMatchObject({ code: "denied" });
    await expect(a.write("sharing", { exposureId: E, revision: 1, sharingEpoch: 0, paused: false }, randomUUID())).rejects.toMatchObject({ code: "denied" });
    expect(calls).toEqual([]);
    await a.write("room-discovery", { exposureId: E, exposureRevision: 1, ifRevision: 0, findable: false }, randomUUID());
    await a.write("sharing", { exposureId: E, revision: 1, sharingEpoch: 0, paused: true }, randomUUID());
    expect(calls.map(c => c.op)).toEqual(["room-discovery", "sharing"]);
  });
});

describe("the Settings routes", () => {
  async function call(o: { method: string; path: string; json?: unknown; replay?: boolean; passed?: boolean; localAdmin?: () => boolean; admin?: boolean; gateway?: boolean; key?: string; api?: HubMemberOwnerApi | null }) {
    const raw = Buffer.from(JSON.stringify(o.json ?? {}));
    const cap = new SettingsExecution({ current: () => true, snapshot: () => null });
    const req = o.replay ? createSettingsReplay({ method: o.method, url: o.path, body: raw, binding: "owned", localAdmin: o.localAdmin ?? (() => true) }, cap)
      : Object.assign(new EventEmitter(), { method: o.method, url: o.path, headers: { ...(o.admin === false ? {} : { "x-agend-token": "tok" }), ...(o.key ? { "idempotency-key": o.key } : {}) } }) as unknown as IncomingMessage;
    // A request the confirmation layer let through as no change at all (its body cached with an execution): never a confirmed replay.
    if (o.passed) cacheSettingsBody(req, raw, cap, "owned", () => true);
    if (o.gateway) bindGatewayRequest(req, { surface: "gateway", exposureId: "scratch", expectedOrigin: "https://scratch.invalid", isCurrent: () => true });
    const ctx = { webToken: "tok", webSessions: null, fleetConfig: { instances: {} }, logger: { warn: vi.fn() }, hubMemberOwner: () => o.api === undefined ? null : o.api };
    return new Promise<{ status: number; body: any }>((resolve) => {
      let status = 0;
      const res = { writeHead(v: number) { status = v; }, setHeader() {}, end(v: string) { resolve({ status, body: JSON.parse(v) }); } };
      expect(handleSettingsRequest(req, res as never, new URL(o.path, "http://localhost"), ctx as never)).toBe(true);
      if (!o.replay) { req.emit("data", raw); req.emit("end"); }
    });
  }
  const CHANGES = "/api/hub/member/agents/changes";

  it("applies a held change only as a confirmed Settings replay: a public-link admin session may, the header token alone may not (G2)", async () => {
    const { api: a, calls } = api(), body = batch(item("grant", grantInput));
    expect(await call({ method: "POST", path: CHANGES, json: body, api: a })).toEqual({ status: 403, body: { error: "admin_confirmation_required" } });
    expect(await call({ method: "POST", path: CHANGES, json: body, passed: true, api: a })).toEqual({ status: 403, body: { error: "admin_confirmation_required" } });
    // A verified admin over the Fleet's public link: the replay's principal is current while that link is (fleet-manager's localAdmin).
    const linkCurrent = { on: true };
    expect(await call({ method: "POST", path: CHANGES, json: body, replay: true, localAdmin: () => linkCurrent.on, api: a }))
      .toMatchObject({ status: 200, body: { ok: true, partial: false, items: [{ ok: true, kind: "grant", operationId: body.items[0]!.operationId }] } });
    linkCurrent.on = false;
    expect((await call({ method: "POST", path: CHANGES, json: body, replay: true, localAdmin: () => linkCurrent.on, api: a })).status).toBe(403);
    expect(calls).toHaveLength(1);
  });

  it("answers a partly failing held change with every item's outcome", async () => {
    const { api: a } = api(op => op === "grant" ? new HubOwnerRefusal("conflict", false) : {});
    const out = await call({ method: "POST", path: CHANGES, json: batch(item("grant", grantInput), item("extend", { grantId: G, revision: 1, days: 3 })), replay: true, api: a });
    expect(out).toMatchObject({ status: 200, body: { ok: true, partial: true, items: [{ ok: false, error: "conflict", retryable: false }, { ok: true }] } });
  });

  it("reads and narrows for an admin (G1), says hubTooOld without asking an older Hub, and maps the Idempotency-Key onto the operation id", async () => {
    const { api: a, calls, owner } = api(op => op === "view" ? { exposures: [], canGrantGroups: true, ownerName: "Owner" } : {});
    expect(await call({ method: "GET", path: "/api/hub/member/agents", api: a })).toEqual({ status: 200, body: { ok: true, state: "ready", value: { exposures: [], canGrantGroups: true, ownerName: "Owner" } } });
    expect((await call({ method: "GET", path: "/api/hub/member/agents", api: a, admin: false })).status).toBe(403);
    expect(await call({ method: "GET", path: "/api/hub/member/agents", api: a, gateway: true, admin: false })).toEqual({ status: 403, body: { error: "hub_member_not_over_public_link" } });
    expect((await call({ method: "GET", path: "/api/hub/member/agents", api: null })).status).toBe(404);
    const key = randomUUID();
    expect((await call({ method: "DELETE", path: `/api/hub/member/agents/${E}/grants/${G}`, json: { revision: 3 }, key, api: a })).body).toEqual({ ok: true, value: {} });
    expect(calls.at(-1)).toEqual({ op: "revoke", input: { grantId: G, revision: 3 }, operationId: key });
    expect((await call({ method: "POST", path: `/api/hub/member/agents/${E}/pause`, json: { revision: 1, sharingEpoch: 2 }, api: a })).status).toBe(200);
    expect(calls.at(-1)).toMatchObject({ op: "sharing", input: { exposureId: E, revision: 1, sharingEpoch: 2, paused: true }, operationId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect((await call({ method: "DELETE", path: `/api/hub/member/agents/${E}/grants/${G}`, json: { revision: 3 }, key: "not-a-uuid", api: a })).status).toBe(400);
    expect(await call({ method: "PUT", path: `/api/hub/member/agents/${E}/room-discovery`, json: { exposureRevision: 1, ifRevision: 0, findable: true }, api: a }))
      .toEqual({ status: 409, body: { ok: false, error: "denied", retryable: false } });
    vi.mocked(owner.state).mockReturnValue("hub-too-old");
    const before = calls.length;
    expect(await call({ method: "GET", path: "/api/hub/member/agents", api: a })).toEqual({ status: 200, body: { ok: true, state: "hub-too-old" } });
    expect(calls).toHaveLength(before);
  });

  it("is a held Settings change on the confirmation layer, routed over the public link for its admin", () => {
    expect([isSettingsMutation("POST", CHANGES), isSettingsMutation("GET", "/api/hub/member/agents"), isSettingsMutation("DELETE", `/api/hub/member/agents/${E}/grants/${G}`)]).toEqual([true, false, false]);
    const { api: a } = api(), body = batch(item("grant", grantInput));
    const e = prepareSettingsEffect("POST", CHANGES, body, { config: { instances: {} } as never, classic: {}, hubOwnerChanges: raw => a.preview(raw) });
    expect(e.diff).toMatchObject({ summary: [`Allow ada to ask "Atlas" for 7 days`, "Changes are made as this Fleet's Hub owner"], affectedConnections: [] });
    const e2 = prepareSettingsEffect("POST", CHANGES, batch(item("grant", grantInput)), { config: { instances: {} } as never, classic: {}, hubOwnerChanges: raw => a.preview(raw) });
    expect(e2.diff!.fingerprint).not.toBe(e.diff!.fingerprint);
    expect(() => prepareSettingsEffect("POST", CHANGES, body, { config: { instances: {} } as never, classic: {} })).toThrow(expect.objectContaining({ status: 404 }));
    expect(() => prepareSettingsEffect("POST", CHANGES, batch(), { config: { instances: {} } as never, classic: {}, hubOwnerChanges: raw => a.preview(raw) })).toThrow(expect.objectContaining({ status: 400 }));
    for (const [m, p] of [["GET", "/api/hub/member/agents"], ["POST", CHANGES], ["DELETE", `/api/hub/member/agents/${E}/grants/${G}`]] as const) expect(isPublicWebRoute(m, p)).toBe(true);
  });
});
