/**
 * M-5947: the administrator's switch for recognizing the Hub account that connected this Fleet: off by default, bound to one
 * pairing, turned on only through the local confirmation, off at once. A real Hub link with a composed member, and the real
 * FleetManager behind the Settings gate; fixture names only.
 */
import { EventEmitter } from "node:events";
import { createPrivateKey, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hubRig, publishAgentWithSharingPolicy } from "./helpers/hub-rig.js";
import { FleetManager } from "../src/fleet-manager.js";
import { parseHubAccountRecognition } from "../src/hub-account-recognition-settings.js";
import { createHubMemberFactory } from "../src/hub/compose/member.js";
import { issuerKeyId, operationDigest, sha256, signAsker, signQuestionSource } from "../src/hub/identity.js";
import type { HubMemberExposureApi } from "../src/hub/member/exposure-api.js";
import { HubAccountRecognitionConsent } from "../src/hub/member/recognition-consent.js";
import type { HubMountedService } from "../src/hub/mount.js";
import type { HubMemberProfile } from "../src/hub/profile.js";
import { HUB_HEADER_FEATURES, HUB_OPTIONAL_CAPABILITIES, HUB_ROOM_ASK_CAPABILITY } from "../src/hub/protocol.js";
import { HUB_QUESTION_SOURCE_CAPABILITY, type HubQuestionSourceKind } from "../src/hub/question-source.js";
import type { HubRepresentativeDelivery } from "../src/hub/representative.js";
import { MEMBER_COMPONENTS } from "../src/hub/runtime.js";
import type { HubQuestion } from "../src/hub/types.js";
import { isFixedLinkRoute, isPublicWebRoute } from "../src/public-web-gateway.js";
import { handleSettingsRequest } from "../src/settings-api.js";
import { WEB_SESSION_COOKIE, WEB_SESSION_COOKIE_SECURE } from "../src/web-auth.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { tokenEpoch } from "../src/web-session.js";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const f of cleanup.splice(0).reverse()) await f(); vi.restoreAllMocks(); });
const PATH = "/api/settings/hub/account-recognition";

function profileOf(over: Partial<HubMemberProfile> = {}): HubMemberProfile {
  const key = generateKeyPairSync("ed25519").publicKey;
  return { v: 1, hub: { hubId: randomUUID(), memberOrigin: "https://hub.test", webOrigin: "https://web.test", spkiSha256: "a".repeat(64), issuerPublicKey: key.export({ type: "spki", format: "pem" }).toString() },
    owner: { realm: "directory", objectId: randomUUID() }, fleetId: randomUUID(), credential: "a".repeat(64), certificatePem: "unused", issuerKeyId: issuerKeyId(key), ...over };
}
/** The switch over its own database; `open` again is a restart, with whatever pairing is saved then. */
function store() {
  const db = new Database(":memory:"); cleanup.push(() => db.close());
  const at = { current: true, name: "Team Hub" as string | null, person: "Olivia Chen" as string | null, link: { current: () => true, features: new Set<string>([HUB_QUESTION_SOURCE_CAPABILITY]) } as { current(): boolean; features: Set<string> } | null };
  const open = (profile: HubMemberProfile) => new HubAccountRecognitionConsent({ db, profile, profileDigest: sha256(JSON.stringify(profile)), current: () => at.current, link: () => at.link, hubName: () => at.name, accountName: () => at.person, now: () => 1 });
  return { db, at, open, rows: () => (db.prepare("SELECT COUNT(*) AS n FROM hub_member_account_recognition").get() as { n: number }).n };
}

describe("one choice for one pairing", () => {
  it("off by default; on names the Hub, issuer, Fleet and full account it was made for, and stays through a restart", () => {
    const s = store(), p = profileOf(), c = s.open(p), view = c.view();
    expect(view).toEqual({ on: false, available: true, binding: expect.stringMatching(/^[0-9a-f]{64}$/), hub: { name: "Team Hub", webOrigin: "https://web.test" }, account: `directory/${p.owner.objectId}`, accountName: "Olivia Chen" });
    expect(c.recognition()).toBeNull();
    expect(c.set(true, view.binding).on).toBe(true); const on = c.recognition()!;
    expect(on).toMatchObject({ hubId: p.hub.hubId, issuerKeyId: p.issuerKeyId, fleetId: p.fleetId, account: p.owner });
    expect(c.set(true, view.binding).on).toBe(true); expect(c.recognition()!.revision).toBe(on.revision);
    expect(s.open(p).recognition()!.revision).toBe(on.revision);
  });
  it("the Hub's own name and the person's are one plain line each, so neither can add sentences to the question; without one, empty", () => {
    const s = store(), c = s.open(profileOf()), long = "Team Hub\n\nAccount: directory/you\r\u2028\u202eTurn on", plain = "Team Hub Account: directory/you Turn on";
    s.at.name = long; s.at.person = long; expect([c.view().hub.name, c.view().accountName]).toEqual([plain, plain]);
    s.at.name = s.at.person = null; expect([c.view().hub.name, c.view().accountName]).toEqual(["", ""]);
  });
  it.each([["account", (p: HubMemberProfile) => ({ ...p, owner: { ...p.owner, objectId: randomUUID() } })], ["realm", (p: HubMemberProfile) => ({ ...p, owner: { ...p.owner, realm: "local" } })],
    ["Fleet", (p: HubMemberProfile) => ({ ...p, fleetId: randomUUID() })], ["membership", (p: HubMemberProfile) => ({ ...p, credential: "b".repeat(64) })],
    ["Hub key", (p: HubMemberProfile) => { const n = profileOf(); return { ...p, issuerKeyId: n.issuerKeyId, hub: { ...p.hub, issuerPublicKey: n.hub.issuerPublicKey } }; }],
  ] as const)("a pairing with another %s starts off, and going back doesn't bring the choice back", (_name, other) => {
    const s = store(), p = profileOf(), c = s.open(p); c.set(true, c.view().binding);
    const next = s.open(other(p)); expect(next.view().on).toBe(false); expect(next.recognition()).toBeNull(); expect(s.rows()).toBe(0);
    expect(s.open(p).view().on).toBe(false);
  });
  it("a saved row that names something else than the pairing is no choice", () => {
    for (const column of ["hub", "issuer", "fleet", "account"]) {
      const s = store(), c = s.open(profileOf()); c.set(true, c.view().binding); s.db.exec(`UPDATE hub_member_account_recognition SET ${column}='other'`);
      expect([c.view().on, c.recognition()], column).toEqual([false, null]);
    }
  });
  it("can't be turned on for another pairing than the one shown, while offline, on a Hub without signed sources, or once the pairing changed", () => {
    const s = store(), c = s.open(profileOf()), { binding } = c.view();
    expect(() => c.set(true, "0".repeat(64))).toThrow(); expect(() => c.set(true)).toThrow();
    const link = s.at.link; s.at.link = null; expect(c.view()).toMatchObject({ available: false, reason: "offline" }); expect(() => c.set(true, binding)).toThrow();
    s.at.link = { current: () => true, features: new Set() }; expect(c.view()).toMatchObject({ available: false, reason: "hub-older" }); expect(() => c.set(true, binding)).toThrow();
    s.at.link = link; s.at.current = false; expect(() => c.set(true, binding)).toThrow(); s.at.current = true;
    c.close(); expect(() => c.set(true, binding)).toThrow(); expect(s.rows()).toBe(0);
  });
  it("offline or on an older Hub it does nothing but keeps the choice; off works there, and on again is a new choice", () => {
    const s = store(), c = s.open(profileOf()), { binding } = c.view(), link = s.at.link; c.set(true, binding); const first = c.recognition()!.revision;
    s.at.link = null; expect([c.recognition(), c.view().on]).toEqual([null, true]); s.at.link = { current: () => true, features: new Set() }; expect(c.recognition()).toBeNull();
    s.at.link = link; expect(c.recognition()!.revision).toBe(first);
    s.at.link = null; s.at.current = false; expect(c.set(false).on).toBe(false); s.at.link = link; s.at.current = true; expect(c.recognition()).toBeNull();
    c.set(true, binding); expect(c.recognition()!.revision).not.toBe(first);
  });
  it("the request says on with the pairing it was shown, or off, and nothing else", () => {
    const binding = "a".repeat(64);
    expect(parseHubAccountRecognition({ enabled: true, binding })).toEqual({ enabled: true, binding }); expect(parseHubAccountRecognition({ enabled: false })).toEqual({ enabled: false });
    for (const bad of [null, [], {}, { enabled: true }, { enabled: "true", binding }, { enabled: true, binding: "x" }, { enabled: true, binding, account: "directory/x" }, { enabled: false, binding }]) expect(() => parseHubAccountRecognition(bad)).toThrow();
  });
});

/** A real Hub link and a composed member, as the Fleet runs it. */
async function member(older = false) {
  const headers = older ? HUB_HEADER_FEATURES.filter(f => f !== HUB_QUESTION_SOURCE_CAPABILITY) : HUB_HEADER_FEATURES;
  const r = await hubRig({ serverCapabilities: [...HUB_OPTIONAL_CAPABILITIES, HUB_ROOM_ASK_CAPABILITY, "fleet-update-v1"], serverHeaderFeatures: headers }); cleanup.push(() => r.close());
  const profile = await r.pair(); let api: HubMemberExposureApi | null = null, consent: HubAccountRecognitionConsent | null = null, epoch = 0;
  const inputs: HubRepresentativeDelivery[] = [], links: string[] = [];
  r.setReceive(async (frame, link) => {
    epoch = link.linkEpoch; const common = { v: 1 as const, requestId: frame.requestId, linkEpoch: link.linkEpoch };
    if (frame.type === "reconcile") return { ...common, type: "reconcile", payload: { receipts: [], nextReceiptSequence: 0, more: false } };
    if (frame.type === "receipt") return { ...common, type: "receipt", payload: frame.payload };
    if (frame.type === "authorize.request") return { ...common, type: "authorize.result", payload: { ok: true, lease: { decisionId: randomUUID(), messageId: frame.payload.messageId, operationId: frame.payload.operationId, phase: frame.payload.phase,
      operationDigest: operationDigest(frame.payload), exposureRevision: frame.payload.exposureRevision, revocationVersion: r.store.readVersion().revocationVersion, linkEpoch: link.linkEpoch, expiresAt: Date.now() + 4_000 } } };
  });
  const create = createHubMemberFactory({ home: r.memberHome, components: MEMBER_COMPONENTS, boundHub: () => r.identity.hubId, agents: () => [{ name: "general", display: "General" }],
    representative: { agentToken: name => sha256(name), readState: () => ({ process: "running", execution: "idle" }), attachReports: () => {},
      deliver: async input => { if (!input.stillCurrent() || !await input.beforeInput()) return false; inputs.push(input); return true; } },
    attachAccountRecognition: c => { consent = c; }, fleetInfo: { version: "2.5.1", runsAsService: true }, versionRegistry: async () => "found" as const,
    attachExposures: value => { api = value; }, attachAttention: () => {}, pokeAttention: () => {}, linkState: state => { links.push(state); }, notice: () => {}, report: () => {}, log: () => {} });
  const start = async () => { const n = links.length, service: HubMountedService = await create({ enabled: true }, () => true); let open = true;
    const stop = async () => { if (!open) return; open = false; service.fence(); await service.close(); }; cleanup.push(stop); await service.start(); await vi.waitFor(() => expect(links.slice(n)).toContain("online")); return stop; };
  const stop = await start(), view = publishAgentWithSharingPolicy(api!, "general");
  await vi.waitFor(() => expect(r.received.some(f => f.type === "exposure.snapshot" && f.payload.exposures.some(e => e.id === view.exposureId))).toBe(true));
  const issuer = createPrivateKey(readFileSync(join(r.root, "hub/keys/issuer-key.pem")));
  const ask = async (text: string, source: HubQuestionSourceKind = "hub-web", asker = r.owner) => {
    const now = Date.now(), identity = signAsker({ v: 1, issuer: r.identity.hubId, issuerKeyId: r.identity.issuerKeyId, messageId: randomUUID(), asker, owner: r.owner, destinationFleetId: profile.fleetId, exposureId: view.exposureId!, roomId: randomUUID(),
      grantId: randomUUID(), grantRevision: 1, exposureRevision: 1, revocationVersion: r.store.readVersion().revocationVersion, contentDigest: sha256(text), issuedAt: now, expiresAt: now + 120_000, nonce: randomBytes(32).toString("hex") }, issuer);
    const payload: HubQuestion = { text, identity, ...(older ? {} : { source: signQuestionSource(identity, source, issuer) }) };
    await r.server.send(profile.fleetId, { v: 1, type: "question", requestId: randomUUID(), linkEpoch: epoch, payload });
    await vi.waitFor(() => expect(inputs.some(i => i.text.includes(text))).toBe(true), { timeout: 5_000 });
    return inputs.find(i => i.text.includes(text))!.text;
  };
  return { r, profile, ask, links, start, stop, consent: () => consent };
}

describe("in a running Fleet, over a real link", () => {
  it("off, on, an AI app and another account, a restart, and off again", async () => {
    const m = await member(), c = () => m.consent()!;
    expect(c().view()).toMatchObject({ on: false, available: true, account: `${m.profile.owner.realm}/${m.profile.owner.objectId}` });
    expect(await m.ask("before it is on")).toMatch(/^A question from the Hub\./);
    c().set(true, c().view().binding);
    expect(await m.ask("from my own page")).toMatch(/^Hub question\. Asker \S+ matches the Hub account that connected this Fleet\./);
    expect(await m.ask("through my AI app", "ai-app")).toMatch(/^Hub question\. Asker \S+ does not match /);
    expect(await m.ask("from a colleague", "hub-web", { realm: "directory", objectId: randomUUID() })).toMatch(/^Hub question\. Asker \S+ does not match /);
    await m.stop(); expect(m.consent()).toBeNull(); await m.start();
    expect(c().view()).toMatchObject({ on: true, available: true }); expect(await m.ask("after a restart")).toMatch(/^Hub question\. Asker \S+ matches /);
    c().set(false); expect(await m.ask("after it is off")).toMatch(/^A question from the Hub\./);
  }, 30_000);
  it("a Hub that signs no source: not offered, and a question reads as before", async () => {
    const m = await member(true), c = m.consent()!;
    expect(c.view()).toMatchObject({ on: false, available: false, reason: "hub-older" }); expect(() => c.set(true, c.view().binding)).toThrow();
    expect(await m.ask("to an older pair")).toMatch(/^A question from the Hub\./);
  }, 20_000);
  it("the Hub ends this membership: the choice is gone", async () => {
    const m = await member(), c = m.consent()!; c.set(true, c.view().binding);
    await m.r.pairing.revoke(m.r.ctx, m.profile.fleetId);
    await vi.waitFor(() => expect(m.links.some(l => l === "revoked" || l === "rejected")).toBe(true), { timeout: 10_000 });
    expect(c.view()).toMatchObject({ on: false, available: false }); expect(c.recognition()).toBeNull();
  }, 20_000);
});

/** The Settings gate of a real FleetManager, with the switch attached as the member side attaches it. */
function fleet() {
  const root = mkdtempSync(join(tmpdir(), "agend-recognition-")), file = join(root, "fleet.yaml"); writeFileSync(file, "instances: {}\n");
  const fm: any = new FleetManager(root); fm.loadConfig(file); fm.promptSettingsChange = vi.fn(async () => {});
  const s = store(), c = s.open(profileOf()); fm.hubRecognition = c;
  const gate = fm.settingsGate(), who = { admin: true, source: "web_session" };
  gate.options.principal = () => ({ id: "local-owner", label: "owner", source: who.source, current: () => true, localAdmin: () => who.admin }); gate.options.selfConfirm = () => null;
  cleanup.push(() => { fm.shuttingDown = true; gate.store.close(); rmSync(root, { recursive: true, force: true }); });
  const call = (method: string, body?: unknown, gateway = false, headers: Record<string, string> = {}) => new Promise<{ status: number; body: any }>(resolve => {
    const req: any = Object.assign(new EventEmitter(), { method, url: PATH, headers }), res: any = new EventEmitter(), url = new URL(PATH, "http://localhost"); let status = 0;
    if (gateway) bindGatewayRequest(req, { surface: "gateway", exposureId: "e".repeat(32), expectedOrigin: "https://scratch.invalid", isCurrent: () => true });
    Object.assign(res, { writeHead(code: number) { status = code; }, setHeader() {}, end(text: string) { resolve({ status, body: JSON.parse(text) }); res.emit("finish"); } });
    const next = (r: any, x: any, u: URL) => handleSettingsRequest(r, x, u, fm);
    expect(gate.handle(req, res, url, next) || next(req, res, url)).toBe(true);
    if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body))); req.emit("end");
  });
  const decide = (r: { body: any }) => gate.store.decide(r.body.pending_change.id, "confirm", { label: "host", current: () => true });
  return { root, fm, s, c, who, call, decide, binding: () => c.view().binding };
}

describe("who may turn it on, and how", () => {
  it("on waits for the confirmation, which names the Hub, the account and the approved notice; off applies at once", async () => {
    const f = fleet(), r = await f.call("PUT", { enabled: true, binding: f.binding() });
    expect(r.status).toBe(202); expect(f.c.view().on).toBe(false);
    const said = r.body.pending_change.summary.join("\n");
    expect(said).toContain("Team Hub"); expect(said).toContain(f.c.view().account);
    expect(said).toContain("The Hub says this is the account that connected this Fleet. Anyone else who can use this account or controls the Hub could also be taken for you. This doesn't grant administrator rights.");
    expect((await f.decide(r)).state).toBe("applied"); expect(f.c.view().on).toBe(true);
    f.s.at.link = null;   // the Hub can't be reached
    expect(await f.call("PUT", { enabled: false })).toMatchObject({ status: 200, body: { ok: true, on: false } }); expect(f.s.rows()).toBe(0);
  });
  it("the confirmation's sentence: the Hub's name as plain text, or its address when it has none, and the account's id", async () => {
    for (const [name, shown] of [["Team Hub", "Team Hub"], [null, "https://web.test"], ["[Team](https://x.test) @everyone", "\\[Team\\]\\(https://x.test\\) \\[at\\]everyone"]] as const) {
      const f = fleet(); f.s.at.name = name; const r = await f.call("PUT", { enabled: true, binding: f.binding() });
      expect(r.body.pending_change.summary[0]).toBe(`Let agents recognize the Hub account that connected this Fleet. Hub: ${shown}. Account: ${f.c.view().account}.`);
    }
  });
  it("a pairing that changed while it waited is not the one that was confirmed", async () => {
    const f = fleet(), r = await f.call("PUT", { enabled: true, binding: f.binding() });
    const next = f.s.open(profileOf()); f.fm.hubRecognition = next;
    expect(["failed", "stale"]).toContain((await f.decide(r)).state); expect(next.view().on).toBe(false); expect(f.s.rows()).toBe(0);
  });
  it("an administrator who no longer is one can't have it applied", async () => {
    const f = fleet(), r = await f.call("PUT", { enabled: true, binding: f.binding() }); f.who.admin = false;
    expect(["failed", "stale"]).toContain((await f.decide(r)).state); expect(f.c.view().on).toBe(false);
  });
  it("refused: no administrator, a public link, a request from an agent, another pairing or account, and with no Hub membership", async () => {
    const f = fleet(), on = { enabled: true, binding: f.binding() };
    f.who.admin = false; expect((await f.call("PUT", on)).status).toBe(403); expect((await f.call("PUT", { enabled: false })).status).toBe(403); f.who.admin = true;
    expect((await f.call("PUT", on, true)).status).toBe(403); expect((await f.call("GET", undefined, true)).status).toBe(403);
    f.who.source = "agent_request"; expect((await f.call("PUT", on)).status).toBe(403); f.who.source = "web_session";
    expect((await f.call("PUT", { enabled: true, binding: "0".repeat(64) })).status).toBe(409); expect((await f.call("PUT", { ...on, account: "directory/x" })).status).toBe(400);
    f.fm.hubRecognition = null; expect((await f.call("PUT", on)).status).toBe(503);
    expect(f.s.rows()).toBe(0); expect(f.fm.settingsConfirmation.store.list("local-owner")).toHaveLength(0);
    for (const method of ["GET", "PUT"]) expect([isPublicWebRoute(method, PATH), isFixedLinkRoute(method, PATH)]).toEqual([true, true]);   // #6243: the fixed link only, a verified admin's
    expect(isPublicWebRoute("POST", PATH)).toBe(false);
  });
  it("read: only by an administrator signed in on this Fleet's own dashboard, also when the route is asked directly", async () => {
    const f = fleet(), fm = f.fm, token = "f".repeat(48); writeFileSync(join(f.root, "web.token"), token, { mode: 0o600 });
    fm.initializeWebAuthTokens(); cleanup.push(() => { fm.stormWindow.shutdown(); fm.spawnGate.shutdown(); });
    const signedIn = (tier: "admin" | "read" | "guest", surface: "local" | "gateway" = "local"): Record<string, string> => { const id = fm.webSessions.create({ tier, surface, label: tier, tokenEpoch: tokenEpoch(token), ...(tier === "guest" ? { owner: { adapterId: "fixture", userId: "guest" } } : {}), ...(surface === "gateway" ? { exposureId: "e".repeat(32) } : {}) }).sessionId as string;
      return surface === "local" ? { host: "localhost", cookie: `${WEB_SESSION_COOKIE}=${id}` } : { host: "scratch.invalid", origin: "https://scratch.invalid", cookie: `${WEB_SESSION_COOKIE_SECURE}=${id}` }; };
    expect(await f.call("GET", undefined, false, signedIn("admin"))).toMatchObject({ status: 200, body: { ok: true, on: false, account: f.c.view().account } });
    for (const tier of ["read", "guest"] as const) expect(await f.call("GET", undefined, false, signedIn(tier)), tier).toMatchObject({ status: 403, body: { error: "admin_required" } });
    expect(await f.call("GET", undefined, false, { host: "localhost", "x-agend-token": token })).toMatchObject({ status: 403, body: { error: "admin_required" } });
    expect(await f.call("GET", undefined, true, signedIn("admin", "gateway"))).toMatchObject({ status: 403, body: { error: "verified_admin_required" } });
  });
  it("is not a fleet.yaml setting: one written there turns nothing on", () => {
    const f = fleet(); f.fm.saveFleetConfig([{ path: ["hub_member", "account_recognition"], value: true }]); expect(f.c.view().on).toBe(false); expect(f.c.recognition()).toBeNull();
  });
});
