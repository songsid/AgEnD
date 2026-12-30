/** Sealed initializer → actual S5 factory → verified HTTPS and real S3/control/SQLite. Directory people/facts are inert. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { request } from "node:https";
import { createServer as createNetServer } from "node:net";
import { chmodSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import yaml from "js-yaml";
import { createHubInitializer } from "../src/hub/init/initializer.js";
import { hubIdentityProvider } from "../src/hub/init/identity.js";
import { hubTxDatabase } from "../src/hub/db.js";
import { createHubServerFactory, type HubHttpDeps } from "../src/hub/compose/server.js";
import * as factoryModule from "../src/hub/compose/server.js";
import * as entry from "../src/hub/http/compose.js";
import * as groupAuthorization from "../src/hub/group-policy/authorization.js";
import { hubComposePorts } from "./helpers/hub-compose-ports.js";
import { ADMIN, makeTestCerts } from "./support/hub-init-fixtures.js";
import type { DirectoryPerson, HubDirectory } from "../src/hub/directory/types.js";
import type { PolicyGroupFacts } from "../src/hub/directory/groups.js";
import { HUB_ELIGIBILITY_REFRESH_MS } from "../src/hub/eligibility-refresh.js";
import type { HubGroupPolicy } from "../src/hub/group-policy/model.js";
import type { HubLinkContext } from "../src/hub/server.js";
import { HubServer } from "../src/hub/server.js";
import { HubPreviousAccess } from "../src/hub/sharing-previous-access.js";
import { HubProtocolError } from "../src/hub/validation.js";
import type { HubCore } from "../src/hub/http/core.js";
import type { HubAgentCatalogs } from "../src/hub/agent-catalog.js";
import type { HubRequestContext } from "../src/hub/types.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { try { for (const close of cleanups.splice(0).reverse()) await close(); } finally { vi.restoreAllMocks(); } });
function gate<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
async function rig(supported = true, roles = false, time: { now?: () => number; log?: (level: string, message: string, meta?: Record<string, unknown>) => void } = {}) {
  const home = mkdtempSync(join(tmpdir(), "agend-group-composition-")), certs = makeTestCerts(); chmodSync(home, 0o700);
  let service: Awaited<ReturnType<ReturnType<typeof createHubServerFactory>>> | undefined, db: Database.Database | undefined;
  let ports: Awaited<ReturnType<typeof hubComposePorts>> | undefined;
  cleanups.push(async () => {
    const errors: unknown[] = [];
    for (const dispose of [() => { db?.close(); }, async () => { await service?.close(); }, async () => { await ports?.close(); },
      () => rmSync(home, { recursive: true, force: true }), () => rmSync(certs.dir, { recursive: true, force: true })]) {
      try { await dispose(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, "Group fixture cleanup failed");
  });
  ports = await hubComposePorts();
  const { memberPort, webPort } = ports;
  const origin = `https://hub.example.test:${webPort}`, group = randomUUID(), outsider = randomUUID();
  const colleague: DirectoryPerson = { key: { realm: "corp", objectId: randomUUID() }, login: "morgan", displayName: "Morgan Example", dn: "CN=Morgan,DC=example,DC=test", groups: [] };
  const people = [ADMIN, colleague]; let known = true, adminEligible = true, live = true;
  const eligible: HubDirectory["checkEligibility"] = async key => {
    const person = people.find(p => p.key.objectId === key.objectId && p.key.realm === key.realm);
    return person && (person !== ADMIN || adminEligible) ? { eligible: true, person } : { eligible: false, reason: "disabled" };
  };
  let eligibilityAnswer: HubDirectory["checkEligibility"] | undefined;
  const read = vi.fn(async (person: DirectoryPerson["key"]): Promise<PolicyGroupFacts> => known
    ? { kind: "complete", person, groups: [person.objectId === ADMIN.key.objectId ? group : outsider], observedAt: Date.now() } : { kind: "unknown" });
  const directory: HubDirectory = { realm: "corp", ...(supported ? { groupPolicy: "ad-direct-guid" as const, readPolicyGroups: read,
    resolvePolicyGroup: async dn => ({ ok: true as const, group: { key: { realm: "corp", objectId: group }, dn } }) } : {}),
    async signIn(login, password) { const person = people.find(p => p.login === login); return person && password === `test-${login}`
      ? { ok: true, person } : { ok: false, reason: "invalid-credentials" }; },
    async checkEligibility(key) { return (eligibilityAnswer ?? eligible)(key); }, close: async () => {} };
  const plan = { name: "Example groups Hub", webOrigin: origin, memberOrigin: `https://hub.example.test:${memberPort}`,
    webListen: { host: "127.0.0.1", port: webPort }, memberListen: { host: "127.0.0.1", port: memberPort },
    webTls: { certFile: certs.cert, keyFile: certs.key }, directory: { realm: "corp", url: "ldaps://directory.example.test:636",
      profile: "ad" as const, baseDn: "DC=example,DC=test", bindDn: "CN=Reader,DC=example,DC=test" },
    bindPasswordRef: "file:hub/secrets/directory-bind", administrator: ADMIN.key, retention: { contentDays: 7, eventDays: 30 }, coexistence: "dedicated" as const };
  const initializer = createHubInitializer({ home, identity: hubIdentityProvider(), probe: { pidAlive: () => false } });
  const confirmation = await initializer.prepareConfirmation(plan, { bindPassword: "test-bind-not-an-account" }); await initializer.commit(plan, confirmation.reference);
  const cfg = (yaml.load(readFileSync(join(home, "fleet.yaml"), "utf8")) as { hub: Record<string, unknown> }).hub;
  let deps!: HubHttpDeps, http!: ReturnType<typeof entry.createHubHttp>; const marks = vi.fn(() => vi.fn());
  const create = createHubServerFactory({ home, components: { http: async () => ({ ...(roles?{roleSettingsV1:true as const}:{}), migrations: entry.migrations, createHubHttp(value) {
    deps = value; http = entry.createHubHttp(value, hubTxDatabase); return http;
  } }) }, createDirectory: () => directory, report: () => {}, log: time.log ?? (() => {}), ...(time.now ? { now: time.now } : {}), groupPermissionsReady: marks });
  service = await create(cfg, () => live); await service.start(); db = new Database(join(home, "hub/hub.sqlite"));
  type Browser = { cookie: string; csrf: string };
  const call = (browser: Browser | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any; cookie: string }> => new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: webPort, path, servername: "hub.example.test", ca: readFileSync(certs.caCert), method, agent: false,
      headers: { Origin: origin, ...(browser ? { Cookie: browser.cookie, "X-AgEnD-Hub-CSRF": browser.csrf } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers } }, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", value => { text += value; }); res.on("end", () => {
        let json: unknown; try { json = JSON.parse(text); } catch { json = text; }
        resolve({ status: res.statusCode!, json, cookie: (res.headers["set-cookie"]?.[0] ?? "").split(";")[0]! });
      });
    }); req.on("error", reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const signIn = async (login = ADMIN.login) => { const answer = await call(null, "POST", "/hub/v1/session", { login, password: `test-${login}` });
    expect(answer.status).toBe(200); return { cookie: answer.cookie, csrf: answer.json.csrf as string, view: answer.json }; };
  const admin = await signIn(), path = "/hub/v1/admin/group-policy";
  const readPolicy = async () => (await call(admin, "GET", path)).json.policy as HubGroupPolicy;
  const proposal = async (): Promise<HubGroupPolicy> => ({ ...await readPolicy(), state: "enabled", groups: [{ group: { realm: "corp", objectId: group },
    dn: "CN=Hub Members,DC=example,DC=test", allow: ["ask_agents", "publish_agents", "pair_fleet"], maxFleets: 2 }] });
  const save = async (policy: HubGroupPolicy) => { const preview = await call(admin, "POST", `${path}/preview`, { policy }); expect(preview.status).toBe(200);
    const applied = await call(admin, "PUT", path, { policy, previewDigest: preview.json.previewDigest }); expect(applied.status).toBe(200); return preview.json; };
  const auditCount = () => (db!.prepare("SELECT COUNT(*) n FROM hub_audit").get() as { n: number }).n;
  return { home, cfg, db, directory, read, group, outsider, colleague, deps, http, service, marks, admin, path, call, signIn, readPolicy, proposal, save, auditCount,
    eligible, setEligibility: (answer: typeof eligibilityAnswer) => { eligibilityAnswer = answer; },
    /** M-4150: the Hub holds no directory answer for this person (as after a settings save): their next check reads it. */
    forget: (key: DirectoryPerson["key"]) => { db!.prepare("UPDATE hub_people SET status='unknown' WHERE person=?").run(`${key.realm}/${key.objectId}`); },
    unknown: () => { known = false; }, known: () => { known = true; }, disableAdmin: () => { adminEligible = false; }, fence: () => { live = false; } };
}

async function manualAttempt(r: Awaited<ReturnType<typeof rig>>) {
  const browser = await r.signIn(r.colleague.login);
  const offer = await r.call(r.admin, "POST", "/hub/v1/admin/pairings", { login: r.colleague.login }); expect(offer.status).toBe(200);
  const pending = r.deps.pairing.pair({ code: offer.json.code });
  expect((await r.call(browser, "POST", `/hub/v1/pairings/${pending.pairingId}/confirm`, { fingerprint: pending.fingerprint })).status).toBe(200);
  return { browser, pending, resource: { kind: "fleet" as const, id: pending.fleetId, revision: 1, owner: r.colleague.key },
    approve: () => r.call(r.admin, "POST", `/hub/v1/admin/pairings/${pending.pairingId}/approve`, { fingerprint: pending.fingerprint }),
    claim: () => r.deps.pairing.claim({ pairingId: pending.pairingId, fleetId: pending.fleetId, claimSecret: pending.claimSecret }) };
}

describe("the complete group control on the actual Hub HTTPS factory", () => {
  it("M3923 the composed group version callback selects the checked scalar reader", async () => {
    const create = groupAuthorization.createHubGroupAuthorization;
    let version: (() => number) | undefined;
    vi.spyOn(groupAuthorization, "createHubGroupAuthorization").mockImplementation(options => {
      version = options.version; return create(options);
    });
    const r = await rig(true, true), expected = r.deps.store.readVersion().revocationVersion;
    expect(typeof version).toBe("function");
    const full = vi.spyOn(r.deps.store, "read"), scalar = vi.spyOn(r.deps.store, "readVersion");
    try {
      expect(version!()).toBe(expected);
      expect(scalar).toHaveBeenCalledTimes(1); expect(full).not.toHaveBeenCalled();
    } finally { full.mockRestore(); scalar.mockRestore(); }
  });
  it("M-5955: the clock was an hour ahead and is set right: sign-ins are refused and the log says why once; once it reaches that time again, they work without a restart", async () => {
    let offset = 0; const lines: Array<{ level: string; message: string; meta?: Record<string, unknown> }> = [];
    const r = await rig(true, true, { now: () => Date.now() + offset, log: (level, message, meta) => { lines.push({ level, message, meta }); } });
    const signIn = () => r.call(null, "POST", "/hub/v1/session", { login: r.colleague.login, password: `test-${r.colleague.login}` });
    expect((await signIn()).status).toBe(200); offset = 3_600_000; expect((await signIn()).status).toBe(200);
    offset = 0; const refused = [await signIn(), await signIn(), await signIn()].map(answer => answer.status);
    expect(refused.every(status => status >= 500), String(refused)).toBe(true);
    const told = lines.filter(line => line.message.includes("clock moved back")); expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ level: "warn", meta: { clock: expect.any(String), until: expect.any(String) } });
    expect(told[0]!.message).toContain(`refused until it reaches ${String(told[0]!.meta!.until)} again`);
    expect(Date.parse(String(told[0]!.meta!.until)) - Date.parse(String(told[0]!.meta!.clock))).toBeGreaterThan(3_590_000);
    offset = 3_600_000; expect((await signIn()).status).toBe(200);
  });
  it("holds both group fixture sockets until real TLS startup and releases them on service close", async () => {
    const factory = factoryModule.createHubServerFactory;
    const competitors: ReturnType<typeof createNetServer>[] = [], ports: number[] = [], results: string[] = [];
    vi.spyOn(factoryModule, "createHubServerFactory").mockImplementation(options => {
      const mount = factory(options);
      return Object.assign(async (...args: Parameters<typeof mount>) => {
        const service = await mount(...args), start = service.start.bind(service);
        service.start = async () => {
          for (const listener of [args[0].memberListen, args[0].webListen] as { port: number }[]) {
            const competitor = createNetServer(); competitors.push(competitor); ports.push(listener.port);
            results.push(await new Promise<string>(resolve => {
              competitor.once("error", error => resolve((error as NodeJS.ErrnoException).code ?? "unknown"));
              competitor.listen(listener.port, "127.0.0.1", () => resolve("bound"));
            }));
          }
          expect(results).toEqual(["EADDRINUSE", "EADDRINUSE"]);
          await start();
        };
        return service;
      }, { drain: mount.drain });
    });
    try {
      const r = await rig();
      expect(new Set(ports).size).toBe(2);
      expect((await r.readPolicy()).state).toBe("never-enabled");
      await r.service!.close();
      for (const port of ports) {
        const probe = createNetServer();
        try { await new Promise<void>((resolve, reject) => { probe.once("error", reject); probe.listen(port, "127.0.0.1", resolve); }); }
        finally { if (probe.listening) await new Promise<void>(resolve => probe.close(() => resolve())); }
      }
    } finally {
      for (const competitor of competitors) if (competitor.listening) await new Promise<void>(resolve => competitor.close(() => resolve()));
    }
  });
  it("starts off, exposes only the configured admin's editor, and keeps eligible no-action sign-in open", async () => {
    const refreshed = vi.spyOn(HubServer.prototype, "refreshAuthorization");
    const r = await rig(), other = await r.signIn(r.colleague.login);
    expect(r.admin.view.features).toContain("group-policy-v1"); expect(r.marks).toHaveBeenCalledOnce();
    expect((await r.readPolicy()).state).toBe("never-enabled"); expect(r.read).not.toHaveBeenCalled();
    expect((await r.call(other, "GET", r.path)).status).toBe(403); expect((await r.call(null, "GET", r.path)).status).toBe(401);
    expect((await r.call(r.admin, "GET", "/hub/v1/me/welcome")).json.mode).toBe("legacy");
    const resolve = await r.call(r.admin, "POST", `${r.path}/resolve`, { dn: "CN=Hub Members,DC=example,DC=test" });
    expect(resolve.json).toMatchObject({ ok: true, objectId: r.group });
    await r.save(await r.proposal());
    expect(refreshed).toHaveBeenCalledOnce();
    const before = r.auditCount(), welcome = await r.call(other, "GET", "/hub/v1/me/welcome");
    expect(welcome.json).toMatchObject({ mode: "enabled", chat: { state: "deny" }, publish: { state: "deny" }, connect: { state: "deny" } });
    expect(JSON.stringify(welcome.json)).not.toContain(r.group); expect(r.auditCount()).toBe(before);
    expect((await r.call(other, "GET", "/hub/v1/session")).json.signedIn).toBe(true);
  });
  it("refuses missing CSRF, foreign origin and another session's sealed preview", async () => {
    const r = await rig(), policy = await r.proposal();
    expect((await r.call(r.admin, "POST", `${r.path}/preview`, { policy }, { "X-AgEnD-Hub-CSRF": "wrong" })).status).toBe(403);
    expect((await r.call(r.admin, "POST", `${r.path}/preview`, { policy }, { Origin: "https://other.example.test" })).status).toBe(403);
    const preview = await r.call(r.admin, "POST", `${r.path}/preview`, { policy }), second = await r.signIn();
    expect((await r.call(second, "PUT", r.path, { policy, previewDigest: preview.json.previewDigest })).status).toBe(409);
    expect((await r.readPolicy()).state).toBe("never-enabled");
  });
  it("commits stable HELD impact, but refuses changed facts and a signed-out held request", async () => {
    const r = await rig(), policy = await r.proposal(); r.unknown();
    const preview = await r.call(r.admin, "POST", `${r.path}/preview`, { policy }); expect(preview.json.impact.held).toHaveLength(1);
    r.known(); expect((await r.call(r.admin, "PUT", r.path, { policy, previewDigest: preview.json.previewDigest })).status).toBe(409);
    r.unknown(); const held = await r.save(policy); expect(held.impact.held).toHaveLength(1);
    expect(r.db!.prepare("SELECT * FROM hub_group_resources").all()).toEqual([]);
    const next = { ...await r.readPolicy(), groups: [] }, entered = gate<DirectoryPerson["key"]>(), release = gate<PolicyGroupFacts>();
    r.read.mockImplementationOnce(person => { entered.resolve(person); return release.promise; });
    const pending = r.call(r.admin, "POST", `${r.path}/preview`, { policy: next }); await entered.promise;
    expect((await r.call(r.admin, "DELETE", "/hub/v1/session")).status).toBe(200); release.resolve({ kind: "unknown" });
    expect((await pending).status).not.toBe(200); expect(r.deps.store.read().revocationVersion).toBe(1);
  });
  it("uses the actual pairing and publication gates after HTTP enable, and resumes only the exact paused revision", async () => {
    const r = await rig(), ctx = { requestId: randomUUID(), isCurrent: () => true,
      current: async () => ({ kind: "directory" as const, person: ADMIN.key, sessionId: "test-local-authority" }), requirePerson: async () => ADMIN.key,
      isIdentityCurrent: (who: DirectoryPerson["key"], session: string) => who.realm === ADMIN.key.realm && who.objectId === ADMIN.key.objectId && session === "test-local-authority",
      requireAdmin: async () => ({ kind: "directory" as const, person: ADMIN.key, sessionId: "test-local-authority" }) };
    const offer = await r.deps.pairing.create(ctx, ADMIN.key), pending = r.deps.pairing.pair({ code: offer.code });
    await r.deps.pairing.confirmOwner(ctx, pending.pairingId, pending.fingerprint); await r.deps.pairing.approve(ctx, pending.pairingId, pending.fingerprint);
    await r.deps.pairing.claim({ pairingId: pending.pairingId, fleetId: pending.fleetId, claimSecret: pending.claimSecret });
    const preview = await r.save(await r.proposal()); expect(preview.impact.grandfathered).toHaveLength(1);
    expect(r.db!.prepare("SELECT source,state FROM hub_group_resources").all()).toEqual([{ source: "manual", state: "active" }]);
    const exposure = { id: randomUUID(), fleetId: pending.fleetId, owner: ADMIN.key, displayName: "Example helper", revision: 1,
      state: "published" as const, dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
    const link: HubLinkContext = { fleetId: pending.fleetId, owner: ADMIN.key, linkEpoch: 1, features: new Set(), current: () => true };
    await r.http.receive({ v: 1, type: "exposure.snapshot", requestId: randomUUID(), linkEpoch: 1, payload: { revision: 1, exposures: [exposure] } }, link);
    expect(r.deps.groups!.resourceState({ kind: "exposure", id: exposure.id, revision: 1, owner: ADMIN.key })).toMatchObject({ source: "group", state: "active" });
    const denied = { ...await r.readPolicy(), denies: [{ person: ADMIN.key, deny: ["publish_agents" as const] }] }; await r.save(denied);
    let view = (await r.call(r.admin, "GET", r.path)).json; expect(view.paused).toHaveLength(1);
    const row = view.paused[0]; expect(row.resource.id).toBe(exposure.id);
    await r.save({ ...await r.readPolicy(), denies: [] }); view = (await r.call(r.admin, "GET", r.path)).json; expect(view.paused).toHaveLength(1);
    const resume = { resource: row.resource, expectedPolicyRevision: view.policy.revision, expectedLifecycleRevision: row.lifecycleRevision };
    expect((await r.call(r.admin, "POST", `${r.path}/resources/resume`, { ...resume, expectedLifecycleRevision: 1 })).status).toBe(409);
    expect((await r.call(r.admin, "POST", `${r.path}/resources/resume`, resume)).json).toMatchObject({ ok: true, state: "active" });
    expect((await r.call(r.admin, "GET", r.path)).json.paused).toEqual([]);
    await r.save({ ...await r.readPolicy(), denies: [{ person: ADMIN.key, deny: ["pair_fleet"] }] });
    expect((await r.call(r.admin, "GET", "/hub/v1/me/welcome")).json.connect.fleets).toEqual([{ id: pending.fleetId, generation: 1, label: null, status: "suspended" }]);
  });
  it.each(["none", "unknown"])("preserves explicit admin-approved manual pairing with %s self-service membership", async mode => {
    const r = await rig(); await r.save(await r.proposal());
    const browser = await r.signIn(r.colleague.login), owner = r.colleague.key;
    r.read.mockClear(); if (mode === "unknown") r.unknown();
    const offer = await r.call(r.admin, "POST", "/hub/v1/admin/pairings", { login: r.colleague.login });
    expect(offer.status).toBe(200);
    const pending = r.deps.pairing.pair({ code: offer.json.code });
    expect((await r.call(browser, "POST", `/hub/v1/pairings/${pending.pairingId}/confirm`, { fingerprint: pending.fingerprint })).status).toBe(200);
    expect((await r.call(r.admin, "POST", `/hub/v1/admin/pairings/${pending.pairingId}/approve`, { fingerprint: pending.fingerprint })).status).toBe(200);
    const claiming = r.deps.pairing.claim({ pairingId: pending.pairingId, fleetId: pending.fleetId, claimSecret: pending.claimSecret });
    await expect(claiming).resolves.toMatchObject({ status: "approved" }); const result = await claiming;
    expect(result.status).toBe("approved");
    if (result.status !== "approved") throw Error("manual pairing did not issue a credential");
    expect(r.deps.pairing.authenticate(result.credential)).toMatchObject({ fleetId: pending.fleetId, owner });
    expect(r.read).not.toHaveBeenCalled();
    expect(r.deps.groups!.resourceState({ kind: "fleet", id: pending.fleetId, revision: 1, owner })).toMatchObject({ source: "manual", state: "active" });
    expect((await r.call(browser, "GET", "/hub/v1/me/welcome")).json).toMatchObject({
      chat: { state: mode === "unknown" ? "unknown" : "deny" }, publish: { state: mode === "unknown" ? "unknown" : "deny" }, connect: { state: mode === "unknown" ? "unknown" : "deny" } });
  });
  it("allows explicit manual approval above the automatic fleet limit without granting self-service", async () => {
    const r = await rig(); await r.save(await r.proposal());
    const claim = async (owner: DirectoryPerson["key"]) => {
      const ctx = { requestId: randomUUID(), isCurrent: () => true,
        current: async () => ({ kind: "directory" as const, person: ADMIN.key, sessionId: "test-local-authority" }), requirePerson: async () => ADMIN.key,
        isIdentityCurrent: (who: DirectoryPerson["key"], session: string) => who.realm === ADMIN.key.realm && who.objectId === ADMIN.key.objectId && session === "test-local-authority",
        requireAdmin: async () => ({ kind: "directory" as const, person: ADMIN.key, sessionId: "test-local-authority" }) };
      const ownerCtx = { requestId: randomUUID(), isCurrent: () => true,
        requireAdmin: async () => { throw Error("owner has no administrator authority"); },
        current: async () => ({ kind: "directory" as const, person: owner, sessionId: "test-owner-authority" }), requirePerson: async () => owner };
      const offer = await r.deps.pairing.create(ctx, owner), pending = r.deps.pairing.pair({ code: offer.code });
      await r.deps.pairing.confirmOwner(ownerCtx, pending.pairingId, pending.fingerprint);
      await r.deps.pairing.approve(ctx, pending.pairingId, pending.fingerprint);
      return r.deps.pairing.claim({ pairingId: pending.pairingId, fleetId: pending.fleetId, claimSecret: pending.claimSecret });
    };
    await expect(claim(r.colleague.key)).resolves.toMatchObject({ status: "approved" });
    await expect(claim(ADMIN.key)).resolves.toMatchObject({ status: "approved" });
    await expect(claim(ADMIN.key)).resolves.toMatchObject({ status: "approved" });
    await expect(claim(ADMIN.key)).resolves.toMatchObject({ status: "approved" });
    expect(r.deps.store.read().fleets).toHaveLength(4);
    expect(r.db!.prepare("SELECT source,state FROM hub_group_resources").all()).toEqual([
      { source: "manual", state: "active" }, { source: "manual", state: "active" },
      { source: "manual", state: "active" }, { source: "manual", state: "active" }]);
  });
  it("blocks an explicit person deny on manual approval and suspends an existing exact manual fleet only after that deny", async () => {
    const r = await rig(); await r.save(await r.proposal()); const attempt = await manualAttempt(r);
    await r.save({ ...await r.readPolicy(), denies: [{ person: r.colleague.key, deny: ["pair_fleet"] }] });
    expect((await attempt.approve()).status).toBe(403); expect(r.deps.store.read().fleets).toEqual([]);
    await r.save({ ...await r.readPolicy(), denies: [] }); expect((await attempt.approve()).status).toBe(200); await attempt.claim();
    r.unknown(); await r.deps.groups!.check(attempt.resource, { requestId: randomUUID(), current: () => true });
    expect(r.deps.groups!.resourceState(attempt.resource)).toMatchObject({ source: "manual", state: "active" });
    r.known(); await r.save({ ...await r.readPolicy(), groups: [] });
    expect(r.deps.groups!.resourceState(attempt.resource)).toMatchObject({ state: "active" });
    await r.save({ ...await r.readPolicy(), denies: [{ person: r.colleague.key, deny: ["pair_fleet"] }] });
    expect(r.deps.groups!.resourceState(attempt.resource)).toMatchObject({ state: "suspended" });
  });
  it.each(["disabled", "gone", "unavailable"] as const)("never lets manual approval or claim override %s owner eligibility", async reason => {
    const r = await rig(); await r.save(await r.proposal()); const attempt = await manualAttempt(r);
    const original = r.eligible;
    const refuse = async (key: DirectoryPerson["key"]) => key.objectId === r.colleague.key.objectId
      ? { eligible: false as const, reason } : original(key);
    r.setEligibility(refuse);
    expect((await attempt.approve()).status).toBe(reason === "unavailable" ? 503 : 403);
    expect(r.deps.store.read().pairings[0]!.adminApproved).toBe(false);
    r.setEligibility(original); expect((await attempt.approve()).status).toBe(200);
    r.setEligibility(refuse); await expect(attempt.claim()).rejects.toThrow();
    expect(r.deps.store.read().fleets).toEqual([]); expect(r.db!.prepare("SELECT * FROM hub_group_resources").all()).toEqual([]);
  });
  it("holds directory outages without mutation; an owner the directory disables is denied, not suspended, and works again once re-enabled (M-4143)", async () => {
    const r = await rig(); await r.save(await r.proposal()); const attempt = await manualAttempt(r);
    expect((await attempt.approve()).status).toBe(200); await attempt.claim();
    const original = r.eligible;
    r.setEligibility(key => key.objectId === r.colleague.key.objectId
      ? Promise.resolve({ eligible: true, person: { ...r.colleague, key: ADMIN.key } }) : original(key));
    r.forget(r.colleague.key); // M-4150: the owner check reads the kept answer; each step here is a fresh directory answer
    await expect(r.deps.groups!.check(attempt.resource, { requestId: randomUUID(), current: () => true })).rejects.toThrow();
    expect(r.deps.groups!.resourceState(attempt.resource)).toMatchObject({ state: "active" });
    let reason: "unavailable" | "disabled" = "unavailable";
    r.setEligibility(key => key.objectId === r.colleague.key.objectId
      ? Promise.resolve({ eligible: false as const, reason }) : original(key));
    r.forget(r.colleague.key); // M-4150: the owner check reads the kept answer; each step here is a fresh directory answer
    await expect(r.deps.groups!.check(attempt.resource, { requestId: randomUUID(), current: () => true })).rejects.toThrow();
    expect(r.deps.groups!.resourceState(attempt.resource)).toMatchObject({ state: "active" });
    reason = "disabled";
    r.forget(r.colleague.key); // M-4150: the owner check reads the kept answer; each step here is a fresh directory answer
    await expect(r.deps.groups!.check(attempt.resource, { requestId: randomUUID(), current: () => true })).rejects.toThrow();
    // M-4143 (the user, 12-04; a deliberate change to the #3298 rule): the directory is the authority on the person, so
    // a disabled owner is refused while disabled but leaves no standing suspension for an administrator to clear.
    expect(r.deps.groups!.resourceState(attempt.resource)).toMatchObject({ state: "active" });
    r.setEligibility(original);
    r.forget(r.colleague.key); // M-4150: the owner check reads the kept answer; each step here is a fresh directory answer
    await expect(r.deps.groups!.check(attempt.resource, { requestId: randomUUID(), current: () => true })).resolves.toBeTruthy();
    expect(r.deps.groups!.resourceState(attempt.resource)).toMatchObject({ state: "active" });
  });
  it("M-4150 B: on the real factory, group checks read the kept AD group facts: one directory read, then none until the admin check", async () => {
    const r = await rig(); await r.save(await r.proposal());
    r.read.mockClear();
    for (let i = 0; i < 3; i++) expect((await r.call(r.admin, "GET", "/hub/v1/me/welcome")).json).toMatchObject({ mode: "enabled", chat: { state: "allow" } });
    expect(r.read).toHaveBeenCalledTimes(1);
    expect((await r.call(r.admin, "POST", "/hub/v1/admin/people/check", { person: `${ADMIN.key.realm}/${ADMIN.key.objectId}` })).json).toEqual({ eligible: true, sessionsEnded: 0 });
    expect(r.read).toHaveBeenCalledTimes(2);
    expect((await r.call(r.admin, "GET", "/hub/v1/me/welcome")).json).toMatchObject({ chat: { state: "allow" } });
    expect(r.read).toHaveBeenCalledTimes(2);
  });
  it("M-4150: management requests and a manual Fleet owner's checks read kept answers: no directory eligibility read", async () => {
    const r = await rig(); await r.save(await r.proposal()); const attempt = await manualAttempt(r);
    expect((await attempt.approve()).status).toBe(200); await attempt.claim();
    const original = r.eligible; let calls = 0;
    r.setEligibility(async key => { calls++; return original(key); });
    for (const path of ["/hub/v1/admin/group-policy", "/hub/v1/admin/overview", "/hub/v1/admin/session-limits", "/hub/v1/admin/enrolment-codes"])
      expect([path, (await r.call(r.admin, "GET", path)).status]).toEqual([path, 200]);
    for (let i = 0; i < 3; i++) await expect(r.deps.groups!.check(attempt.resource, { requestId: randomUUID(), current: () => true })).resolves.toMatchObject({ source: "manual" });
    expect(calls).toBe(0);
    // Disabled in the directory: the kept answer stands until the Hub re-checks the owner; then denied, not suspended.
    r.setEligibility(async key => { calls++; return key.objectId === r.colleague.key.objectId ? { eligible: false as const, reason: "disabled" as const } : original(key); });
    await expect(r.deps.groups!.check(attempt.resource, { requestId: randomUUID(), current: () => true })).resolves.toMatchObject({ source: "manual" });
    expect(calls).toBe(0);
    await r.http.checkPerson!(r.colleague.key);
    expect(calls).toBe(1);
    await expect(r.deps.groups!.check(attempt.resource, { requestId: randomUUID(), current: () => true })).rejects.toThrow();
    expect(r.deps.groups!.resourceState(attempt.resource)).toMatchObject({ state: "active" });
    expect(calls).toBe(1);
    // Fable R1 (#4802): asking a kept-disabled owner's agents again and again is no new directory answer. The row keeps its
    // check time, so the 12-hour refresh still reads the owner, and once the directory re-enables them their agents work
    // again with no sign-in and no administrator step.
    const id = `${r.colleague.key.realm}/${r.colleague.key.objectId}`, due = Date.now() - HUB_ELIGIBILITY_REFRESH_MS - 1_000;
    const row = () => r.db!.prepare("SELECT status, last_checked_at AS at FROM hub_people WHERE person=?").get(id) as { status: string; at: number };
    r.db!.prepare("UPDATE hub_people SET last_checked_at=? WHERE person=?").run(due, id);
    const reported = vi.spyOn(r.http, "recordIneligible");   // Prism (#4802): a kept refusal is reported by nobody
    for (let i = 0; i < 3; i++) await expect(r.deps.groups!.check(attempt.resource, { requestId: randomUUID(), current: () => true })).rejects.toThrow();
    expect([row(), calls, reported.mock.calls.length]).toEqual([{ status: "disabled", at: due }, 1, 0]);
    r.setEligibility(async key => { calls++; return original(key); });
    expect(await r.http.refreshEligibility!()).toBe(1);
    expect([row().status, calls]).toEqual(["active", 2]);
    await expect(r.deps.groups!.check(attempt.resource, { requestId: randomUUID(), current: () => true })).resolves.toMatchObject({ source: "manual" });
    expect(calls).toBe(2);
  });
  it.each(["resolve", "reject"])("shares four physical manual eligibility slots across factory checks until %s settlement", async mode => {
    const r = await rig(); await r.save(await r.proposal()); const attempt = await manualAttempt(r);
    expect((await attempt.approve()).status).toBe(200); await attempt.claim();
    const original = r.eligible, release = gate<boolean>(); let entered = 0, live = true;
    r.setEligibility(async key => { entered++; await release.promise;
      if (mode === "reject") throw Error("inert directory failure"); return original(key); });
    r.read.mockClear(); r.forget(r.colleague.key); // M-4150: no kept answer, so each check reads the directory
    const before = r.auditCount(), check = (current = () => true) => r.deps.groups!.check(attempt.resource,
      { requestId: randomUUID(), current }).then(value => value.source, error => error);
    const work = Array.from({ length: 4 }, (_, i) => check(i === 0 ? () => live : () => true));
    live = false; // Logical cancellation must not release a physical directory slot.
    let extraResult: unknown; const extra = check().then(result => { extraResult = result; });
    const welcome = r.deps.groupHttp!.welcome({ requestId: randomUUID(), current: () => true,
      requirePerson: async () => r.colleague.key }).catch(error => error);
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(entered).toBe(4); expect(extraResult).toMatchObject({ reason: "held" });
      expect(await welcome).toBeInstanceOf(Error); expect(r.read).not.toHaveBeenCalled();
      expect(r.deps.groups!.resourceState(attempt.resource)).toMatchObject({ source: "manual", state: "active", revision: 1 });
      expect(r.auditCount()).toBe(before);
    } finally { release.resolve(true); await Promise.all([...work, extra, welcome]); }
    const results = await Promise.all(work); expect(results[0]).toBeInstanceOf(Error);
    expect(results.slice(1)).toEqual(mode === "resolve" ? ["manual", "manual", "manual"] :
      Array.from({ length: 3 }, () => expect.objectContaining({ reason: "held" })));
    r.setEligibility(original);
    await expect(r.deps.groups!.check(attempt.resource, { requestId: randomUUID(), current: () => true })).resolves.toMatchObject({ source: "manual" });
    expect(r.deps.groups!.resourceState(attempt.resource)).toMatchObject({ state: "active", revision: 1 });
  });
  it("cannot finish a held manual approval after the administrator signs out", async () => {
    const r = await rig(); await r.save(await r.proposal()); const attempt = await manualAttempt(r);
    const original = r.eligible, entered = gate<boolean>(), release = gate<boolean>();
    r.setEligibility(async key => { if (key.objectId === r.colleague.key.objectId) { entered.resolve(true); await release.promise; } return original(key); });
    const approving = attempt.approve(); await entered.promise;
    expect((await r.call(r.admin, "DELETE", "/hub/v1/session")).status).toBe(200); release.resolve(true);
    expect((await approving).status).toBe(401); expect(r.deps.store.read().pairings[0]!.adminApproved).toBe(false);
    expect(r.deps.store.read().fleets).toEqual([]);
  });
  it("requires the exact persisted approver, not a boolean or a different directory person", async () => {
    const r = await rig(); await r.save(await r.proposal()); const attempt = await manualAttempt(r); expect((await attempt.approve()).status).toBe(200);
    const change = (approvedBy?: DirectoryPerson["key"]) => r.deps.store.mutate({ at: Date.now(), requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture.approver", result: "completed" }, state => {
      const row = state.pairings[0]!; if (approvedBy) row.approvedBy = approvedBy; else delete row.approvedBy;
    });
    change(r.colleague.key); await expect(attempt.claim()).rejects.toThrow(); expect(r.deps.store.read().fleets).toEqual([]);
    change(); await expect(attempt.claim()).resolves.toEqual({ status: "pending" }); expect(r.deps.store.read().fleets).toEqual([]);
    expect((await attempt.approve()).status).toBe(200); await expect(attempt.claim()).resolves.toMatchObject({ status: "approved" });
  });
  it("shows legacy only for intact never-enabled repair; enabled repair stays unavailable while sign-in and admin repair remain open", async () => {
    const r = await rig(), original = await r.readPolicy();
    const replace = (policy: HubGroupPolicy) => r.db!.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(policy));
    replace({ ...original, generation: "older-generation" });
    expect((await r.call(r.admin, "GET", "/hub/v1/me/welcome")).json.mode).toBe("legacy");
    expect((await r.call(r.admin, "GET", r.path)).json).toMatchObject({ binding: "repair-required", policy: null });
    const manual = await manualAttempt(r); expect((await manual.approve()).status).toBe(200);
    await expect(manual.claim()).resolves.toMatchObject({ status: "approved" });
    replace(original); await r.save(await r.proposal()); const enabled = await r.readPolicy(); replace({ ...enabled, generation: "older-generation" });
    expect((await r.call(r.admin, "GET", "/hub/v1/me/welcome")).status).toBe(503);
    expect((await r.call(r.admin, "GET", r.path)).json).toMatchObject({ binding: "repair-required", policy: null });
    expect((await r.signIn(r.colleague.login)).view.signedIn).toBe(true);
  });
  it("keeps a non-AD editor read-only and permanently fences captured controls on service close", async () => {
    const r = await rig(false), policy = await r.proposal(); expect((await r.call(r.admin, "GET", r.path)).json.supported).toBe(false);
    expect((await r.call(r.admin, "POST", `${r.path}/preview`, { policy })).status).toBe(422);
    await r.service!.close();
    await expect(r.deps.groupHttp!.control.read({ requestId: randomUUID(), current: () => true,
      requireAdmin: async () => ({ kind: "directory", person: ADMIN.key, sessionId: "admin" }) })).rejects.toThrow("unavailable");
  });
});

it.each(["group","team"] as const)("M3259 fresh role Hub root enables own %s over HTTPS and the member can join and quick-pair",async kind=>{
 const r=await rig(true,true);expect(r.admin.view.features).toContain("role-settings-v1");
 r.read.mockImplementation(async person=>({kind:"complete",person,groups:[r.group],observedAt:Date.now()}));
 const next=await r.proposal();
 if(kind==="team"){
  const id=randomUUID(),root=`${ADMIN.key.realm}/${ADMIN.key.objectId}`,member=`${r.colleague.key.realm}/${r.colleague.key.objectId}`;
  r.db!.prepare("INSERT INTO hub_teams VALUES(?,1,'Fixture','corp','','',?,0,0,0)").run(id,root);
  for(const person of [root,member])r.db!.prepare("INSERT INTO hub_team_members VALUES(?,?,'Person','person','')").run(id,person);
  next.groups=[];next.teams=[{teamId:id,name:"Fixture",allow:["pair_fleet"],maxFleets:2}];
 }
 await r.save(next); // Both preview and save must return 200, with fresh root-owned writer proofs.
 const browser=await r.signIn(r.colleague.login),welcome=await r.call(browser,"GET","/hub/v1/me/welcome");
 expect(welcome.status).toBe(200);expect(welcome.json).toMatchObject({mode:"enabled",connect:{state:"allow",maxFleets:2}});
 // This is the same admission operation used by company joining, not a fabricated welcome label.
 const permit=await r.deps.groups!.prepareEnrollment({kind:"fleet",id:randomUUID(),revision:1,owner:r.colleague.key},{requestId:randomUUID(),current:()=>true});
 expect(permit.maxFleets).toBe(2);expect(()=>permit.assertCurrent()).not.toThrow();
 expect((await r.call(browser,"POST","/hub/v1/quick-pairing",{label:"Synthetic laptop"})).status).toBe(200);
});

// S-300 (leader 12/5): what one person can do, and from where — read-only, admin-only, kept answers only.
describe("S-300 one person's permissions on the actual Hub HTTPS factory", () => {
  const PERMS = "/hub/v1/admin/people/permissions", id = (k: { realm: string; objectId: string }) => `${k.realm}/${k.objectId}`;
  const state = (r: Awaited<ReturnType<typeof rig>>) => JSON.stringify(["hub_audit", "hub_sessions", "hub_people", "hub_people_groups", "hub_group_policy"]
    .map(t => r.db!.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()));
  const PAGE = "/hub/v1/admin/people/permissions-page";
  it("refuses a non-admin, missing session, wrong CSRF, GET and client-selected page sizes", async () => {
    const r = await rig(), other = await r.signIn(r.colleague.login), body = { after: null };
    expect((await r.call(other, "POST", PAGE, body)).status).toBe(403);
    expect((await r.call(null, "POST", PAGE, body)).status).toBe(401);
    expect((await r.call(r.admin, "POST", PAGE, body, { "X-AgEnD-Hub-CSRF": "wrong" })).status).toBe(403);
    expect((await r.call(r.admin, "GET", PAGE)).status).toBe(405);
    for (const bad of [{}, { after: 1 }, { after: "bad" }, { after: null, limit: 1000 }])
      expect((await r.call(r.admin, "POST", PAGE, bad)).status).toBe(400);
  });
  it("pages stored explanations once per person, separates missing eligibility and skips disabled accounts", async () => {
    const r = await rig(); await r.save(await r.proposal());
    await r.call(r.admin, "GET", "/hub/v1/me/welcome");
    const add = r.db!.prepare("INSERT INTO hub_people(person, realm, object_id, display_name, login_label, status, last_checked_at) VALUES(?,?,?,?,?,?,?)");
    for (let i = 0; i < 23; i++) {
      const key = { realm: "corp", objectId: randomUUID() };
      add.run(id(key), key.realm, key.objectId, "Example", "sample" + i, i === 0 ? "disabled" : "unknown", 0);
    }
    const expected = r.db!.prepare("SELECT person FROM hub_people WHERE status != 'disabled' ORDER BY person").pluck().all();
    const single = await r.call(r.admin, "POST", PERMS, { person: id(ADMIN.key) });
    const before = state(r); r.read.mockClear();
    const first = (await r.call(r.admin, "POST", PAGE, { after: null })).json;
    expect(first.total).toBe(expected.length);
    expect(first.people).toHaveLength(20);
    expect(first.next).toBe(first.people[19].person);
    const last = (await r.call(r.admin, "POST", PAGE, { after: first.next })).json;
    expect(last.next).toBeNull();
    expect(last.total).toBe(first.total);
    const people = [...first.people, ...last.people];
    expect(people.map(p => p.person)).toEqual(expected);
    expect(people.find(p => p.login === "sample1").view).toBeNull();
    const admin = people.find(p => p.person === id(ADMIN.key));
    expect(admin.view.chat).toEqual(single.json.chat);
    expect(admin.view.rooms.sources).toContainEqual({ kind: "administrator" });
    expect(state(r)).toBe(before);
    expect(r.read).not.toHaveBeenCalled();
  });
  it("names the allowed-list group behind each self-service ability, from the kept answer; an outsider gets none", async () => {
    const r = await rig(); await r.save(await r.proposal());
    expect((await r.call(r.admin, "GET", "/hub/v1/me/welcome")).json.chat.state).toBe("allow");   // keeps the admin's groups
    const me = await r.call(r.admin, "POST", PERMS, { person: id(ADMIN.key) });
    expect(me.status).toBe(200);
    expect(me.json).toMatchObject({ ok: true, facts: "complete",
      chat: { outcome: "allow", sources: [{ kind: "list-group", objectId: r.group, dn: "CN=Hub Members,DC=example,DC=test" }] },
      share: { outcome: "allow" }, connect: { outcome: "allow", maxFleets: 2 } });
    const other = await r.signIn(r.colleague.login);
    expect((await r.call(other, "GET", "/hub/v1/me/welcome")).status).toBe(200);
    const them = await r.call(r.admin, "POST", PERMS, { person: id(r.colleague.key) });
    expect(them.json).toMatchObject({ facts: "complete", chat: { outcome: "deny", sources: [] }, connect: { outcome: "deny", sources: [] } });
  });
  it("no kept answer: can't tell (unknown), and it never reads the directory to find out", async () => {
    const r = await rig(); await r.save(await r.proposal()); r.forget(r.colleague.key); r.read.mockClear();
    const them = await r.call(r.admin, "POST", PERMS, { person: id(r.colleague.key) });
    expect(them.json).toMatchObject({ facts: "unknown", chat: { outcome: "unknown", sources: [] } });
    expect(r.read).not.toHaveBeenCalled();
  });
  it("never writes, signs anyone out or reads the directory (sessions, people, kept groups, audit and policy unchanged)", async () => {
    const r = await rig(); await r.save(await r.proposal());
    const other = await r.signIn(r.colleague.login); await r.call(r.admin, "GET", "/hub/v1/me/welcome"); await r.call(other, "GET", "/hub/v1/me/welcome");
    let eligibility = 0; const original = r.eligible; r.setEligibility(async key => { eligibility++; return original(key); });
    r.read.mockClear(); const before = state(r);
    for (const who of [ADMIN.key, r.colleague.key, { realm: "corp", objectId: randomUUID() }])
      expect((await r.call(r.admin, "POST", PERMS, { person: id(who) })).status).toBe(200);
    expect(state(r)).toBe(before);
    expect(r.read).not.toHaveBeenCalled(); expect(eligibility).toBe(0);
    expect((await r.call(other, "GET", "/hub/v1/session")).json.signedIn).toBe(true);
  });
  it("refuses a member, a signed-out caller, a wrong CSRF token, another origin, GET and a malformed body", async () => {
    const r = await rig(), other = await r.signIn(r.colleague.login), body = { person: id(ADMIN.key) };
    expect((await r.call(other, "POST", PERMS, body)).status).toBe(403);
    expect((await r.call(null, "POST", PERMS, body)).status).toBe(401);
    expect((await r.call(r.admin, "POST", PERMS, body, { "X-AgEnD-Hub-CSRF": "wrong" })).status).toBe(403);
    expect((await r.call(r.admin, "POST", PERMS, body, { Origin: "https://other.example.test" })).status).toBe(403);
    expect((await r.call(r.admin, "GET", PERMS)).status).toBe(405);
    for (const bad of [{}, { person: 1 }, { person: id(ADMIN.key), extra: 1 }, { person: "not-a-person" }])
      expect((await r.call(r.admin, "POST", PERMS, bad)).status).toBe(400);
  });

  // M-4226: group permissions switched off is a deliberate refusal: 403 denied for everyone, a first-time asker included
  // (it was 503 unavailable — the outage answer — for anyone the Hub had no asker record for). Nothing is registered and the
  // welcome still says why; a real outage keeps 503 unavailable.
  it("M-4226 switched off answers 403 denied, never 503 unavailable, to a first-time asker; an outage keeps 503", async () => {
    const r = await rig();
    await r.save(await r.proposal());
    await r.save({ ...await r.readPolicy(), state: "suspended" });
    const member = await r.signIn(r.colleague.login);
    const askers = () => (r.db!.prepare("SELECT resource_key FROM hub_group_resources").all() as { resource_key: string }[])
      .filter(row => row.resource_key.startsWith('["asker"') && row.resource_key.includes(r.colleague.key.objectId));
    for (const [who, browser] of [["admin", r.admin], ["member", member]] as const)
      for (const route of ["/hub/v1/rooms", "/hub/v1/rooms?v=2"]) {
        const answer = await r.call(browser, "GET", route);
        expect([answer.status, answer.json], `${who} ${route}`).toEqual([403, { code: "denied" }]);
      }
    // The agent catalog: no one may ask, so nothing is listed — the same for the administrator and a first-time member.
    for (const browser of [r.admin, member]) expect(await r.call(browser, "GET", "/hub/v1/exposures")).toMatchObject({ status: 200, json: { mine: [], askable: [] } });
    expect(askers()).toEqual([]);
    const welcome = await r.call(member, "GET", "/hub/v1/me/welcome");
    expect([welcome.status, welcome.json.mode, welcome.json.chat]).toEqual([200, "suspended", { state: "deny", reason: "suspended" }]);
    // Switched on again with the directory unreadable: the same first-time asker is held — an outage, still 503 unavailable.
    await r.save({ ...await r.readPolicy(), state: "enabled" }); r.unknown();
    const held = await r.call(member, "GET", "/hub/v1/rooms");
    expect([held.status, held.json?.code]).toEqual([503, "unavailable"]);
  }, 60_000);

  // M-4227: the switch-off refuses everyone through the policy and suspends no one's record; switching back on restores
  // exactly the access people had, with nothing under Paused and no administrator resume.
  it("M-4227 switching off and on again over HTTP leaves every record active and chat works again with no resume", async () => {
    const r = await rig();
    await r.save(await r.proposal());
    expect((await r.call(r.admin, "GET", "/hub/v1/rooms")).status).toBe(200);
    const records = () => r.db!.prepare("SELECT source,state,revision FROM hub_group_resources ORDER BY resource_key").all();
    const before = records(); expect(before).toEqual([{ source: "group", state: "active", revision: 1 }]);
    const off = await r.save({ ...await r.readPolicy(), state: "suspended" });
    expect(off.impact.suspendedOnSave).toEqual([]);
    expect(await r.call(r.admin, "GET", "/hub/v1/rooms")).toMatchObject({ status: 403, json: { code: "denied" } });
    expect(records()).toEqual(before);
    expect((await r.call(r.admin, "GET", r.path)).json.paused).toEqual([]);
    await r.save({ ...await r.readPolicy(), state: "enabled" });
    expect((await r.call(r.admin, "GET", "/hub/v1/rooms")).status).toBe(200);
    expect(records()).toEqual(before);
    expect(r.deps.groups!.repairSwitchedOff()).toBe(0);
  }, 60_000);

  // M-4226 (Fable F1): "Use previous access" prepares a publication enrollment; switched off it is refused as denied, never
  // unavailable, and nothing is registered or restored. The real composed authorizer decides; the core is never reached.
  it("M-4226 switched off refuses previous-use as denied and registers nothing", async () => {
    const r = await rig();
    await r.save(await r.proposal());
    await r.save({ ...await r.readPolicy(), state: "suspended" });
    const rows = () => (r.db!.prepare("SELECT COUNT(*) n FROM hub_group_resources").get() as { n: number }).n, before = rows();
    const atomic = vi.fn(() => { throw new Error("the restore must not reach the database"); });
    const access = new HubPreviousAccess({ deps: r.deps, atomic } as unknown as HubCore, {} as HubAgentCatalogs);
    const owner = { person: r.colleague.key, assertCurrent: () => {} }, exposureId = randomUUID();
    const refused = await access.ownerUse({ requestId: randomUUID() } as HubRequestContext, owner, exposureId, { revision: 2, digest: "a".repeat(64) }, null)
      .then(() => null, (error: unknown) => error);
    expect(refused).toBeInstanceOf(HubProtocolError); expect((refused as HubProtocolError).code).toBe("denied");
    expect(atomic).not.toHaveBeenCalled(); expect(rows()).toBe(before);
    // Switched on with the directory unreadable: the same restore is held — an outage, still unavailable.
    await r.save({ ...await r.readPolicy(), state: "enabled" }); r.unknown();
    const held = await access.ownerUse({ requestId: randomUUID() } as HubRequestContext, owner, exposureId, { revision: 2, digest: "a".repeat(64) }, null)
      .then(() => null, (error: unknown) => error);
    expect((held as HubProtocolError).code).toBe("unavailable"); expect(atomic).not.toHaveBeenCalled();
  }, 60_000);
});
