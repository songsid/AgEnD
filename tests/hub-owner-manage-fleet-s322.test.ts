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
import { createHubMemberOwnerApi, HubMemberOwnerManage, HubOwnerRefusal, OWNER_CHANGES_MAX, OWNER_PERSON_LABEL_MS, OWNER_PERSON_LABEL_READS, type HubMemberOwnerApi, type HubOwnerLabels } from "../src/hub/member/owner-manage.js";
import type { HubMemberLink } from "../src/hub/client.js";
import { handleSettingsRequest } from "../src/settings-api.js";
import { cacheSettingsBody, createSettingsReplay } from "../src/settings-request-capability.js";
import { SettingsExecution } from "../src/settings-transaction.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { isSettingsMutation, prepareSettingsEffect } from "../src/settings-effect.js";
import { isPublicWebRoute } from "../src/public-web-gateway.js";
import { SettingsHttpConfirmation } from "../src/settings-http-confirmation.js";
import { SettingsConfirmationStore } from "../src/settings-confirmation.js";
import { settingsFingerprint } from "../src/settings-transaction.js";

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
function api(answer: (op: string, input: any) => unknown = () => ({}), ownerRealm?: () => string | undefined) {
  const calls: { op: string; input: any; operationId?: string }[] = [];
  const owner = new HubMemberOwnerManage({ current: () => true });
  vi.spyOn(owner, "call").mockImplementation(async (op: string, input: unknown, operationId?: string) => {
    calls.push({ op, input, ...(operationId ? { operationId } : {}) });
    const out = answer(op, input); if (out instanceof HubOwnerRefusal) throw out; return out as never;
  });
  vi.spyOn(owner, "state").mockReturnValue("ready");
  return { calls, owner, api: createHubMemberOwnerApi({ owner, exposureName: id => id === E ? "Atlas" : undefined, ...(ownerRealm ? { ownerRealm } : {}) }) };
}
const batch = (...items: any[]) => ({ items });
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

  it("summarizes from what the Hub checks again: the login, the group's CN and full DN, the resolved extend name, this Fleet's agent name", () => {
    const { api: a } = api(), ext = { ...item("extend", { grantId: G, revision: 1, days: 3 }), exposureId: E };
    const grp = item("grant", { exposureId: E, exposureRevision: 1, subject: { kind: "group", group: { realm: "corp", objectId: randomUUID() }, dn: "CN=Ops\\, East,OU=G,DC=corp" }, days: 30 });
    const out = a.preview(batch(item("grant", grantInput), grp,
      ext, item("resume", { exposureId: randomUUID(), revision: 2, sharingEpoch: 4 })), { [ext.operationId]: { name: "Ada Lovelace", login: "ada" }, [grp.operationId]: "CN=Ops\\, East,OU=G,DC=corp" });
    expect(out.summary).toEqual([`Allow ada to ask "Atlas" for 7\u00a0days`, `Allow the group Ops, East (CN=Ops\\, East,OU=G,DC=corp) in corp (direct members only) to ask "Atlas" for 30\u00a0days`,
      `Extend access to "Atlas" for Ada Lovelace (ada), so it ends 3\u00a0days from now`, expect.stringMatching(/^Resume sharing "[0-9a-f]{8}"$/), "These changes are made as this Fleet's Hub owner."]);
    expect(out.summary_i18n![2]).toMatchObject({ parts: [{ key: "hub.owner.summary.extendPerson", args: ["Ada Lovelace", "ada", "Atlas", 3] }] });
    expect(out.summary_i18n![0]).toMatchObject({ parts: [{ key: "hub.owner.summary.grant", args: ["ada", "Atlas", 7] }] });
  });

  it("names every group by its CN and full DN (Prism #4894: one of two same-named groups is told apart), and says whether nested groups are included", () => {
    const { api: a } = api(), group = (dn: string, nested?: true) => item("grant", { exposureId: E, exposureRevision: 1, days: 7,
      subject: { kind: "group", group: { realm: "corp", objectId: randomUUID() }, dn, ...(nested ? { includeNested: true } : {}) } });
    const team = item("grant", { exposureId: E, exposureRevision: 1, days: 7, subject: { kind: "team", teamId: G } });
    // `labels` confirmed each group's DN with the Hub (a group without it refuses, below).
    const confirmed = (...items: any[]) => Object.fromEntries(items.filter(i => i.input.subject.kind === "group").map(i => [i.operationId, i.input.subject.dn]));
    const groups = [group("CN=Ops,OU=East,DC=corp"), group("CN=Ops,OU=West,DC=corp"), group("CN=Ops,OU=West,DC=corp", true)];
    const out = a.preview(batch(...groups, team), { [team.operationId]: "Platform", ...confirmed(...groups) });
    expect(new Set(out.summary.slice(0, 3)).size).toBe(3);
    expect(out.summary[2]).toContain("including nested groups");
    expect(out.summary_i18n!.slice(0, 4).map(l => (l as any).parts[0].key)).toEqual(["hub.owner.summary.grantGroupDirectDn", "hub.owner.summary.grantGroupDirectDn",
      "hub.owner.summary.grantGroupNestedDn", "hub.owner.summary.grantTeam"]);
    // S-333: the CN and the DN apart, so zh brackets the DN full-width.
    expect((out.summary_i18n![1] as any).parts[0].args).toEqual(["Ops", "CN=Ops,OU=West,DC=corp", "corp", "Atlas", 7]);
    expect(out.summary[3]).toBe(`Allow the team "Platform" to ask "Atlas" for 7\u00a0days`);
    // One group alone still shows its full DN (the confirmer can't tell OU=East from OU=West by the CN); a DN with no CN shows as it is.
    const one = (dn: string) => { const g = group(dn); return a.preview(batch(g), confirmed(g)).summary[0]; };
    expect(one("CN=Ops,OU=East,DC=corp")).toBe(`Allow the group Ops (CN=Ops,OU=East,DC=corp) in corp (direct members only) to ask "Atlas" for 7\u00a0days`);
    expect(one("CN=Ops,OU=West,DC=corp")).not.toBe(one("CN=Ops,OU=East,DC=corp"));
    expect(one("OU=Ops,DC=corp")).toContain("the group OU=Ops,DC=corp in corp");
    // Prism #4894: a group whose DN the Hub didn't confirm (no label, or another DN) never reaches a card.
    const lone = group("CN=Ops,OU=East,DC=corp");
    expect(() => a.preview(batch(lone))).toThrow(HubOwnerRefusal);
    expect(() => a.preview(batch(lone), { [lone.operationId]: "CN=Ops,OU=West,DC=corp" })).toThrow(HubOwnerRefusal);
  });

  it("never shows a short id: a team grant or an extend without its resolved name refuses the summary", () => {
    const { api: a } = api(), team = item("grant", { exposureId: E, exposureRevision: 1, days: 7, subject: { kind: "team", teamId: G } });
    const ext = item("extend", { grantId: G, revision: 1, days: 3 });
    expect(() => a.preview(batch(team))).toThrow(expect.objectContaining({ code: "conflict" }));
    expect(() => a.preview(batch(ext), { [ext.operationId]: "Ada (ada)" })).toThrow(expect.objectContaining({ code: "conflict" }));   // no exposureId: no agent name
    expect(() => a.preview(batch({ ...ext, exposureId: E }))).toThrow(expect.objectContaining({ code: "conflict" }));
  });

  it("resolves the names from the Hub when proposed: a team only under the id the Hub's team search returns, an extend from its agent's grant list", async () => {
    const T = randomUUID(), other = randomUUID(), cursor = "c".repeat(20);
    const grantRow = (id: string, subject: unknown) => ({ id, revision: 1, expiresAt: 1, expired: false, approvedAt: 1, subject });
    const { api: a, calls } = api((op, input) => op === "search" ? { ok: true, teams: [{ id: other, name: "Platform", people: 3 }, { id: T, name: "Platform", people: 5 }], truncated: false }
      : op === "grants" && !input.cursor ? { grants: [grantRow(randomUUID(), { kind: "team", teamId: other, name: "Other" })], cursor }
      : op === "grants" ? { grants: [grantRow(G, { kind: "person", person: P, name: "Ada Lovelace", login: "ada" })] } : {});
    const team = { ...item("grant", { exposureId: E, exposureRevision: 1, days: 7, subject: { kind: "team", teamId: T } }), label: "Platform" };
    const ext = { ...item("extend", { grantId: G, revision: 1, days: 3 }), exposureId: E };
    const labels = await a.labels(batch(team, ext, item("grant", grantInput)));
    // S-333: a person is kept as name and login; the person grant's own people search finds no one here (a team
    // answer), so that line keeps the login alone and adds no label.
    expect(labels).toEqual({ [team.operationId]: "Platform", [ext.operationId]: { name: "Ada Lovelace", login: "ada" } });
    expect(calls.map(c => [c.op, c.operationId])).toEqual([["search", undefined], ["grants", undefined], ["grants", undefined], ["search", undefined]]);
    expect(calls[3]!.input).toEqual({ exposureId: E, exposureRevision: 1, kind: "person", entries: ["ada"] });
    expect(calls[0]!.input).toEqual({ exposureId: E, exposureRevision: 1, kind: "team", q: "Platform" });
    expect(calls[2]!.input).toEqual({ exposureId: E, cursor });
    expect(a.preview(batch(team, ext), labels).summary.slice(0, 2)).toEqual([`Allow the team "Platform" to ask "Atlas" for 7\u00a0days`, `Extend access to "Atlas" for Ada Lovelace (ada), so it ends 3\u00a0days from now`]);
  });

  it("names a person grant as the Hub's people search names this person and login (S-333); not found or failing, the login alone", async () => {
    const hit = { person: P, login: "ADA", displayName: "Ada Lovelace" };
    const resolved = (...candidates: unknown[]) => ({ ok: true, resolved: [{ entry: "ada", match: candidates.length === 1 ? "exact" : "choose", candidates }] });
    const run = async (answer: (op: string, input: any) => unknown) => {
      const { api: a, calls } = api(answer), g = item("grant", grantInput);
      const labels = await a.labels(batch(g));
      return { labels, out: a.preview(batch(g), labels), id: g.operationId, calls };
    };
    const found = await run(op => op === "search" ? resolved({ person: { realm: "corp", objectId: randomUUID() }, login: "ada", displayName: "Someone else" }, hit) : {});
    // One pasted-list read (Prism #4898 P2: 10 logins a unit), not one search per person.
    expect(found.calls.map(c => [c.op, c.input])).toEqual([["search", { exposureId: E, exposureRevision: 1, kind: "person", entries: ["ada"] }]]);
    expect(found.labels).toEqual({ [found.id]: { name: "Ada Lovelace", login: "ADA" } });
    expect(found.out.summary[0]).toBe(`Allow Ada Lovelace (ADA) to ask "Atlas" for 7\u00a0days`);
    expect(found.out.summary_i18n![0]).toMatchObject({ parts: [{ key: "hub.owner.summary.grantPerson", args: ["Ada Lovelace", "ADA", "Atlas", 7] }] });
    for (const answer of [
      (op: string) => op === "search" ? resolved({ ...hit, person: { realm: "other", objectId: P.objectId } }) : {},   // same GUID, another realm
      (op: string) => op === "search" ? resolved({ ...hit, login: "adb" }) : {},                                      // another login
      (op: string) => op === "search" ? { ok: true, resolved: null, reason: "people-search-off" } : {},
      (op: string) => op === "search" ? { ok: false, reason: "limited" } : {},
      (op: string) => { if (op === "search") throw new HubOwnerRefusal("unavailable", true); return {}; },
    ]) {
      const r = await run(answer);
      expect(r.labels).toEqual({});
      expect(r.out.summary[0]).toBe(`Allow ada to ask "Atlas" for 7\u00a0days`);
      expect(r.out.summary_i18n![0]).toMatchObject({ parts: [{ key: "hub.owner.summary.grant", args: ["ada", "Atlas", 7] }] });
    }
    // A label for another login never renames the line.
    const { api: a } = api(), g = item("grant", grantInput);
    expect(a.preview(batch(g), { [g.operationId]: { name: "Mallory", login: "mallory" } }).summary[0]).toBe(`Allow ada to ask "Atlas" for 7\u00a0days`);
  });

  it("people's names never spend the search budget the required checks need (Prism #4898 P2): teams and groups first, then one bounded read", async () => {
    // The Hub's search bucket (grant-search.ts): 30 units a minute per owner session; a search is 1, a pasted list 1 per 10.
    const bucket = (spent: number) => {
      let used = spent;
      return (op: string, input: any) => {
        if (op !== "search") return {};
        const units = input.entries ? Math.max(1, Math.ceil(input.entries.length / 10)) : 1;
        if (used + units > 30) return { ok: false, reason: "limited" };
        used += units;
        if (input.kind === "team") return { ok: true, teams: [{ id: G, name: "Platform", people: 5 }], truncated: false };
        if (input.kind === "group") return { ok: true, groups: [{ objectId: GR, cn: "Ops", dn: "CN=Ops,DC=corp" }], truncated: false };
        return { ok: true, resolved: input.entries.map((e: string) => ({ entry: e, match: "exact", candidates: [{ person: peopleOf.get(e)!, login: e, displayName: `Name ${e}` }] })) };
      };
    };
    const GR = randomUUID(), peopleOf = new Map<string, { realm: string; objectId: string }>();
    const persons = Array.from({ length: 40 }, (_, i) => { const who = { realm: "corp", objectId: randomUUID() }; peopleOf.set(`p${i}`, who);
      return item("grant", { exposureId: E, exposureRevision: 1, subject: { kind: "person", person: who }, login: `p${i}`, days: 7 }); });
    const team = { ...item("grant", { exposureId: E, exposureRevision: 1, days: 7, subject: { kind: "team", teamId: G } }), label: "Platform" };
    const grp = item("grant", { exposureId: E, exposureRevision: 1, days: 7, subject: { kind: "group", group: { realm: "corp", objectId: GR }, dn: "CN=Ops,DC=corp" } });
    // 25 of 30 already spent: the team and the group still confirm; the 40 names (4 units) don't fit, so the logins stay.
    const tight = api(bucket(25), () => "corp");
    const labels = await tight.api.labels(batch(...persons, team, grp));
    expect(labels).toEqual({ [team.operationId]: "Platform", [grp.operationId]: "CN=Ops,DC=corp" });
    expect(tight.calls.map(c => c.input.kind)).toEqual(["team", "group", "person"]);
    // With room, the same proposal names all 40 in that one read.
    const roomy = api(bucket(10), () => "corp");
    const named = await roomy.api.labels(batch(...persons, team, grp));
    expect(Object.keys(named)).toHaveLength(42);
    expect(named[persons[39]!.operationId]).toEqual({ name: "Name p39", login: "p39" });
    expect(roomy.calls.filter(c => c.input.kind === "person")).toHaveLength(1);
  });

  it("people's names: at most two reads (one per agent), and no longer than the budget in all; a slow read leaves the logins", async () => {
    const agents = [E, randomUUID(), randomUUID()];
    const grants = agents.map((exposureId, i) => item("grant", { exposureId, exposureRevision: 1, subject: { kind: "person", person: { realm: "corp", objectId: randomUUID() } }, login: `u${i}`, days: 7 }));
    const capped = api(op => op === "search" ? { ok: true, resolved: [], remaining: undefined } : {});
    expect(await capped.api.labels(batch(...grants))).toEqual({});
    expect(capped.calls).toHaveLength(OWNER_PERSON_LABEL_READS);
    vi.useFakeTimers();
    try {
      const slow = api(op => op === "search" ? new Promise(() => {}) : {});
      let done: unknown;
      const pending = slow.api.labels(batch(grants[0]!)).then(v => { done = v; });
      await vi.advanceTimersByTimeAsync(OWNER_PERSON_LABEL_MS - 1);
      expect(done).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(done).toEqual({});
    } finally { vi.useRealTimers(); }
  });

  it("confirms a group before its card (Prism #4894 security): the paired owner's realm, then the Hub's group search returns this GUID under this DN", async () => {
    const GR = randomUUID(), dn = "CN=Release managers,OU=East,DC=corp";
    const rows = [{ objectId: randomUUID(), cn: "Release managers", dn: "CN=Release managers,OU=West,DC=corp" }, { objectId: GR, cn: "Release managers", dn: dn.toUpperCase() }];
    const { api: a, calls } = api(op => op === "search" ? { ok: true, groups: rows, truncated: false } : {}, () => "corp");
    const grp = (over: Record<string, unknown> = {}) => item("grant", { exposureId: E, exposureRevision: 1, days: 7, subject: { kind: "group", group: { realm: "corp", objectId: GR }, dn, ...over } });
    const ok = grp();
    expect(await a.labels(batch(ok))).toEqual({ [ok.operationId]: dn.toUpperCase() });
    expect(calls[0]).toEqual({ op: "search", input: { exposureId: E, exposureRevision: 1, kind: "group", q: "Release managers" } });
    // The Hub's spelling of the DN is the one shown.
    expect(a.preview(batch(ok), await a.labels(batch(ok))).summary[0]).toBe(`Allow the group RELEASE MANAGERS (${dn.toUpperCase()}) in corp (direct members only) to ask "Atlas" for 7\u00a0days`);
    // Another realm refuses before any Hub call; another DN for this GUID, or this DN under another GUID, refuses.
    calls.length = 0;
    await expect(a.labels(batch(item("grant", { exposureId: E, exposureRevision: 1, days: 7, subject: { kind: "group", group: { realm: "elsewhere", objectId: GR }, dn } })))).rejects.toMatchObject({ code: "conflict" });
    expect(calls).toEqual([]);
    await expect(a.labels(batch(grp({ dn: "CN=Release managers,OU=West,DC=corp" })))).rejects.toMatchObject({ code: "conflict" });
    await expect(a.labels(batch(item("grant", { exposureId: E, exposureRevision: 1, days: 7, subject: { kind: "group", group: { realm: "corp", objectId: randomUUID() }, dn } })))).rejects.toMatchObject({ code: "conflict" });
    // No paired realm: nothing to compare with, so no group card.
    await expect(api(op => op === "search" ? { ok: true, groups: rows, truncated: false } : {}).api.labels(batch(grp()))).rejects.toMatchObject({ code: "conflict" });
  });

  it("a long team name's 64-character start is a valid hint; the card shows the Hub's full name for that id", async () => {
    const T = randomUUID(), long = "Product and Platform Infrastructure, Developer Experience and Tooling Working Group (EMEA + APAC)";
    const { api: a, calls } = api(op => op === "search" ? { ok: true, teams: [{ id: T, name: long, people: 42 }], truncated: false } : {});
    const team = { ...item("grant", { exposureId: E, exposureRevision: 1, days: 7, subject: { kind: "team", teamId: T } }), label: long.slice(0, 64) };
    const labels = await a.labels(batch(team));
    expect(calls[0]!.input.q).toBe(long.slice(0, 64).trim());
    expect(a.preview(batch(team), labels).summary[0]).toBe(`Allow the team "${long}" to ask "Atlas" for 7\u00a0days`);
  });

  it("refuses the proposal when the Hub does not confirm a name: an unknown team id, no label, a grant not on the list", async () => {
    const T = randomUUID();
    const { api: a } = api(op => op === "search" ? { ok: true, teams: [{ id: randomUUID(), name: "Platform", people: 3 }], truncated: false } : op === "grants" ? { grants: [] } : {});
    const team = item("grant", { exposureId: E, exposureRevision: 1, days: 7, subject: { kind: "team", teamId: T } });
    await expect(a.labels(batch({ ...team, label: "Platform" }))).rejects.toMatchObject({ code: "conflict" });
    await expect(a.labels(batch(team))).rejects.toMatchObject({ code: "conflict" });
    await expect(a.labels(batch({ ...item("extend", { grantId: G, revision: 1, days: 3 }), exposureId: E }))).rejects.toMatchObject({ code: "conflict" });
    await expect(a.labels(batch(item("extend", { grantId: G, revision: 1, days: 3 })))).rejects.toMatchObject({ code: "conflict" });
    const { api: limited } = api(op => op === "search" ? { ok: false, reason: "limited" } : {});
    await expect(limited.labels(batch({ ...team, label: "Platform" }))).rejects.toMatchObject({ code: "conflict" });
    // A label is a hint the Hub's search takes, so it must be one: bounded, trimmed.
    await expect(a.labels(batch({ ...team, label: "x".repeat(65) }))).rejects.toMatchObject({ code: "invalid" });
  });

  it("sends nothing more once the change's own authority ends: answered items keep their outcome, the rest are not sent", async () => {
    const live = { on: true }, { api: a, calls } = api(op => { if (op === "grant") live.on = false; return {}; });
    const body = batch(item("grant", grantInput), item("extend", { grantId: G, revision: 1, days: 3 }), item("resume", { exposureId: E, revision: 2, sharingEpoch: 4 }));
    const out = await a.apply(body, () => live.on);
    expect(calls.map(c => c.op)).toEqual(["grant"]);
    expect(out).toEqual({ partial: true, items: [{ operationId: body.items[0]!.operationId, kind: "grant", ok: true, value: {} },
      { operationId: body.items[1]!.operationId, kind: "extend", ok: false, error: "stale", retryable: false },
      { operationId: body.items[2]!.operationId, kind: "resume", ok: false, error: "stale", retryable: false }] });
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
  async function call(o: { ctx?: Record<string, unknown>; method: string; path: string; json?: unknown; replay?: boolean; passed?: boolean; localAdmin?: () => boolean; admin?: boolean; gateway?: boolean; key?: string; api?: HubMemberOwnerApi | null }) {
    const raw = Buffer.from(JSON.stringify(o.json ?? {}));
    const cap = new SettingsExecution({ current: () => true, snapshot: () => null });
    const req = o.replay ? createSettingsReplay({ method: o.method, url: o.path, body: raw, binding: "owned", localAdmin: o.localAdmin ?? (() => true) }, cap)
      : Object.assign(new EventEmitter(), { method: o.method, url: o.path, headers: { ...(o.admin === false ? {} : { "x-agend-token": "tok" }), ...(o.key ? { "idempotency-key": o.key } : {}) } }) as unknown as IncomingMessage;
    // A request the confirmation layer let through as no change at all (its body cached with an execution): never a confirmed replay.
    if (o.passed) cacheSettingsBody(req, raw, cap, "owned", () => true);
    if (o.gateway) bindGatewayRequest(req, { surface: "gateway", exposureId: "scratch", expectedOrigin: "https://scratch.invalid", isCurrent: () => true });
    const ctx = Object.assign(o.ctx ?? {}, { webToken: "tok", webSessions: null, fleetConfig: { instances: {} }, logger: { warn: vi.fn() }, hubMemberOwner: () => o.api === undefined ? null : o.api });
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
    expect(await call({ method: "GET", path: "/api/hub/member/agents", api: a })).toEqual({ status: 200, body: { ok: true, state: "ready", value: { exposures: [], canGrantGroups: true, ownerName: "Owner" }, groupRealm: null } });
    // S-324: the view names the realm a group grant from this page takes: the paired owner's (the Hub's group rows carry none).
    const realm = api(op => op === "view" ? { exposures: [], canGrantGroups: true, ownerName: "Owner" } : {}, () => "corp").api;
    expect(await call({ method: "GET", path: "/api/hub/member/agents", api: realm })).toMatchObject({ status: 200, body: { ok: true, groupRealm: "corp" } });
    expect((await call({ method: "GET", path: "/api/hub/member/agents", api: a, admin: false })).status).toBe(403);
    expect(await call({ method: "GET", path: "/api/hub/member/agents", api: a, gateway: true, admin: false })).toEqual({ status: 403, body: { error: "hub_member_not_over_public_link" } });
    expect((await call({ method: "GET", path: "/api/hub/member/agents", api: null })).status).toBe(404);
    const key = randomUUID();
    expect((await call({ method: "DELETE", path: `/api/hub/member/agents/${E}/grants/${G}`, json: { revision: 3 }, key, api: a })).body).toEqual({ ok: true, value: {} });
    expect(calls.at(-1)).toEqual({ op: "revoke", input: { grantId: G, revision: 3 }, operationId: key });
    expect(await call({ method: "POST", path: `/api/hub/member/agents/${E}/pause`, json: { revision: 1, sharingEpoch: 2 }, api: a }))
      .toEqual({ status: 400, body: { ok: false, error: "idempotency_key_required" } });
    expect((await call({ method: "POST", path: `/api/hub/member/agents/${E}/pause`, json: { revision: 1, sharingEpoch: 2 }, key: randomUUID(), api: a })).status).toBe(200);
    expect(calls.at(-1)).toMatchObject({ op: "sharing", input: { exposureId: E, revision: 1, sharingEpoch: 2, paused: true } });
    expect((await call({ method: "DELETE", path: `/api/hub/member/agents/${E}/grants/${G}`, json: { revision: 3 }, key: "not-a-uuid", api: a })).status).toBe(400);
    expect(await call({ method: "PUT", path: `/api/hub/member/agents/${E}/room-discovery`, json: { exposureRevision: 1, ifRevision: 0, findable: true }, key: randomUUID(), api: a }))
      .toEqual({ status: 409, body: { ok: false, error: "denied", retryable: false } });
    vi.mocked(owner.state).mockReturnValue("hub-too-old");
    const before = calls.length;
    expect(await call({ method: "GET", path: "/api/hub/member/agents", api: a })).toEqual({ status: 200, body: { ok: true, state: "hub-too-old" } });
    expect(calls).toHaveLength(before);
  });

  it("stops a held change mid-way when its confirmed administrator is no longer current", async () => {
    const admin = { on: true }, { api: a, calls } = api(op => { if (op === "grant") admin.on = false; return {}; });
    const body = batch(item("grant", grantInput), item("extend", { grantId: G, revision: 1, days: 3 }));
    expect(await call({ method: "POST", path: CHANGES, json: body, replay: true, localAdmin: () => admin.on, api: a }))
      .toMatchObject({ status: 200, body: { partial: true, items: [{ ok: true }, { ok: false, error: "stale" }] } });
    expect(calls.map(c => c.op)).toEqual(["grant"]);
  });

  it("discloses no read answer once its caller or its member has changed while the Hub answered (G1)", async () => {
    const ctx: Record<string, unknown> = {};
    const { api: a } = api(op => { ctx.webToken = "rotated"; return op === "search" ? { ok: true, people: [], truncated: false } : { activity: [] }; });
    // The header token rotated while the Hub answered: that caller is no one now.
    expect((await call({ ctx, method: "POST", path: `/api/hub/member/agents/${E}/search`, json: { exposureRevision: 1, kind: "person", q: "ada" }, api: a })).status).toBe(401);
    expect((await call({ ctx, method: "GET", path: `/api/hub/member/agents/${E}/activity`, api: a })).status).toBe(401);
    // The member was detached (or replaced) while the Hub answered.
    const holder: Record<string, unknown> = {}, other = api().api;
    const { api: b } = api(op => { holder.hubMemberOwner = () => other; return op === "search" ? { ok: true, people: [], truncated: false } : { activity: [] }; });
    const swap = (o: Parameters<typeof call>[0]) => call({ ...o, ctx: new Proxy(holder, { set: (t, k, v) => (k === "hubMemberOwner" && t.hubMemberOwner ? true : Reflect.set(t, k, v)) }) });
    expect(await swap({ method: "POST", path: `/api/hub/member/agents/${E}/search`, json: { exposureRevision: 1, kind: "person", q: "ada" }, api: b })).toEqual({ status: 409, body: { ok: false, error: "unavailable" } });
    delete holder.hubMemberOwner;
    expect(await swap({ method: "GET", path: `/api/hub/member/agents/${E}/activity`, api: b })).toEqual({ status: 409, body: { ok: false, error: "unavailable" } });
    // The list (owner name and every exposure) is fenced the same way.
    delete holder.hubMemberOwner;
    expect(await swap({ method: "GET", path: "/api/hub/member/agents", api: b })).toEqual({ status: 409, body: { ok: false, error: "unavailable" } });
  });

  it("is a held Settings change on the confirmation layer, routed over the public link for its admin", () => {
    expect([isSettingsMutation("POST", CHANGES), isSettingsMutation("GET", "/api/hub/member/agents"), isSettingsMutation("DELETE", `/api/hub/member/agents/${E}/grants/${G}`)]).toEqual([true, false, false]);
    const { api: a } = api(), body = batch(item("grant", grantInput));
    const e = prepareSettingsEffect("POST", CHANGES, body, { config: { instances: {} } as never, classic: {}, hubOwnerChanges: raw => a.preview(raw) });
    expect(e.diff).toMatchObject({ summary: [`Allow ada to ask "Atlas" for 7\u00a0days`, "These changes are made as this Fleet's Hub owner."], affectedConnections: [] });
    const e2 = prepareSettingsEffect("POST", CHANGES, batch(item("grant", grantInput)), { config: { instances: {} } as never, classic: {}, hubOwnerChanges: raw => a.preview(raw) });
    expect(e2.diff!.fingerprint).not.toBe(e.diff!.fingerprint);
    expect(() => prepareSettingsEffect("POST", CHANGES, body, { config: { instances: {} } as never, classic: {} })).toThrow(expect.objectContaining({ status: 404 }));
    expect(() => prepareSettingsEffect("POST", CHANGES, batch(), { config: { instances: {} } as never, classic: {}, hubOwnerChanges: raw => a.preview(raw) })).toThrow(expect.objectContaining({ status: 400 }));
    for (const [m, p] of [["GET", "/api/hub/member/agents"], ["POST", CHANGES], ["DELETE", `/api/hub/member/agents/${E}/grants/${G}`]] as const) expect(isPublicWebRoute(m, p)).toBe(true);
  });
});

describe("the confirmation layer, before the route", () => {
  it("lets only an administrator propose a held change: no summary and no pending change for anyone else (G1)", async () => {
    const store = new SettingsConfirmationStore({ audit: vi.fn() });
    try {
      const preview = vi.fn((raw: unknown) => api().api.preview(raw));
      const who = { admin: false };
      const gate = new SettingsHttpConfirmation(store, {
        principal: () => ({ id: "session-1", label: "Firefox", source: "web_session", current: () => true, localAdmin: () => who.admin, requester: { handle: "h1", label: "Firefox" } }),
        baseline: async () => ({ config: { instances: {} }, classic: {}, fingerprint: settingsFingerprint({ instances: {} }), hubOwnerChanges: preview } as never),
        snapshot: () => ({ instances: {} }),
      });
      const propose = () => new Promise<{ status: number; body: any }>((resolve) => {
        const req: any = Object.assign(new EventEmitter(), { method: "POST", url: "/api/hub/member/agents/changes", headers: { "idempotency-key": randomUUID(), "content-type": "application/json" }, destroy: () => {} });
        let status = 0;
        const res: any = { destroyed: false, headersSent: false, once: () => {}, setHeader: () => {}, writeHead(code: number) { status = code; }, end(v: string) { resolve({ status, body: JSON.parse(v) }); } };
        expect(gate.handle(req, res, new URL(req.url, "http://localhost"), () => { throw new Error("the route must not run"); })).toBe(true);
        queueMicrotask(() => { req.emit("data", Buffer.from(JSON.stringify(batch(item("grant", grantInput))))); req.emit("end"); });
      });
      expect(await propose()).toEqual({ status: 403, body: { error: "admin_required" } });
      expect(preview).not.toHaveBeenCalled();
      expect(store.list("session-1")).toEqual([]);
      who.admin = true;
      expect(await propose()).toMatchObject({ status: 202, body: { result: "pending_confirmation" } });
      expect(preview).toHaveBeenCalledTimes(1);
      expect(store.list("session-1")).toHaveLength(1);
    } finally { store.close(); }
  });

  it("names team grants and extends on the pending summary as the Hub confirms them, and refuses a proposal it can't confirm (S-324)", async () => {
    const store = new SettingsConfirmationStore({ audit: vi.fn() });
    try {
      const { api: a } = api();
      const answer: { labels: (body: unknown) => Promise<HubOwnerLabels> } = { labels: async () => ({}) };
      const gate = new SettingsHttpConfirmation(store, {
        principal: () => ({ id: "session-1", label: "Firefox", source: "web_session", current: () => true, localAdmin: () => true, requester: { handle: "h1", label: "Firefox" } }),
        baseline: async () => ({ config: { instances: {} }, classic: {}, fingerprint: settingsFingerprint({ instances: {} }),
          hubOwnerChanges: (raw: unknown, labels?: HubOwnerLabels) => a.preview(raw, labels) } as never),
        hubOwnerLabels: (body: unknown) => answer.labels(body),
        snapshot: () => ({ instances: {} }),
      });
      const propose = (body: unknown) => new Promise<{ status: number; body: any }>((resolve) => {
        const req: any = Object.assign(new EventEmitter(), { method: "POST", url: "/api/hub/member/agents/changes", headers: { "idempotency-key": randomUUID(), "content-type": "application/json" }, destroy: () => {} });
        let status = 0;
        const res: any = { destroyed: false, headersSent: false, once: () => {}, setHeader: () => {}, writeHead(code: number) { status = code; }, end(v: string) { resolve({ status, body: JSON.parse(v) }); } };
        expect(gate.handle(req, res, new URL(req.url, "http://localhost"), () => { throw new Error("the route must not run"); })).toBe(true);
        queueMicrotask(() => { req.emit("data", Buffer.from(JSON.stringify(body))); req.emit("end"); });
      });
      const team = { ...item("grant", { exposureId: E, exposureRevision: 1, days: 7, subject: { kind: "team", teamId: G } }), label: "Platform" };
      answer.labels = async () => { throw new HubOwnerRefusal("conflict", false); };
      expect(await propose(batch(team))).toEqual({ status: 409, body: expect.objectContaining({ error: "conflict" }) });
      expect(store.list("session-1")).toEqual([]);
      answer.labels = async () => ({ [team.operationId]: "Platform" });
      expect(await propose(batch(team))).toMatchObject({ status: 202, body: { result: "pending_confirmation" } });
      expect(store.list("session-1")[0]!.summary).toEqual([`Allow the team "Platform" to ask "Atlas" for 7\u00a0days`, "These changes are made as this Fleet's Hub owner."]);
      // Prism #4894 (security): a group in a realm other than the paired owner's creates no pending change, and asks the Hub nothing.
      const paired = api(() => { throw new Error("no Hub call"); }, () => "corp").api;
      answer.labels = (body) => paired.labels(body);
      const before = store.list("session-1").length;
      const foreign = item("grant", { exposureId: E, exposureRevision: 1, days: 7, subject: { kind: "group", group: { realm: "elsewhere", objectId: G }, dn: "CN=Ops,DC=elsewhere" } });
      expect(await propose(batch(foreign))).toEqual({ status: 409, body: expect.objectContaining({ error: "conflict" }) });
      expect(store.list("session-1")).toHaveLength(before);
    } finally { store.close(); }
  });

  it("keeps the answered items on the pending record when the confirmation goes stale mid-way: the next item is not sent", async () => {
    const store = new SettingsConfirmationStore({ audit: vi.fn() });
    try {
      // The confirming administrator stops being current while the first item's answer is on its way.
      const confirmer = { on: true }, { api: a, calls } = api(op => { if (op === "grant") confirmer.on = false; return { grantId: G }; });
      const ctx = { webToken: "tok", webSessions: null, fleetConfig: { instances: {} }, logger: { warn: vi.fn() }, hubMemberOwner: () => a };
      const gate = new SettingsHttpConfirmation(store, {
        principal: () => ({ id: "session-1", label: "Firefox", source: "web_session", current: () => true, localAdmin: () => true, requester: { handle: "h1", label: "Firefox" } }),
        baseline: async () => ({ config: { instances: {} }, classic: {}, fingerprint: settingsFingerprint({ instances: {} }),
          hubOwnerChanges: (raw: unknown, labels?: HubOwnerLabels) => a.preview(raw, labels) } as never),
        hubOwnerLabels: async (raw: unknown) => ({ [(raw as typeof body).items[1]!.operationId]: "Ada Lovelace (ada)" }),
        snapshot: () => ({ instances: {} }),
      });
      const body = batch(item("grant", grantInput), { ...item("extend", { grantId: G, revision: 1, days: 3 }), exposureId: E });
      const proposed = await new Promise<{ status: number; body: any }>((resolve) => {
        const req: any = Object.assign(new EventEmitter(), { method: "POST", url: "/api/hub/member/agents/changes", headers: { "idempotency-key": randomUUID(), "content-type": "application/json" }, destroy: () => {} });
        let status = 0;
        const res: any = { destroyed: false, headersSent: false, once: () => {}, setHeader: () => {}, writeHead(code: number) { status = code; }, end(v: string) { resolve({ status, body: JSON.parse(v) }); } };
        expect(gate.handle(req, res, new URL(req.url, "http://localhost"), (r, s, u) => handleSettingsRequest(r, s, u, ctx as never))).toBe(true);
        queueMicrotask(() => { req.emit("data", Buffer.from(JSON.stringify(body))); req.emit("end"); });
      });
      expect(proposed).toMatchObject({ status: 202, body: { result: "pending_confirmation" } });
      const [pending] = store.list("session-1");
      const view = await store.decide(pending!.id, "confirm", { label: "Owner", current: () => confirmer.on });
      expect(calls.map(c => c.op)).toEqual(["grant"]);
      expect(view).toMatchObject({ state: "failed", outcome: { reason_code: "partially_applied", result: { ok: true, partial: true, items: [
        { ok: true, kind: "grant", operationId: body.items[0]!.operationId, value: { grantId: G } },
        { ok: false, kind: "extend", operationId: body.items[1]!.operationId, error: "stale", retryable: false },
      ] } } });
      // A later read of the record is the store's ordinary one: the requester's session sees it, another session does not.
      expect(store.get(pending!.id, "session-1")?.outcome?.result).toEqual(view.outcome!.result);
      expect(store.get(pending!.id, "session-2")).toBeNull();
    } finally { store.close(); }
  });
});
