/**
 * S-51 (S5b): the runtime and the server factory over a REALLY initialized Hub (S5a init + S1 keys + sealed manifest in
 * a scratch home), with a fake S3 entry. Local listeners on 127.0.0.1 only; no directory is contacted (S2's client is
 * built but never signs in), nothing outside the scratch home is touched.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { request } from "node:https";
import { connect as tlsConnect } from "node:tls";
import type { IncomingMessage, ServerResponse } from "node:http";
import { connect, createServer as createNetServer, type Socket } from "node:net";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { verify, createPublicKey, randomUUID, createHash, randomBytes } from "node:crypto";
import yaml from "js-yaml";
import Database from "better-sqlite3";
import { createHubInitializer } from "../src/hub/init/initializer.js";
import { hubIdentityProvider } from "../src/hub/init/identity.js";
import { HubRuntime, S3B_HTTP_ENTRY, effectiveHubView, hubSwitchesOn, type HubHold } from "../src/hub/runtime.js";
import { createHubServerFactory, hubServerDatabasePlan, type HubHttp, type HubHttpDeps, type HubHttpEntry } from "../src/hub/compose/server.js";
import { HubDirectoryResponseOwner, type HubDirectoryResponse } from "../src/hub/directory-response-owner.js";
import { HubServer } from "../src/hub/server.js";
import type { HubMountedService } from "../src/hub/mount.js";
import { ADMIN, makeTestCerts, type TestCerts } from "./support/hub-init-fixtures.js";
import { freeHubPort } from "./helpers/hub-rig.js";
import { hubListenerPorts } from "./helpers/hub-listener-ports.js";
import { readHubSecretFile } from "../src/hub/init/secret-file.js";
import { readPrivateFile } from "../src/hub/private-files.js";
import { HUB_SESSION_EPOCH_MIGRATION } from "../src/hub/session-epoch.js";
import { sealHubInitialization } from "../src/hub/initialization.js";
import { hubPlanDigest } from "../src/hub/init/plan-digest.js";
import { createHubSettingsWriter, HubSettingsError, type HubSettingsWriterDeps } from "../src/hub/settings-commit.js";
import { atomicWriteFileSync } from "../src/atomic-write.js";
import { hubSetCookie } from "../src/hub/sessions.js";
import { SERVER_SET } from "../src/hub/compose/storage.js";
import { createHubDirectorySettingsProof } from "../src/hub/settings-directory-proof.js";
import { createHubDirectoryHostNotices } from "../src/hub/settings-directory-host-notices.js";
import { takeHubOwnerLease } from "../src/hub/owner-lease.js";
import { createHubDirectorySaveCoordinator } from "../src/hub/settings-directory-save.js";
import { withHubDirectoryRecovery } from "../src/hub/settings-directory-recovery.js";
import type { HubDirectorySettingsDecision } from "../src/hub/settings-directory-decision.js";
import { createHubDirectorySettingsControl, type HubDirectorySettingsControl } from "../src/hub/settings-directory-control.js";
import type { HubDirectoryProofContext } from "../src/hub/settings-directory-proof.js";
import { hubTxDatabase } from "../src/hub/db.js";
import { convertGroupPolicy } from "../src/hub/roles/convert.js";
import { createHubRoleCutover } from "../src/hub/roles/cutover.js";
import { parseRolePolicy } from "../src/hub/roles/model.js";
import { RoomAssistantService } from "../src/hub/assistant/service.js";
import { HUB_ROOM_INVITATIONS_MIGRATION } from "../src/hub/invitations.js";
import { personKeyString } from "../src/hub/identity.js";
import { RuntimeInstallService } from "../src/runtime-install.js";
import { RUNTIME_CONNECT_PATH } from "../src/runtime-protocol.js";
import { WebSocket } from "ws";

const roots: string[] = [];
const reservations: ReturnType<typeof hubListenerPorts>[] = [];
let sourceCerts: TestCerts;
beforeAll(async () => {
  mkdirSync(".artifacts", { recursive: true });
  sourceCerts = makeTestCerts();
  // Compile the real lazy HTTP component during fixture setup, not the first timed root-route case.
  // No service, database or listener is created; each case still owns its fresh initialized Hub.
  await S3B_HTTP_ENTRY();
}, 120_000);
afterAll(() => { if (sourceCerts) rmSync(sourceCerts.dir, { recursive: true, force: true }); });
afterEach(async () => {
  const errors: unknown[] = [];
  for (const ports of reservations.splice(0).reverse()) {
    try { await ports.close(); } catch (error) { errors.push(error); }
  }
  for (const p of roots.splice(0)) {
    try { rmSync(p, { recursive: true, force: true }); } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, "Compose fixture cleanup failed");
});

const BIND = "Bind-" + "z".repeat(20);

async function initializedHub(bindPassword = BIND) {
  mkdirSync(".artifacts", { recursive: true });
  const home = mkdtempSync(join(process.cwd(), ".artifacts/hub-compose-"));
  chmodSync(home, 0o700);
  roots.push(home);
  const certs = sourceCerts;
  const ports = hubListenerPorts(); reservations.push(ports);
  // Keep both sockets bound through initialization; real TLS listeners adopt them.
  const memberPort = await ports.next(), webPort = await ports.next();
  const plan = {
    name: "Compose Hub",
    webOrigin: `https://hub.example.test:${webPort}`,
    memberOrigin: `https://hub.example.test:${memberPort}`,
    memberListen: { host: "127.0.0.1", port: memberPort },
    webListen: { host: "127.0.0.1", port: webPort },
    webTls: { certFile: certs.cert, keyFile: certs.key },
    directory: { realm: "corp", url: "ldaps://directory.example.test", baseDn: "dc=example,dc=test", bindDn: "cn=reader,dc=example,dc=test", profile: "openldap" as const },
    bindPasswordRef: "file:hub/secrets/directory-bind",
    administrator: ADMIN.key,
    retention: { contentDays: 30, eventDays: 180 },
    coexistence: "dedicated" as const,
  };
  const init = createHubInitializer({ home, identity: hubIdentityProvider(), probe: { pidAlive: () => false } });
  const c = await init.prepareConfirmation(plan, { bindPassword });
  await init.commit(plan, c.reference);
  const config = yaml.load(readFileSync(join(home, "fleet.yaml"), "utf8")) as { hub: Record<string, unknown> };
  return { home, config, plan, webPort, memberPort, ports, caPem: readFileSync(certs.caCert, "utf8") };
}

/** Owned fixture images only: these older factory tests intentionally bypass HubMount and need a valid full seal now. */
function sealFixtureHub(hub: Awaited<ReturnType<typeof initializedHub>>, cfg = hub.config.hub) {
  const path = join(hub.home, "hub/init-manifest.json"), manifest = JSON.parse(readFileSync(path, "utf8"));
  const planDigest = hubPlanDigest(cfg);
  writeFileSync(path, JSON.stringify({ ...manifest, planDigest, signature: sealHubInitialization({ home: hub.home,
    planDigest, confirmationId: manifest.confirmationId, committedAt: manifest.committedAt }) }), { mode: 0o600 });
  hub.config.hub = cfg;
  writeFileSync(join(hub.home, "fleet.yaml"), yaml.dump(hub.config), { mode: 0o600 });
}

function fakeHttp() {
  const state: { deps: HubHttpDeps | null; closed: number } = { deps: null, closed: 0 };
  const entry: HubHttpEntry = {
    migrations: [{ component: "s3-http", version: 1, up: (db) => db.exec("CREATE TABLE IF NOT EXISTS s3_rooms(id TEXT PRIMARY KEY); CREATE TABLE hub_sessions(id TEXT PRIMARY KEY)") }, HUB_SESSION_EPOCH_MIGRATION],
    createHubHttp(deps) {
      state.deps = deps;
      return {
        handle(req, res) {
          if (req.url !== "/hub/v1/ping") return false;
          res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ name: deps.config.name, transport: deps.transport() !== null }));
          return true;
        },
        receive: async () => undefined,
        close: async () => {
          state.closed += 1;
        },
      };
    },
  };
  return { entry, state };
}

function get(port: number, path: string, ca: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, servername: "hub.example.test", ca, method: "GET", agent: false }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

function refused(port: number, dial: (port: number, host: string) => Socket = connect): Promise<boolean> {
  return new Promise((resolve) => {
    const s = dial(port, "127.0.0.1");
    let answer = true;
    s.once("connect", () => {
      // Linux can assign the target ephemeral port to this client: that socket talks to itself, not a Hub.
      answer = s.localAddress === s.remoteAddress && s.localPort === s.remotePort;
      s.destroy();
    });
    s.once("error", () => { answer = true; s.destroy(); });
    s.once("close", () => resolve(answer));
  });
}

describe.skipIf(process.platform !== "linux")("owned TCP refusal probe", () => {
  it("does not mistake a TCP self-connection for a listening Hub", async () => {
    const port = await freeHubPort();
    let tuple: { localAddress?: string; localPort?: number; remoteAddress?: string; remotePort?: number } | undefined;
    const answer = await refused(port, (target, host) => {
      const socket = connect({ host, port: target, localAddress: host, localPort: target });
      socket.once("connect", () => { tuple = { localAddress: socket.localAddress, localPort: socket.localPort,
        remoteAddress: socket.remoteAddress, remotePort: socket.remotePort }; });
      return socket;
    });
    expect(tuple).toEqual({ localAddress: "127.0.0.1", localPort: port, remoteAddress: "127.0.0.1", remotePort: port });
    expect(answer).toBe(true);
  });

  it("still reports a genuine owned listener as connected", async () => {
    const listener = createNetServer(socket => socket.destroy());
    await new Promise<void>((resolve, reject) => { listener.once("error", reject); listener.listen(0, "127.0.0.1", resolve); });
    try { expect(await refused((listener.address() as { port: number }).port)).toBe(false); }
    finally { await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve())); }
  });
});

function factory(home: string, http?: HubHttpEntry, extra: Partial<Pick<import("../src/hub/compose/server.js").HubServerFactoryOptions, "deviceGateReady" | "internalAddressFromOutside" | "retentionReady" | "retentionEveryMs" | "retentionFirstMs" | "browserCertificateReady" | "createDirectory" | "directoryReady" | "now" | "log" | "auditRecorder">> = {}) {
  const reports: { code: string; detail: string }[] = [];
  const directories: { bindPassword: string }[] = [];
  const create = createHubServerFactory({
    home,
    components: http ? { http: async () => http } : {},
    createDirectory: (_config, secrets) => {
      directories.push(secrets);
      return { realm: "corp", signIn: async () => ({ ok: false, reason: "unavailable" }), checkEligibility: async () => ({ eligible: false, reason: "unavailable" }), close: async () => {} };
    },
    report: (code, detail) => reports.push({ code, detail }),
    log: () => {},
    ...extra,
  });
  return { create, reports, directories };
}

describe.skipIf(process.platform === "win32")("Hub server factory (S5b) over a really initialized Hub", () => {
  it("wires explicit manual enrollment into real pairing and its owning DB without a membership allowance", async () => {
    const hub = await initializedHub(), http = fakeHttp(), groupId = randomUUID();
    (hub.config.hub.directory as Record<string, unknown>).profile = "ad";
    sealFixtureHub(hub);
    const f = factory(hub.home, http.entry, { createDirectory: () => ({ realm: "corp", groupPolicy: "ad-direct-guid", signIn: vi.fn(), close: async () => {},
      checkEligibility: async () => ({ eligible: true, person: ADMIN }), readPolicyGroups: async () => ({ kind: "unknown" }) }) });
    const service = await f.create(hub.config.hub, () => true);
    const db = new Database(join(hub.home, "hub/hub.sqlite"));
    try {
      await service.start();
      // Private test pre-provisioning only: no activation route is exposed by the factory.
      const policy = JSON.parse((db.prepare("SELECT body FROM hub_group_policy").get() as { body: string }).body);
      Object.assign(policy, { state: "enabled", revision: policy.revision + 1,
        groups: [{ group: { realm: "corp", objectId: groupId }, dn: "CN=Members,DC=example,DC=test", allow: ["pair_fleet"], maxFleets: 1 }] });
      db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(policy));
      const actor = { kind: "directory" as const, person: ADMIN.key, sessionId: "admin" };
      const { pairing, store } = http.state.deps!, ctx = { requestId: randomUUID(), current: vi.fn(async () => actor), requirePerson: async () => ADMIN.key,
        isCurrent: () => true, isIdentityCurrent: () => true, requireAdmin: async () => actor };
      const offer = await pairing.create(ctx, ADMIN.key), pending = pairing.pair({ code: offer.code });
      await pairing.confirmOwner(ctx, pending.pairingId, pending.fingerprint); await pairing.approve(ctx, pending.pairingId, pending.fingerprint);
      const input = { pairingId: pending.pairingId, fleetId: pending.fleetId, claimSecret: pending.claimSecret };
      expect(store.read().fleets).toEqual([]);
      const claimed = await pairing.claim(input); expect(claimed.status).toBe("approved");
      if (claimed.status !== "approved") throw Error("positive claim refused");
      expect(pairing.authenticate(claimed.credential)).toMatchObject({ fleetId: pending.fleetId, owner: ADMIN.key });
      expect(db.prepare("SELECT source,state FROM hub_group_resources").all()).toEqual([{ source: "manual", state: "active" }]);
      expect((await get(hub.webPort, "/hub/v1/ping", hub.caPem)).status).toBe(200);
    } finally { db.close(); await service.close(); }
  });
  it("M-3975: mounts the people index for a directory that can list people: off by default, scoped to the policy's groups, and searches answer from it", async () => {
    const hub = await initializedHub(), http = fakeHttp(), groupId = randomUUID();
    (hub.config.hub.directory as Record<string, unknown>).profile = "ad";
    sealFixtureHub(hub);
    const reads: unknown[] = [], live = vi.fn(async (q: string) => ({ ok: true as const, people: [{ person: { realm: "corp", objectId: randomUUID() }, login: `live-${q}`, displayName: "Live" }], truncated: false }));
    const f = factory(hub.home, http.entry, { createDirectory: () => ({ realm: "corp", groupPolicy: "ad-direct-guid", signIn: vi.fn(), close: async () => {},
      checkEligibility: async () => ({ eligible: true, person: ADMIN }), readPolicyGroups: async () => ({ kind: "unknown" }), searchGrantPeople: live,
      readIndexPeople: async (scope: unknown) => { reads.push(scope); return { ok: true, missingGroups: 0, people: [{ objectId: "00000000-0000-4000-8000-000000000009", login: "xming", displayName: "TX5-王小明" }] }; } }) });
    const service = await f.create(hub.config.hub, () => true);
    const db = new Database(join(hub.home, "hub/hub.sqlite"));
    try {
      await service.start();
      const deps = http.state.deps!, index = deps.peopleIndex!, search = deps.directory.searchGrantPeople!;
      expect(index.status()).toMatchObject({ enabled: false, state: "off" });
      expect(await search("RD")).toMatchObject({ people: [{ login: "live-RD" }] });
      const policy = JSON.parse((db.prepare("SELECT body FROM hub_group_policy").get() as { body: string }).body);
      Object.assign(policy, { state: "enabled", revision: policy.revision + 1,
        groups: [{ group: { realm: "corp", objectId: groupId }, dn: "CN=Members,DC=example,DC=test", allow: ["ask_agents"], maxFleets: 0 }] });
      db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(policy));
      index.setEnabled(true); expect(await index.refresh()).toMatchObject({ state: "ready", count: 1 });
      expect(reads).toEqual([{ groups: [{ realm: "corp", objectId: groupId }] }]);
      policy.groups[0].includeNested = true;
      policy.revision++;
      const put = db.prepare("UPDATE hub_group_policy SET body=?");
      for (const image of [policy, convertGroupPolicy(policy, { root: ADMIN.key, now: 1, rolesActive: true })]) {
        put.run(JSON.stringify(image));
        expect(await index.refresh()).toMatchObject({ state: "ready", count: 1 });
        expect(reads.at(-1)).toEqual({ groups: [{ realm: "corp", objectId: groupId, includeNested: true }] });
      }
      expect(deps.directory.searchGrantPeople).toBe(search);
      expect(await search("王")).toMatchObject({ ok: true, people: [{ login: "xming" }] });
      expect(live).toHaveBeenCalledTimes(1);
      expect(statSync(join(hub.home, "hub/people-index.json")).mode & 0o777).toBe(0o600);
    } finally { db.close(); await service.close(); }
  });
  it.each(["\uFEFF Dummy-import-秘密\r\n", "Dummy-import-秘密\r\n"])("passes exact imported secret bytes through commit and runtime directory composition (%j)", async password => {
    const sourceHome = mkdtempSync(join(process.cwd(), ".artifacts/hub-secret-source-")); roots.push(sourceHome);
    const source = join(sourceHome, "bind"); writeFileSync(source, password, { mode: 0o600 });
    const hub = await initializedHub(readHubSecretFile(source));
    expect(readFileSync(join(hub.home, "hub/secrets/directory-bind"))).toEqual(Buffer.from(password));
    const f = factory(hub.home, fakeHttp().entry);
    const service = await f.create(hub.config.hub, () => true);
    try { expect(f.directories.map(s => Buffer.from(s.bindPassword))).toEqual([Buffer.from(password)]); }
    finally { await service.close(); }
    expect(readFileSync(source)).toEqual(Buffer.from(password));
    // The opt-in is specific to opaque secrets. Default JSON/config reads retain their BOM-as-encoding behavior.
    writeFileSync(join(hub.home, "hub/json-control"), '\uFEFF{"enabled":false}', { mode: 0o600 });
    const json = readPrivateFile(hub.home, "hub/json-control");
    expect(json).toBe('{"enabled":false}');
    expect(JSON.parse(json)).toEqual({ enabled: false });
  });

  // AD sign-in has exact UPN/mail fallback; OpenLDAP still uses its configured login.
  it("loginWithEmail: set for an AD directory, never for OpenLDAP (uid)", async () => {
    const hub = await initializedHub(), http = fakeHttp(), f = factory(hub.home, http.entry);
    sealFixtureHub(hub);
    const first = await f.create(hub.config.hub, () => true);
    expect(http.state.deps!.config.loginWithEmail).toBeUndefined();
    await first.close();
    const ad = { ...hub.config.hub, directory: { ...(hub.config.hub.directory as object), profile: "ad" } };
    sealFixtureHub(hub, ad);
    const second = await f.create(ad, () => true);
    expect(http.state.deps!.config.loginWithEmail).toBe(true);
    await second.close();
  });

  it("composes group permits off by default, preserves intact never-enabled repair, and fences them on close", async () => {
    const hub = await initializedHub(), http = fakeHttp(), f = factory(hub.home, http.entry);
    // A valid public CA bundle may exceed canonicalArguments' request-body bound.
    // Hash trust material before including it in the small authority-generation record.
    (hub.config.hub.directory as Record<string, unknown>).caPem = hub.caPem.repeat(200);
    sealFixtureHub(hub);
    expect(hub.caPem.repeat(200).length).toBeGreaterThan(64 * 1024);
    const created = f.create(hub.config.hub, () => true);
    await expect(created).resolves.toBeDefined();
    const service = await created;
    const context = { requestId: randomUUID(), current: () => true };
    expect(http.state.deps!.groups).toBeDefined();
    const permit = await http.state.deps!.groups!.asker(ADMIN.key, context);
    expect(permit.source).toBe("legacy"); permit.assertCurrent();
    await service.close(); expect(() => permit.assertCurrent()).toThrow();
    const changed = { ...hub.config.hub, directory: { ...(hub.config.hub.directory as object), baseDn: "ou=staff,dc=example,dc=test" } };
    sealFixtureHub(hub, changed);
    const next = await f.create(changed, () => true);
    try { expect((await http.state.deps!.groups!.asker(ADMIN.key, context)).source).toBe("legacy"); }
    finally { await next.close(); }
    // Once enabled, a different authority generation must fail protected actions, while
    // construction/sign-in/admin repair remain available instead of opening the strict old store.
    const db = new Database(join(hub.home, "hub/hub.sqlite"));
    const row = db.prepare("SELECT body FROM hub_group_policy").get() as { body: string };
    const policy = JSON.parse(row.body); policy.state = "enabled";
    db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(policy)); db.close();
    const repaired = await f.create(changed, () => true);
    try { await expect(http.state.deps!.groups!.asker(ADMIN.key, context)).rejects.toMatchObject({ reason: "repair-required" }); }
    finally { await repaired.close(); }
  });

  it("wires an existing administrator revoke to the live member server's post-commit authorization refresh", async () => {
    const hub = await initializedHub(), http = fakeHttp(), f = factory(hub.home, http.entry, { createDirectory: () => ({ realm: "corp",
      signIn: vi.fn(), checkEligibility: async () => ({ eligible: true, person: ADMIN }), close: async () => {} }) });
    const service = await f.create(hub.config.hub, () => true), refresh = vi.spyOn(HubServer.prototype, "refreshAuthorization");
    try {
      await service.start();
      const { pairing, store } = http.state.deps!, fleetId = randomUUID();
      store.mutate({ at: Date.now(), requestId: randomUUID(), actor: { kind: "person", person: ADMIN.key }, action: "test.fleet", result: "completed" }, state => {
        state.fleets.push({ id: fleetId, owner: ADMIN.key, credentialHash: "a".repeat(64), generation: 1, status: "active" });
      });
      const actor = { kind: "directory" as const, person: ADMIN.key, sessionId: randomUUID() };
      await pairing.revoke({ requestId: randomUUID(), current: async () => actor, requirePerson: async () => ADMIN.key,
        isCurrent: () => true, isIdentityCurrent: () => true, requireAdmin: async () => actor }, fleetId);
      expect(refresh).toHaveBeenCalledExactlyOnceWith();
      expect(store.read()).toMatchObject({ revocationVersion: 1, fleets: [{ id: fleetId, status: "revoked" }] });
    } finally { refresh.mockRestore(); await service.close(); }
  });
  it("M-4079: logs member link connected/held/reconnected with the Fleet label, owner login and durations — no keys or names", async () => {
    const hub = await initializedHub(), http = fakeHttp(), logged: [string, string, Record<string, unknown>][] = [];
    http.entry.migrations = [...http.entry.migrations, { component: "m4079-people", version: 1, up: (db) => db.exec("CREATE TABLE hub_people(person TEXT PRIMARY KEY, login_label TEXT NOT NULL, display_name TEXT NOT NULL)") }];
    const f = factory(hub.home, http.entry, { log: (level, message, meta) => { logged.push([level, message, (meta ?? {}) as Record<string, unknown>]); } });
    const service = await f.create(hub.config.hub, () => true);
    let member: HubServer | undefined;
    const start = HubServer.prototype.start, spy = vi.spyOn(HubServer.prototype, "start").mockImplementation(function (this: HubServer) { member = this; return start.call(this); });
    try {
      await service.start();
      const { store } = http.state.deps!, fleetId = randomUUID(), owner = { realm: "corp", objectId: randomUUID() };
      store.mutate({ at: Date.now(), requestId: randomUUID(), actor: { kind: "local-host" }, action: "test.fleet", result: "completed" }, state => {
        state.fleets.push({ id: fleetId, owner, credentialHash: "a".repeat(64), generation: 1, status: "active", label: "Build box" });
      });
      const db = new Database(join(hub.home, "hub/hub.sqlite"));
      db.prepare("INSERT INTO hub_people VALUES(?,?,?)").run(personKeyString(owner), "carol", "Carol Secret-Name"); db.close();
      const options = (member as unknown as { options: { connected(l: unknown): void; hold(id: string | null, code: string): void } }).options;
      const link = { fleetId, owner, linkEpoch: 1, features: new Set<string>(), current: () => true };
      const linkLines = () => logged.filter(([, m]) => m.startsWith("Hub member link"));
      options.connected(link);
      options.hold(fleetId, "replaced"); // the old link of a reconnect: no timing taken from the live link
      options.hold(fleetId, "unavailable");
      options.connected(link);
      expect(linkLines().map(([level, m, meta]) => [level, m, Object.keys(meta).sort()])).toEqual([
        ["info", "Hub member link connected", ["fleet", "fleetId", "owner"]],
        ["warn", "Hub member link held", ["code", "fleet", "fleetId", "owner"]],
        ["warn", "Hub member link held", ["code", "fleet", "fleetId", "onlineMs", "owner"]],
        ["info", "Hub member link reconnected", ["fleet", "fleetId", "offlineMs", "owner"]],
      ]);
      expect(linkLines()[2]![2]).toMatchObject({ fleetId, fleet: "Build box", owner: "carol", code: "unavailable" });
      expect(linkLines()[2]![2].onlineMs).toEqual(expect.any(Number));
      expect(linkLines()[3]![2].offlineMs).toEqual(expect.any(Number));
      const text = JSON.stringify(logged);
      for (const secret of [owner.objectId, "Carol Secret-Name", "a".repeat(64)]) expect(text).not.toContain(secret);
    } finally { spy.mockRestore(); await service.close(); }
  });

  it("M-4079: a malformed target and a throwing handler each log the remote address and an 80-character target, and the Hub keeps serving", async () => {
    const hub = await initializedHub(), http = fakeHttp(), logged: [string, string, Record<string, unknown>][] = [];
    const create = http.entry.createHubHttp.bind(http.entry);
    http.entry.createHubHttp = (deps: HubHttpDeps) => {
      const h = create(deps);
      return { ...h, handle(req: IncomingMessage, res: ServerResponse) { if (req.url?.startsWith("/hub/v1/boom")) throw new TypeError("secret=hunter2"); return h.handle(req, res); } };
    };
    const f = factory(hub.home, http.entry, { log: (level, message, meta) => { logged.push([level, message, (meta ?? {}) as Record<string, unknown>]); } });
    const service = await f.create(hub.config.hub, () => true);
    try {
      await service.start();
      const raw = (target: string) => new Promise<string>((resolve, reject) => {
        const s = tlsConnect({ host: "127.0.0.1", port: hub.webPort, servername: "hub.example.test", ca: hub.caPem }, () => s.end(`GET ${target} HTTP/1.1\r\nHost: hub.example.test\r\nConnection: close\r\n\r\n`));
        let out = ""; s.on("data", (d) => (out += d)); s.on("end", () => resolve(out.split("\r\n")[0]!)); s.on("error", reject);
      });
      expect(await raw("//a:b")).toBe("HTTP/1.1 400 Bad Request");
      expect(await raw("//a:b")).toBe("HTTP/1.1 400 Bad Request");
      expect(await raw(`/hub/v1/boom/${"p".repeat(120)}?q=Carol%20Secret-Name`)).toBe("HTTP/1.1 500 Internal Server Error");
      expect((await get(hub.webPort, "/hub/v1/ping", hub.caPem)).status).toBe(200);
      const web = logged.filter(([, m]) => m.startsWith("Hub HTTP"));
      expect(web).toEqual([
        ["info", "Hub HTTP malformed request", { remote: "127.0.0.1", target: "//a:b" }], // the repeat is folded
        ["warn", "Hub HTTP request failed", { remote: "127.0.0.1", target: `/hub/v1/boom/${"p".repeat(67)}`, cause: "TypeError" }],
      ]);
      for (const secret of ["hunter2", "Carol", "q="]) expect(JSON.stringify(logged)).not.toContain(secret);
    } finally { await service.close(); }
  });

  it("wires the sharing writer's refresh to the existing live member listener", async () => {
    const hub = await initializedHub(), http = fakeHttp(), f = factory(hub.home, http.entry);
    const service = await f.create(hub.config.hub, () => true), refresh = vi.spyOn(HubServer.prototype, "refreshAuthorization");
    try {
      await service.start(); http.state.deps!.refreshAuthorization!();
      expect(refresh).toHaveBeenCalledExactlyOnceWith();
      expect(http.state.deps!.transport()).not.toBeNull();
    } finally { refresh.mockRestore(); await service.close(); }
  });

  it("without S3 in the build: hub-incomplete, before opening anything", async () => {
    const hub = await initializedHub();
    const f = factory(hub.home);
    await expect(f.create(hub.config.hub, () => true)).rejects.toThrow(/S3/);
    expect(f.reports.map((r) => r.code)).toEqual(["hub-incomplete"]);
    expect(existsSync(join(hub.home, "hub/hub.sqlite"))).toBe(false);
    expect(existsSync(join(hub.home, "hub/floors"))).toBe(false);
  });

  it("composes S1 + S2 + S3 + DB + audit; serves /hub/v1 on the Hub web listener; fence → unavailable; close leaves nothing listening", async () => {
    const hub = await initializedHub();
    const http = fakeHttp();
    const f = factory(hub.home, http.entry);
    let on = true;
    const service = (await f.create(hub.config.hub, () => on)) as HubMountedService & { audit: { verifyChain(): { ok: boolean } } };
    await service.start();

    // Private state set, created together.
    for (const p of ["hub/hub.sqlite", "hub/floors/transport", "hub/keys/content.key"]) expect(statSync(join(hub.home, p)).mode & 0o777, p).toBe(0o600);
    const db = new Database(join(hub.home, "hub/hub.sqlite"), { readonly: true });
    expect((db.prepare("SELECT component, version FROM hub_schema ORDER BY component").all() as { component: string }[]).map((r) => r.component)).toEqual(["company-join", "enrolment-code", "s1-transport", "s3-http", "s3-room-invitations", "s3-session-epoch", "s5-audit", "s5-audit-pending", "s5-browser-tls", "s5-directory-mount-intent", "s5-directory-settings", "s5-group-policy", "s5-group-resources", "s5-instance", "s5-member-address", "s5-member-relocation", "s5-retention", "s5-web-address", "s5-web-initialization-audit", "s7-attachments", "s90-pairing-notices"]);
    expect((db.prepare("SELECT hub_id FROM hub_instance").get() as { hub_id: string }).hub_id).toBe(hub.config.hub.hubId);
    db.close();

    // S3's deps: the sealed config (frozen), exact bind secret, live transport, issuer that really signs.
    const deps = http.state.deps!;
    expect(deps.config).toEqual({ hubId: hub.config.hub.hubId, name: "Compose Hub", memberOrigin: hub.plan.memberOrigin, webOrigin: hub.plan.webOrigin, webAliases: [], webInternal: [], deviceGates: [], administrator: ADMIN.key });
    expect(Object.isFrozen(deps.config)).toBe(true);
    expect(f.directories).toEqual([{ bindPassword: BIND }]);
    expect(deps.transport()).not.toBeNull();
    expect(deps.issuer.keyId).toMatch(/\S/);

    expect(await get(hub.webPort, "/hub/v1/ping", hub.caPem)).toEqual({ status: 200, body: JSON.stringify({ name: "Compose Hub", transport: true }) });
    expect(await get(hub.memberPort, "/hub/v1/display-name", readFileSync(join(hub.home, "hub/keys/tls-cert.pem"), "utf8")))
      .toEqual({ status: 200, body: JSON.stringify({ name: "Compose Hub" }) });
    expect((await get(hub.webPort, "/web", hub.caPem)).status).toBe(404);
    expect(await refused(hub.memberPort)).toBe(false); // S1's member listener is up

    service.fence();
    expect(deps.transport()).toBeNull();
    expect((await get(hub.webPort, "/hub/v1/ping", hub.caPem)).status).toBe(503);
    await service.close();
    expect(http.state.closed).toBe(1);
    expect(await refused(hub.webPort)).toBe(true);
    expect(await refused(hub.memberPort)).toBe(true);
    on = false;

    // Reopened: the complete set is opened, not recreated; the store keeps its state.
    const again = await factory(hub.home, fakeHttp().entry).create(hub.config.hub, () => true);
    await again.start();
    await again.close();
  });

  it("M-5838: a gated address shows only the gate on the real listener, over HTTP/1.1, HTTP/2 and an upgrade; a gate that is on never starts without its code", async () => {
    const bare = await initializedHub(), hub = await initializedHub(), OUT = "https://hub.example.org", own = `hub.example.test:${hub.webPort}`;
    for (const h of [bare, hub]) sealFixtureHub(h, { ...h.config.hub, webAliases: [OUT], webAliasGates: { [OUT]: "on" }, webInternal: ["https://office.example.test"] });
    await expect(factory(bare.home, fakeHttp().entry).create(bare.config.hub, () => true)).rejects.toThrow(/device gate/);
    let gate: { emailReady(): boolean } | undefined;
    const outside: string[] = [], service = await factory(hub.home, await import("../src/hub/runtime.js").then(m => m.S3B_HTTP_ENTRY()), { deviceGateReady: g => { gate = g; return () => { gate = undefined; }; }, internalAddressFromOutside: at => { outside.push(at); } }).create(hub.config.hub, () => true);
    await service.start();
    const { connect: h2connect } = await import("node:http2"), session = h2connect(`https://127.0.0.1:${hub.webPort}`, { ca: hub.caPem, servername: "hub.example.test" });
    try {
      expect(gate!.emailReady()).toBe(false);
      const h1 = (headers: Record<string, string | string[]>, path = "/hub/v1/session") => new Promise<string>((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port: hub.webPort, path, servername: "hub.example.test", ca: hub.caPem, agent: false, headers: headers as never }, res => { let text = ""; res.on("data", d => { text += d; }).on("end", () => resolve(`${res.statusCode} ${text}`)); });
        req.on("error", reject); req.end();
      });
      const h2 = (headers: Record<string, string>) => new Promise<string>((resolve, reject) => {
        const stream = session.request({ ":path": "/hub/v1/session", ...headers }); let status = 0, text = ""; stream.setEncoding("utf8");
        stream.on("response", x => { status = Number(x[":status"]); }).on("data", d => { text += d; }).on("end", () => resolve(`${status} ${text}`)).on("error", reject); stream.end();
      });
      const required = '401 {"code":"device-required"}', refusedName = '403 {"code":"address"}';
      expect(await h1({ Host: "hub.example.org" })).toBe(required); expect(await h2({ ":authority": "hub.example.org" })).toBe(required); expect(await h2({ ":authority": "HUB.example.org:443", host: "hub.example.org" })).toBe(required);
      for (const name of [own, "office.example.test"]) { expect(await h1({ Host: name })).toMatch(/^200 /); expect(await h2({ ":authority": name })).toMatch(/^200 /); }
      expect(await h2({ ":authority": own, host: "hub.example.org" })).toBe(refusedName); expect(await h2({ ":authority": own, "cf-ray": "x" })).toBe(refusedName);
      expect(await h1({ Host: "hub.example.org" }, `https://${own}/hub/v1/session`)).toBe(refusedName); expect(await h1({ Host: "hub.example.org." })).toBe(refusedName);
      expect(outside).toEqual([]); expect(await h1({ Host: "office.example.test", "X-Forwarded-For": "203.0.113.9" })).toMatch(/^200 /); expect(outside).toEqual(["https://office.example.test"]);
      const upgrade = (name: string) => new Promise<string>(resolve => {
        const req = request({ host: "127.0.0.1", port: hub.webPort, path: "/hub/v1/agents/connect", servername: "hub.example.test", ca: hub.caPem, agent: false, headers: { Host: name, Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==" } });
        req.on("response", res => { res.resume(); resolve(`${res.statusCode}`); }).on("upgrade", (_res, socket) => { socket.destroy(); resolve("open"); }).on("error", () => resolve("closed")); req.end();
      });
      expect(await upgrade("hub.example.org")).toBe("closed");
    } finally { session.destroy(); await service.close(); }
    expect(gate).toBeUndefined();
  });

  it("refuses partial or foreign state and a missing bind secret — nothing recreated, nothing left open", async () => {
    const hub = await initializedHub();
    const first = await factory(hub.home, fakeHttp().entry).create(hub.config.hub, () => true);
    await first.close();

    const floor = join(hub.home, "hub/floors/transport");
    const floorText = readFileSync(floor);
    unlinkSync(floor);
    const partial = factory(hub.home, fakeHttp().entry);
    await expect(partial.create(hub.config.hub, () => true)).rejects.toThrow(/partial/);
    expect(partial.reports[0]!.code).toBe("hub-state-mismatch");
    expect(existsSync(floor)).toBe(false);
    writeFileSync(floor, floorText, { mode: 0o600 });

    const db = new Database(join(hub.home, "hub/hub.sqlite"));
    db.prepare("UPDATE hub_instance SET hub_id = 'someone-else'").run();
    db.close();
    const foreign = factory(hub.home, fakeHttp().entry);
    await expect(foreign.create(hub.config.hub, () => true)).rejects.toThrow(/another Hub/);
    expect(foreign.reports[0]!.code).toBe("hub-state-mismatch");
    const db2 = new Database(join(hub.home, "hub/hub.sqlite"));
    db2.prepare("UPDATE hub_instance SET hub_id = ?").run(hub.config.hub.hubId as string);
    db2.close();

    unlinkSync(join(hub.home, "hub/secrets/directory-bind"));
    const secret = factory(hub.home, fakeHttp().entry);
    await expect(secret.create(hub.config.hub, () => true)).rejects.toThrow(/bind secret/);
    expect(secret.reports[0]!.code).toBe("hub-directory-secret");
    // No listener started; discard only these unclaimed fixture reservations before probing.
    await hub.ports.release(hub.memberPort); await hub.ports.release(hub.webPort);
    expect(await refused(hub.memberPort)).toBe(true);
    expect(await refused(hub.webPort)).toBe(true);
  });
});

describe.skipIf(process.platform === "win32")("Hub runtime (S5b lifecycle)", () => {
  it("creates a room assistant only for a mounted Hub, passes both ports, and joins its fenced close", async () => {
    const hub = await initializedHub(), http = fakeHttp();
    let release!: () => void;
    const held = new Promise<void>(yes => { release = yes; });
    const provider = new RoomAssistantService({ store: { load: async () => null, save: async () => {} },
      host: { start: async () => { throw Error("This disabled fixture never launches a worker"); } }, backends: () => [] });
    const originalClose = provider.close.bind(provider);
    const close = vi.spyOn(provider, "close").mockImplementation(() => { void originalClose(); return held; });
    const create = vi.fn(() => provider);
    const runtime = new HubRuntime({ home: hub.home, log: () => {}, components: { http: async () => http.entry }, roomAssistant: create });
    try {
      await runtime.apply({}); expect(create).not.toHaveBeenCalled();
      await runtime.apply(hub.config);
      expect(runtime.serverHealth(hub.config.hub)).toBe("ready");
      expect(create).toHaveBeenCalledTimes(1);
      expect(http.state.deps!.roomAssistant).toBe(provider);
      expect(http.state.deps!.assistantAdmin).toBe(provider);
      runtime.fence(); expect(close).toHaveBeenCalled();
      const finished = vi.fn(), drain = runtime.close().then(finished);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(finished).not.toHaveBeenCalled();
      release(); await drain;
      expect(finished).toHaveBeenCalledTimes(1);
    } finally { release(); await runtime.close(); }
  });

  it("off means off: the switch check and the view need no Hub state", () => {
    expect(hubSwitchesOn({})).toBe(false);
    expect(hubSwitchesOn({ hub: { enabled: "true" }, hub_member: { enabled: 1 } })).toBe(false);
    expect(hubSwitchesOn({ hub_member: { enabled: true } })).toBe(true);
    expect(effectiveHubView({ hub: { enabled: false, name: "x" } })).toBe(effectiveHubView({}));
  });

  it("mounts a sealed Hub; without S3 it holds hub-incomplete; an edit after sealing holds hub-unsealed; off clears", async () => {
    const hub = await initializedHub();
    const holds: (readonly HubHold[])[] = [];
    const runtime = new HubRuntime({ home: hub.home, log: () => {}, components: {}, onHoldsChanged: (h) => holds.push(h) });
    await runtime.apply(hub.config);
    expect(runtime.currentHolds()).toMatchObject([{ side: "server", code: "hub-incomplete" }]);
    await runtime.apply({ hub: { ...hub.config.hub, name: "Edited by hand" } });
    expect(runtime.currentHolds()).toMatchObject([{ side: "server", code: "hub-unsealed" }]);
    await runtime.apply({});
    expect(runtime.currentHolds()).toEqual([]);
    await runtime.close();
  });

  it("with S3 present: serves, a same-config reload is a no-op, a change fences before it closes, stop closes everything", async () => {
    const hub = await initializedHub();
    const http = fakeHttp();
    const runtime = new HubRuntime({ home: hub.home, log: () => {}, components: { http: async () => http.entry } });
    expect(runtime.serverHealth(hub.config.hub)).toBe("starting");
    await runtime.apply(hub.config);
    expect(runtime.serverHealth(hub.config.hub)).toBe("ready");
    expect(runtime.currentHolds()).toEqual([]);
    expect((await get(hub.webPort, "/hub/v1/ping", hub.caPem)).status).toBe(200);
    const deps = http.state.deps;
    await runtime.apply(structuredClone(hub.config));
    expect(http.state.deps).toBe(deps); // unchanged view: nothing rebuilt
    runtime.fence();
    expect(deps!.transport()).toBeNull(); // synchronous
    await runtime.close();
    expect(http.state.closed).toBe(1);
    expect(await refused(hub.webPort)).toBe(true);
    expect(await refused(hub.memberPort)).toBe(true);
    await runtime.apply(hub.config); // after stop: ignored
    expect(await refused(hub.webPort)).toBe(true);
  });

  it("serializes applies: overlapping calls collapse to the newest configuration; the member side holds until S4", async () => {
    const created: string[] = [];
    const events: string[] = [];
    const service = (name: string): HubMountedService => ({
      start: async () => { events.push(`start ${name}`); },
      fence: () => { events.push(`fence ${name}`); },
      close: async () => { events.push(`close ${name}`); },
    });
    const runtime = new HubRuntime({
      home: "/nonexistent",
      log: () => {},
      createMember: async (cfg) => {
        created.push(String(cfg.label));
        return service(String(cfg.label));
      },
    });
    const a = runtime.apply({ hub_member: { enabled: true, label: "a" } });
    void runtime.apply({ hub_member: { enabled: true, label: "b" } });
    await runtime.apply({ hub_member: { enabled: true, label: "c" } });
    await a;
    // "a" was revoked when "b" arrived (before its factory ran) and "b" when "c" arrived: only the newest is built.
    expect(created).toEqual(["c"]);
    expect(events).toEqual(["start c"]);
    await runtime.close();
    expect(events.at(-1)).toBe("close c");

    const s4less = new HubRuntime({ home: "/nonexistent", log: () => {} });
    await s4less.apply({ hub_member: { enabled: true } });
    expect(s4less.currentHolds()).toMatchObject([{ side: "member", code: "hub-incomplete" }]);
    await s4less.close();
  });
});

describe.skipIf(process.platform === "win32")("review #3113 regressions (lifecycle and cleanup)", () => {
  function gate() {
    let open!: () => void;
    const promise = new Promise<void>((r) => (open = r));
    return { promise, open };
  }

  for (const held of ["factory", "start"] as const) {
    it(`P2: a changed configuration fences at once while the ${held} is held; the held service never starts`, async () => {
      const hub = await initializedHub();
      const g = gate();
      const entered = gate();
      let current: (() => boolean) | undefined;
      const events: string[] = [];
      const runtime = new HubRuntime({
        home: hub.home,
        log: () => {},
        createServer: async (_cfg, cur) => {
          current = cur;
          entered.open();
          if (held === "factory") await g.promise;
          return {
            start: async () => { events.push("start"); if (held === "start") await g.promise; },
            fence: () => events.push("fence"),
            close: async () => { events.push("close"); },
          };
        },
      });
      const first = runtime.apply(hub.config);
      await entered.promise;
      if (held === "start") await new Promise((r) => setTimeout(r, 10));
      void runtime.apply({}); // switched off while held
      expect(current!()).toBe(false); // synchronously revoked
      g.open();
      await first;
      await runtime.apply({});
      if (held === "factory") expect(events).not.toContain("start");
      expect(events).toContain("close");
      await runtime.close();
    });
  }

  it("P2: an unconfirmed cleanup is reported, keeps its owner, blocks a replacement, and is retried", async () => {
    const hub = await initializedHub();
    let failClose = true;
    const http = fakeHttp();
    const entry: HubHttpEntry = {
      ...http.entry,
      createHubHttp(deps) {
        const inner = http.entry.createHubHttp(deps);
        return { ...inner, close: async () => { if (failClose) throw new Error("S3 still draining"); await inner.close(); } };
      },
    };
    const f = factory(hub.home, entry);
    const service = await f.create(hub.config.hub, () => true);
    await service.start();
    await expect(service.close()).rejects.toThrow(/unconfirmed/);
    expect(await refused(hub.webPort)).toBe(true); // closed before the failing step
    expect(await refused(hub.memberPort)).toBe(true);
    failClose = false;
    await service.close(); // retried from the failed step
    expect(http.state.closed).toBe(1);

    // A factory that fails and cannot clean up blocks the next creation until its cleanup succeeds.
    let s3Fails = true, directoryCloseFails = true;
    const reports: string[] = [];
    const ok = fakeHttp();
    const flaky = createHubServerFactory({
      home: hub.home,
      components: { http: async () => ({ ...ok.entry, createHubHttp: (deps) => { if (s3Fails) throw new Error("S3 failed to build"); return ok.entry.createHubHttp(deps); } }) },
      createDirectory: () => ({ realm: "corp", signIn: async () => ({ ok: false, reason: "unavailable" }), checkEligibility: async () => ({ eligible: false, reason: "unavailable" }),
        close: async () => { if (directoryCloseFails) throw new Error("directory client stuck"); } }),
      report: (code) => reports.push(code),
      log: () => {},
    });
    await expect(flaky(hub.config.hub, () => true)).rejects.toThrow(/unconfirmed.*directory client stuck/);
    expect(reports.at(-1)).toBe("service-unavailable");
    s3Fails = false;
    await expect(flaky(hub.config.hub, () => true)).rejects.toThrow(/directory client stuck/); // still blocked
    directoryCloseFails = false;
    const recovered = await flaky(hub.config.hub, () => true); // cleanup confirmed first, then a fresh service
    await recovered.start();
    expect((await get(hub.webPort, "/hub/v1/ping", hub.caPem)).status).toBe(200);
    await recovered.close();
  });
});

describe.skipIf(process.platform === "win32")("review #3113 round 2: a failed creation's leftover is drained on Off and Stop", () => {
  function brokenRuntime(home: string, state: { closeFails: boolean; closes: number }) {
    return new HubRuntime({
      home,
      log: () => {},
      components: { http: async () => ({ ...fakeHttp().entry, createHubHttp: () => { throw new Error("S3 failed to build"); } }) },
      createDirectory: () => ({
        realm: "corp",
        signIn: async () => ({ ok: false, reason: "unavailable" }),
        checkEligibility: async () => ({ eligible: false, reason: "unavailable" }),
        close: async () => {
          state.closes += 1;
          if (state.closeFails) throw new Error("directory client stuck");
        },
      }),
    });
  }

  for (const how of ["off", "stop"] as const) {
    it(`${how}: a recoverable leftover is cleaned up; a still-failing one stays owned and held`, async () => {
      const hub = await initializedHub();
      const state = { closeFails: true, closes: 0 };
      const runtime = brokenRuntime(hub.home, state);
      await runtime.apply(hub.config);
      expect(runtime.currentHolds()).toMatchObject([{ side: "server", code: "service-unavailable" }]);
      expect(state.closes).toBe(1);

      // Still failing: Off keeps it held; Stop rejects and keeps it held.
      if (how === "off") {
        await runtime.apply({});
        expect(runtime.currentHolds()).toMatchObject([{ side: "server", code: "service-unavailable" }]);
      } else {
        await expect(runtime.close()).rejects.toThrow(/directory client stuck/);
        expect(runtime.currentHolds()).toMatchObject([{ side: "server", code: "service-unavailable" }]);
      }
      expect(state.closes).toBe(2);

      // Healthy again: the same leftover is drained (the directory closes, then the DB under it).
      state.closeFails = false;
      if (how === "off") {
        await runtime.apply({ hub: { enabled: false } }); // a changed view: applied again, drained
        expect(runtime.currentHolds()).toEqual([]);
        await runtime.close();
      } else {
        await runtime.close();
      }
      expect(state.closes).toBe(3);
      // The DB handle is released: a fresh complete open works and the file is not locked by a leftover writer.
      const db = new Database(join(hub.home, "hub/hub.sqlite"));
      db.exec("BEGIN IMMEDIATE; ROLLBACK;");
      db.close();
    });
  }
});

describe.skipIf(process.platform === "win32")("S5b PR 2: the real Hub web service (S3b) is the default", () => {
  it("a sealed, enabled Hub serves S3b's session API, the Hub-only shell and its assets over TLS; nothing else", async () => {
    const hub = await initializedHub();
    const runtime = new HubRuntime({ home: hub.home, log: () => {} });
    await runtime.apply(hub.config);
    expect(runtime.currentHolds()).toEqual([]);
    const session = await get(hub.webPort, "/hub/v1/session", hub.caPem);
    const shell = await get(hub.webPort, "/web", hub.caPem);
    const panel = await get(hub.webPort, "/ui/js/panel-hub.js", hub.caPem);
    const fleetModule = await get(hub.webPort, "/ui/js/app.js", hub.caPem);
    const unknown = await get(hub.webPort, "/api/status", hub.caPem);
    expect(session).toEqual({ status: 200, body: JSON.stringify({ signedIn: false, hub: { name: "Compose Hub" } }) });
    expect(shell.status).toBe(200);
    expect(shell.body).toContain('data-hub="hub"');
    expect(panel.status).toBe(200);
    expect(fleetModule.status).toBe(404); // the fleet's own modules are not on the Hub listener
    expect(unknown.status).toBe(404);
    await runtime.close();
    expect(await refused(hub.webPort)).toBe(true);
  });
});

describe.skipIf(process.platform === "win32")("Hub start clears stale agent catalogs (S-345 / S-347)", () => {
  it("a row an earlier build left in hub_agent_catalogs is deleted when the factory starts, and logged once", async () => {
    const hub = await initializedHub(), real = await import("../src/hub/runtime.js").then(m => m.S3B_HTTP_ENTRY());
    const logs: string[] = [];
    const boot = async () => {
      const f = factory(hub.home, real, { log: (_level, message) => { logs.push(message); } });
      const service = await f.create(hub.config.hub, () => true); await service.start(); await service.close();
    };
    await boot();
    expect(logs).not.toContain("Hub agent catalogs: cleared rows from an earlier version");
    const db = new Database(join(hub.home, "hub/hub.sqlite"));
    try { db.prepare("INSERT INTO hub_agent_catalogs VALUES(?,?,?,?,?,?)").run(randomUUID(), "corp:owner", 1, "r1", "{}", 1); } finally { db.close(); }
    await boot();
    expect(logs.filter(m => m === "Hub agent catalogs: cleared rows from an earlier version")).toHaveLength(1);
    expect(logs).not.toContain("Hub agent catalogs: clearing skipped");
    const after = new Database(join(hub.home, "hub/hub.sqlite"));
    try { expect(after.prepare("SELECT COUNT(*) n FROM hub_agent_catalogs").get()).toEqual({ n: 0 }); } finally { after.close(); }
  });
});

describe.skipIf(process.platform === "win32")("Hub retention composition", () => {
  it("retains a pending request hint and anchor, refuses retired protection, and purges after expiry", async () => {
    const hub = await initializedHub(), real = await import("../src/hub/runtime.js").then(m => m.S3B_HTTP_ENTRY());
    let at = Date.now(), deps!: HubHttpDeps, http!: HubHttp, control!: import("../src/hub/retention.js").HubRetentionControl, warnings = 0;
    const people = [ADMIN, NOTICE_READER];
    const entry: HubHttpEntry = { ...real, createHubHttp(input) { deps = input; http = real.createHubHttp(input); return http; } };
    const f = factory(hub.home, entry, { now: () => at, retentionEveryMs: 20, retentionReady(value) { control = value; return () => {}; },
      log: (_level, message) => { if (message === "Hub retention could not run") warnings++; },
      createDirectory: () => ({ realm: "corp", signIn: async (login, password) => {
        const person = people.find(p => p.login === login); return person && password === "Dummy-browser-only" ? { ok: true, person } : { ok: false, reason: "invalid-credentials" };
      }, checkEligibility: async key => { const person = people.find(p => p.key.realm === key.realm && p.key.objectId === key.objectId); return person ? { eligible: true, person } : { eligible: false, reason: "disabled" }; }, close: async () => {} }) });
    const service = await f.create(hub.config.hub, () => true);
    try {
      await service.start(); expect(http.retainedContentRefs).toBeTypeOf("function");
      const browser = await directoryBrowser(hub, undefined, { login: ADMIN.login, password: "Dummy-browser-only" });
      expect(browser.json.features).toContain("room-owner-requests-v1");
      expect(browser.json.features).toContain("room-agent-discovery-v1");
      const headers = { "X-AgEnD-Hub-CSRF": browser.json.csrf };
      const room = await directoryBrowser(hub, browser.cookie, { name: "Example project" }, "/hub/v1/rooms", { headers });
      const made = await directoryBrowser(hub, browser.cookie, { owner: personKeyString(NOTICE_READER.key), note: "Protected request hint", idempotencyKey: randomUUID() }, `/hub/v1/rooms/${room.json.room.id}/agent-requests`, { headers });
      expect(made.status).toBe(200);
      const refs = http.retainedContentRefs!(); expect(refs).toHaveLength(1);
      const noise = deps.uow.atomic(tx => { const ref = deps.content.put(tx, { question: "Unrelated old content" });
        deps.audit.append(tx, { id: randomUUID(), sequence: 0, at, requestId: randomUUID(), actor: { kind: "local-host" }, action: "example.content", result: "completed", policyVersion: 0, contentRef: ref }); return ref; });
      control.update({ contentDays: 1, eventDays: 1, revision: control.read().revision }, () => true);
      const provider = http.retainedContentRefs!;
      http.retainedContentRefs = () => { throw Error("Retired provider"); };
      at += 2 * 86_400_000;
      await vi.waitFor(() => expect(warnings).toBeGreaterThan(0));
      expect(deps.content.get(noise)).toEqual({ question: "Unrelated old content" });
      http.retainedContentRefs = provider;
      await vi.waitFor(() => expect(deps.content.get(noise)).toBeUndefined());
      expect(deps.content.get(refs[0]!)).toEqual({ question: "Protected request hint" });
      deps.uow.atomic(tx => { expect(hubTxDatabase(tx).prepare("SELECT id FROM hub_audit WHERE content_ref=?").get(refs[0])).toBeTruthy(); });
      at += 6 * 86_400_000;
      await vi.waitFor(() => expect(deps.content.get(refs[0]!)).toBeUndefined());
      deps.uow.atomic(tx => { expect(hubTxDatabase(tx).prepare("SELECT id FROM hub_audit WHERE content_ref=?").get(refs[0])).toBeUndefined(); });
    } finally { await service.close(); }
  });
  it("refuses a request-enabled entry with no protected retention port before publishing listeners", async () => {
    const hub = await initializedHub(), real = await import("../src/hub/runtime.js").then(m => m.S3B_HTTP_ENTRY());
    let closed = 0;
    const entry: HubHttpEntry = { ...real, createHubHttp(deps) { const http = real.createHubHttp(deps); return { ...http, retainedContentRefs: undefined, close: async () => { closed++; await http.close(); } }; } };
    await expect(factory(hub.home, entry).create(hub.config.hub, () => true)).rejects.toThrow("protected content retention");
    expect(closed).toBe(1);
    // Factory construction refused before either listener claimed its reservation.
    await hub.ports.release(hub.memberPort); await hub.ports.release(hub.webPort);
    expect(await refused(hub.webPort)).toBe(true);
  });
  it("uses the saved policy at the next purge without changing the sealed initialization, then preserves it on reopen", async () => {
    const hub = await initializedHub(), http = fakeHttp();
    const originalSeal = readFileSync(join(hub.home, "hub/init-manifest.json"), "utf8");
    const registered: { control?: import("../src/hub/retention.js").HubRetentionControl } = {};
    const f = factory(hub.home, http.entry, { retentionEveryMs: 20, retentionReady(control) {
      registered.control = control; return () => { delete registered.control; };
    } });
    const service = await f.create(hub.config.hub, () => true);
    let db: Database.Database | undefined;
    try {
      await service.start();
      const control = registered.control!;
      expect(control.read()).toEqual({ contentDays: 30, eventDays: 180, revision: 1 });
      const ref = await http.state.deps!.uow.atomic(tx => http.state.deps!.content.put(tx, { question: "old fixture content" }));
      db = new Database(join(hub.home, "hub/hub.sqlite"));
      db.prepare("UPDATE hub_audit_content SET created_at=? WHERE ref=?").run(Date.now() - 20 * 86_400_000, ref);
      await new Promise(resolve => setTimeout(resolve, 55));
      expect(db.prepare("SELECT count(*) n FROM hub_audit_content WHERE ref=?").get(ref)).toEqual({ n: 1 });
      control.update({ contentDays: 7, eventDays: 30, revision: 1 }, () => true);
      for (let i = 0; i < 50 && (db.prepare("SELECT count(*) n FROM hub_audit_content WHERE ref=?").get(ref) as any).n; i++)
        await new Promise(resolve => setTimeout(resolve, 10));
      expect(db.prepare("SELECT count(*) n FROM hub_audit_content WHERE ref=?").get(ref)).toEqual({ n: 0 });
      expect(readFileSync(join(hub.home, "hub/init-manifest.json"), "utf8")).toBe(originalSeal);
      service.fence(); expect(() => control.read()).toThrow("unavailable");
    } finally { db?.close(); await service.close(); }
    expect(registered.control).toBeUndefined();
    const again = await f.create(hub.config.hub, () => true);
    try { await again.start(); expect(registered.control!.read()).toEqual({ contentDays: 7, eventDays: 30, revision: 2 }); }
    finally { await again.close(); }
  });
  it("M-5135: the first purge runs shortly after start, also after a restart before 24 h (the daily timer alone never got there)", async () => {
    const hub = await initializedHub(), http = fakeHttp();
    const registered: { control?: import("../src/hub/retention.js").HubRetentionControl } = {};
    // Daily as in production; only the first run is brought forward.
    const f = factory(hub.home, http.entry, { retentionFirstMs: 20, retentionReady(control) { registered.control = control; return () => { delete registered.control; }; } });
    const oldContent = async () => {
      const ref = await http.state.deps!.uow.atomic(tx => http.state.deps!.content.put(tx, { question: "old fixture content" }));
      const raw = new Database(join(hub.home, "hub/hub.sqlite"));
      try { raw.prepare("UPDATE hub_audit_content SET created_at=? WHERE ref=?").run(Date.now() - 40 * 86_400_000, ref); } finally { raw.close(); }
      return ref;
    };
    const count = (ref: string) => { const raw = new Database(join(hub.home, "hub/hub.sqlite"));
      try { return (raw.prepare("SELECT count(*) n FROM hub_audit_content WHERE ref=?").get(ref) as { n: number }).n; } finally { raw.close(); } };
    for (const round of [1, 2]) {
      const service = await f.create(hub.config.hub, () => true);
      try {
        await service.start();
        const ref = await oldContent();                                  // 40 days old; the default policy keeps 30
        expect(registered.control!.read().contentDays).toBe(30);
        await vi.waitFor(() => expect(count(ref), `round ${round}`).toBe(0));
      } finally { await service.close(); }
    }
  });
  it("M-5135: a new Hub database gives purged space back to the disk (auto_vacuum INCREMENTAL)", async () => {
    const hub = await initializedHub(), http = fakeHttp();
    expect(existsSync(join(hub.home, "hub/hub.sqlite"))).toBe(false);      // the server creates it at its first start
    const service = await factory(hub.home, http.entry).create(hub.config.hub, () => true);
    try { await service.start(); } finally { await service.close(); }
    const raw = new Database(join(hub.home, "hub/hub.sqlite"), { fileMustExist: true });
    try { expect(raw.pragma("auto_vacuum", { simple: true })).toBe(2); } finally { raw.close(); }
  });
  it("exposes the composed policy only through the running host runtime and removes it on close", async () => {
    const hub = await initializedHub(), http = fakeHttp();
    const runtime = new HubRuntime({ home: hub.home, log: () => {}, components: { http: async () => http.entry },
      createDirectory: () => ({ realm: "corp", signIn: async () => ({ ok: false, reason: "unavailable" }),
        checkEligibility: async () => ({ eligible: false, reason: "unavailable" }), close: async () => {} }) });
    expect(runtime.retentionSettings()).toBeNull();
    expect(runtime.browserCertificateSettings()).toBeNull();
    try {
      await runtime.apply(hub.config);
      const control = runtime.retentionSettings()!; expect(control.read().revision).toBe(1);
      expect(runtime.browserCertificateSettings()!.read().selected.fingerprint256).toMatch(/:/);
      runtime.fence(); expect(() => control.read()).toThrow("unavailable");
    } finally { await runtime.close(); }
    expect(runtime.retentionSettings()).toBeNull();
    expect(runtime.browserCertificateSettings()).toBeNull();
  });
  // #3298 S-89 (#3372 N2, Fable G2): the factory → runtime step of "the Settings row only when this Hub has group permissions".
  it.each([[[] as string[], false], [["group-policy-v1"], true]])("an http entry reporting %j: groupPermissionsAvailable() is %s while running, false after close", async (features, on) => {
    const hub = await initializedHub(), http = fakeHttp();
    const entry: HubHttpEntry = { ...http.entry, createHubHttp: (deps) => ({ ...http.entry.createHubHttp(deps), features }) };
    const runtime = new HubRuntime({ home: hub.home, log: () => {}, components: { http: async () => entry },
      createDirectory: () => ({ realm: "corp", signIn: async () => ({ ok: false, reason: "unavailable" }),
        checkEligibility: async () => ({ eligible: false, reason: "unavailable" }), close: async () => {} }) });
    expect(runtime.groupPermissionsAvailable()).toBe(false);
    try {
      await runtime.apply(hub.config);
      expect(runtime.groupPermissionsAvailable()).toBe(on);
    } finally { await runtime.close(); }
    expect(runtime.groupPermissionsAvailable()).toBe(false);                     // the withdraw ran on teardown
  });
});


describe.skipIf(process.platform === "win32")("browser certificate composition", () => {
  it("changes the real HTTPS certificate, preserves the member identity and init seal, and reopens the selected pair", async () => {
    const hub = await initializedHub(), http = fakeHttp();
    const seal = readFileSync(join(hub.home, "hub/init-manifest.json"), "utf8");
    const memberKey = readFileSync(join(hub.home, "hub/keys/issuer-key.pem"), "utf8");
    const memberTls = readFileSync(join(hub.home, "hub/keys/tls-cert.pem"), "utf8"), memberIdentity = readFileSync(join(hub.home, "hub/keys/identity.json"), "utf8");
    let control: import("../src/hub/browser-certificate.js").HubBrowserCertificateControl | null = null;
    const f = factory(hub.home, http.entry, { browserCertificateReady(c) { control = c; return () => { control = null; }; } });
    const first = await f.create(hub.config.hub, () => true);
    let fingerprint = "", selectedPem = "";
    try {
      await first.start();
      const c = control!, before = c.read(); expect(before.restartRequired).toBe(false);
      const p = await c.prepare({ mode: "generate", revision: before.revision }, "owner", () => true);
      fingerprint = p.certificate.fingerprint256;
      const after = c.apply({ reference: p.reference, revision: p.revision }, "owner", () => true);
      expect(after).toMatchObject({ activeFingerprint256: fingerprint, restartRequired: false });
      selectedPem = JSON.parse(readFileSync(join(hub.home, "hub/web-tls/versions", p.reference, "material.json"), "utf8")).cert;
      // Verification stays enabled; the new certificate itself is this scratch client's explicit trust anchor.
      expect((await get(hub.webPort, "/hub/v1/ping", selectedPem)).status).toBe(200);
      await expect(get(hub.webPort, "/hub/v1/ping", hub.caPem)).rejects.toThrow();
      expect(readFileSync(join(hub.home, "hub/init-manifest.json"), "utf8")).toBe(seal);
      expect(readFileSync(join(hub.home, "hub/keys/issuer-key.pem"), "utf8")).toBe(memberKey);
      expect(readFileSync(join(hub.home, "hub/keys/tls-cert.pem"), "utf8")).toBe(memberTls);
      expect(readFileSync(join(hub.home, "hub/keys/identity.json"), "utf8")).toBe(memberIdentity);
    } finally { await first.close(); }
    expect(control).toBeNull();
    const second = await f.create(hub.config.hub, () => true);
    try {
      await second.start(); expect(control!.read()).toMatchObject({ activeFingerprint256: fingerprint, restartRequired: false });
      expect((await get(hub.webPort, "/hub/v1/ping", selectedPem)).status).toBe(200);
    } finally { await second.close(); }
  });
});

/** Actual S3 HTTPS + the existing writer; driver is inert and never contacts a real directory. */
/** M-4150: the Hub holds no directory answer for this person (as after a settings save): their next check reads it. */
const forgetKept = (r: { deps: HubHttpDeps }, key: { realm: string; objectId: string }) =>
  r.deps.uow.atomic(tx => { hubTxDatabase(tx).prepare("UPDATE hub_people SET status='unknown' WHERE person=?").run(`${key.realm}/${key.objectId}`); });
async function directoryRuntimeRig(wrap: (http: HubHttp, deps: HubHttpDeps) => HubHttp = http => http,
  options: { people?: Array<typeof ADMIN>; noGroupHttp?: boolean; noDirectoryNotices?: boolean; roleSettings?: boolean; now?: () => number;
    beforeStart?: (hub: Awaited<ReturnType<typeof initializedHub>>) => Promise<void>;
    directorySettings?: () => Promise<HubDirectorySettingsControl> } = {}) {
  const hub = await initializedHub();
  const real = await import("../src/hub/runtime.js").then(m => m.S3B_HTTP_ENTRY());
  let runtime: HubRuntime, writer: ReturnType<typeof createHubSettingsWriter>, crash: string | undefined, lastDeps: HubHttpDeps | undefined, lastHttp: HubHttp;
  let atStage: (() => void) | undefined;
  let creates = 0, eligibility = 0, signInGate: (() => Promise<void>) | undefined;
  let borrowed: HubDirectorySettingsDecision | null = null, refuseNextDirectory = false, refuseAllDirectories = false, coldBorrows = 0;
  const people = [ADMIN, ...options.people ?? []];
  const entry: HubHttpEntry = { ...real, ...(options.roleSettings === false ? { roleSettingsV1: undefined } : {}), createHubHttp(deps) {
    lastDeps = { ...deps, ...(options.noGroupHttp ? { groupHttp: undefined } : {}), ...(options.noDirectoryNotices ? { directoryNotices: undefined } : {}) };
    lastHttp = wrap(real.createHubHttp(lastDeps), lastDeps); return lastHttp;
  } };
  const build = (http: () => Promise<HubHttpEntry> = async () => entry, readConfig = () => hub.config) => {
    hub.config = yaml.load(readFileSync(join(hub.home, "fleet.yaml"), "utf8")) as typeof hub.config;
    writer = createHubSettingsWriter({ home: hub.home, now: options.now, readHub: () => hub.config.hub,
      directoryDecision: () => borrowed ?? runtime?.directoryDecision() ?? null,
      saveHub(patches) {
        const next = structuredClone(hub.config.hub);
        for (const patch of patches) { if (patch.remove) delete next[patch.path[1]!]; else next[patch.path[1]!] = patch.value; }
        hub.config.hub = next;
        atomicWriteFileSync(join(hub.home, "fleet.yaml"), yaml.dump(hub.config), { mode: 0o600 });
      },
      step(point) { if (point === "staged") { const action = atStage; atStage = undefined; action?.(); } if (point === crash) { crash = undefined; throw Error(`stop:${point}`); } },
    });
    runtime = new HubRuntime({ home: hub.home, log: () => {}, components: { http }, settingsWriter: writer, now: options.now, readConfig,
      ...(options.directorySettings ? { directorySettings: options.directorySettings } : {}),
      createDirectory: config => { creates++; if (refuseAllDirectories || refuseNextDirectory && config.url === "ldaps://next.example.test") throw Error("owned replacement mount refusal");
        return { realm: "corp", signIn: async (login, password) => {
          await signInGate?.();
          const person = people.find(p => p.login === login);
          return person && password === "Dummy-browser-only" ? { ok: true, person } : { ok: false, reason: "invalid-credentials" };
        },
        checkEligibility: async key => { eligibility++; const person = people.find(p => p.key.realm === key.realm && p.key.objectId === key.objectId);
          return person ? { eligible: true, person } : { eligible: false, reason: "disabled" }; }, close: async () => {} }; } });
    return runtime;
  };
  try {
    build();
    await options.beforeStart?.(hub);
    await runtime!.apply(hub.config);
    expect(runtime!.serverHealth(hub.config.hub), JSON.stringify(runtime!.currentHolds())).toBe("ready");
  }
  catch (err) { await runtime!.close(); throw err; }
  const candidate = () => ({ directory: { ...(hub.config.hub.directory as import("../src/hub/directory/config.js").HubDirectoryConfig), url: "ldaps://next.example.test" },
    bindPassword: "Dummy-next-bind-only", changes: ["server", "secret"] as const,
    recipients: [{ kind: "host" as const, sink: "owner-needs-you" }, { kind: "person" as const, person: ADMIN.key }] });
  const actor = { kind: "host-owner" as const, sessionId: "owned-host-session", requestId: randomUUID() };
  const commit = (point?: string, recoveryDeadline?: number) => {
    const mounted = runtime!.directorySettings()!, draft = writer!.directory!.prepare({ ...candidate(), changes: [...candidate().changes] }, actor, mounted.current);
    crash = point; return writer!.directory!.commit(draft.ref, actor, mounted.current, undefined, recoveryDeadline);
  };
  return { hub, get runtime() { return runtime!; }, get writer() { return writer!; }, get deps() { return lastDeps!; }, get http() { return lastHttp!; },
    get creates() { return creates; }, get eligibility() { return eligibility; }, get coldBorrows() { return coldBorrows; },
    atStage(action: () => void) { atStage = action; },
    crashAt(point: string) { crash = point; },
    refuseNextDirectory() { refuseNextDirectory = true; }, refuseAllDirectories() { refuseAllDirectories = true; },
    withDecision<T>(work: (decision: HubDirectorySettingsDecision) => T): T {
      const mounted = runtime!.directoryDecision(); if (mounted) return work(mounted);
      const { settings, migrations } = hubServerDatabasePlan(hub.config.hub, entry.migrations); coldBorrows++;
      return withHubDirectoryRecovery({ home: hub.home, hubId: settings.hubId, memberOrigin: settings.memberOrigin, migrations }, decision => {
        borrowed = decision; try { return work(decision); } finally { borrowed = null; }
      });
    }, holdSignIn(gate?: () => Promise<void>) { signInGate = gate; }, entry, build, commit, candidate, actor };
}

describe.skipIf(process.platform === "win32")("Hub owner lease serving lifecycle", () => {
  it("holds the owner lease while serving and releases it after Stop", async () => {
    const r = await directoryRuntimeRig();
    try {
      expect((await get(r.hub.webPort, "/hub/v1/session", r.hub.caPem)).status).toBe(200);
      expect(() => {
        const unexpected = takeHubOwnerLease(r.hub.home);
        unexpected.release();
      }).toThrow(/Hub state is already in use/);
    } finally { await r.runtime.close(); }
    const owner = takeHubOwnerLease(r.hub.home);
    try { expect(owner.held()).toBe(true); }
    finally { owner.release(); }
  });

  it("restarts a role-enabled Hub after native streams have recorded the owner marker", async () => {
    const r = await directoryRuntimeRig();
    await r.runtime.close();
    const owner = takeHubOwnerLease(r.hub.home);
    try {
      const db = new Database(join(r.hub.home, SERVER_SET.database), { fileMustExist: true });
      try {
        // Seed the durable result of stream activation while stopped so the test also
        // runs on CI filesystems where native stream ownership cannot be enabled.
        db.exec("INSERT INTO hub_schema(component,version) VALUES ('s5-owner-lease',1)");
      } finally { db.close(); }
    } finally { owner.release(); }

    const restarted = r.build();
    try {
      await restarted.apply(r.hub.config);
      expect(restarted.serverHealth(r.hub.config.hub), JSON.stringify(restarted.currentHolds())).toBe("ready");
      const session = await directoryBrowser(r.hub, undefined, { login: ADMIN.login, password: "Dummy-browser-only" });
      expect(session).toMatchObject({ status: 200, json: { signedIn: true, admin: true } });
    } finally { await restarted.close(); }
  });
});

describe.skipIf(process.platform === "win32")("initial directory fixture port allocation", () => {
  it.each(["memberPort", "webPort"] as const)("keeps the first reserved %s through directory runtime startup", async side => {
    const blocker = createNetServer(), attempts: string[] = [];
    let r: Awaited<ReturnType<typeof directoryRuntimeRig>> | undefined;
    try {
      r = await directoryRuntimeRig(undefined, { beforeStart: async hub => {
        attempts.push(hub.home);
        const result = await new Promise<string>(resolve => {
          blocker.once("error", error => resolve((error as NodeJS.ErrnoException).code ?? "unknown"));
          blocker.listen(hub[side], "127.0.0.1", () => resolve("bound"));
        });
        expect(result).toBe("EADDRINUSE");
      } });
      expect(attempts).toEqual([r.hub.home]);
      expect(blocker.listening).toBe(false);
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("ready");
      expect((await get(r.hub.webPort, "/hub/v1/session", r.hub.caPem)).status).toBe(200);
    } finally {
      await r?.runtime.close();
      if (blocker.listening) await new Promise<void>(resolve => blocker.close(() => resolve()));
    }
  });
  it("fails once when an explicitly released web address is deliberately occupied", async () => {
    const blockers: ReturnType<typeof createNetServer>[] = [], homes: string[] = [];
    try {
      await expect(directoryRuntimeRig(undefined, { beforeStart: async hub => {
        homes.push(hub.home);
        await hub.ports.release(hub.webPort);
        const blocker = createNetServer(); blockers.push(blocker);
        await new Promise<void>((resolve, reject) => { blocker.once("error", reject); blocker.listen(hub.webPort, "127.0.0.1", resolve); });
      } })).rejects.toThrow(/EADDRINUSE.*expected 'unavailable' to be 'ready'/);
      expect(homes).toHaveLength(1); expect(blockers).toHaveLength(1);
      expect(blockers[0]!.listening).toBe(true);
    } finally {
      for (const blocker of blockers) if (blocker.listening) await new Promise<void>(resolve => blocker.close(() => resolve()));
    }
  });
  it.each(["owned directory refusal", "listen EADDRINUSE: address already in use 127.0.0.1:1"])("does not retry %s", async detail => {
    let attempts = 0;
    await expect(directoryRuntimeRig(() => { throw Error(detail); }, { beforeStart: async () => { attempts++; } })).rejects.toThrow(detail);
    expect(attempts).toBe(1);
  });
});

describe.skipIf(process.platform === "win32")("directory decision joins the mounted runtime", () => {
  it("revokes old HTTPS effects immediately but retains the same SQL participant through physical installation", async () => {
    const r = await directoryRuntimeRig(), oldConfig = structuredClone(r.hub.config.hub), old = r.runtime.directorySettings()!, source = old.source();
    try {
      const participant = r.runtime.directoryDecision();
      expect((await get(r.hub.webPort, "/hub/v1/session", r.hub.caPem)).status).toBe(200);
      const proof = createHubDirectorySettingsProof({ source: () => r.runtime.directorySettings()!.source(),
        withDirectoryRead: (person, work) => old.withDirectoryRead(person, work), writer: () => r.writer.directory!,
        createDirectory: () => ({ realm: "corp", signIn: async () => ({ ok: false, reason: "unavailable" }),
          checkEligibility: async () => ({ eligible: true, person: ADMIN }), close: async () => {} }),
        probeTls: async () => "a".repeat(64) });
      const candidate = r.candidate(), ctx = { actor: r.actor, current: () => true };
      let saved: { directoryEpoch: number };
      try {
        const draft = await proof.prepare({ ...candidate, changes: [...candidate.changes] }, ctx);
        const applying = proof.apply(draft.ref, { confirmation: draft.trust!.challenge }, ctx);
        await expect(applying).resolves.toMatchObject({ directoryEpoch: 1 });
        saved = await applying;
      } finally { proof.close(); }
      expect(saved.directoryEpoch).toBe(1); expect(r.writer.pending()).toBe(false);
      expect(source.current()).toBe(false); expect(r.runtime.directorySettings()).toBeNull();
      expect(r.runtime.directoryDecision()).toBe(participant); // Still owns the physical DB, despite logical revocation.
      expect(r.runtime.serverHealth(oldConfig)).toBe("unavailable");
      expect((await get(r.hub.webPort, "/hub/v1/session", r.hub.caPem)).status).toBe(503);
      const machine = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = request({ host: "127.0.0.1", port: r.hub.memberPort, servername: "hub.example.test",
          ca: readFileSync(join(r.hub.home, "hub/keys/tls-cert.pem")), path: "/hub/v1/join/challenge", method: "POST", agent: false,
          headers: { "Content-Type": "application/json", "Content-Length": 2 } }, res => {
          let body = ""; res.setEncoding("utf8"); res.on("data", value => { body += value; });
          res.on("end", () => resolve({ status: res.statusCode!, body }));
        });
        req.on("error", reject); req.end("{}");
      });
      // This epoch/head advance is the real writer decision, not the corruption-only direct epoch control.
      expect(machine).toEqual({ status: 503, body: JSON.stringify({ code: "unavailable" }) });
      await r.runtime.apply(r.hub.config);
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("ready");
      expect(r.runtime.directorySettings()!.source()).toMatchObject({ epoch: 1, bindPassword: "Dummy-next-bind-only", config: { url: "ldaps://next.example.test" } });
      expect(r.runtime.directoryDecision()).not.toBe(participant);
      expect((await get(r.hub.webPort, "/hub/v1/session", r.hub.caPem)).status).toBe(200);
    } finally { await r.runtime.close(); }
    expect(r.runtime.directoryDecision()).toBeNull();
  });
  it("finishes an interrupted directory decision while the old server still owns the lease", async () => {
    const r = await directoryRuntimeRig();
    try {
      const decision = r.runtime.directoryDecision();
      const creates = r.creates;
      expect(() => r.commit("directory-decision")).toThrow("stop:directory-decision");
      expect(r.runtime.directoryDecision()).toBe(decision);
      expect(r.writer.pendingDirectory()).toBe(true);
      expect(await r.runtime.recoverSettings(r.hub.config)).toBe(true);
      expect(r.runtime.directoryDecision()).toBe(decision);
      expect(r.creates).toBe(creates);
      expect(r.writer.pending()).toBe(false);
      await r.runtime.apply(r.hub.config);
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("ready");
      expect(r.runtime.directorySettings()!.source().epoch).toBe(1);
    } finally { await r.runtime.close(); }
  });
  it.each(["staged", "directory-decision", "directory-secret", "manifest", "config"])("cold-recovers %s before any new listener or directory client", async point => {
    const r = await directoryRuntimeRig();
    try {
      expect(() => r.commit(point)).toThrow(`stop:${point}`); await r.runtime.close();
      const creates = r.creates; r.build();
      expect(r.writer.pendingDirectory()).toBe(true); expect(r.runtime.directoryDecision()).toBeNull();
      await r.runtime.apply(r.hub.config);
      expect(r.creates).toBe(creates); expect(await refused(r.hub.webPort)).toBe(true);
      expect(await r.runtime.recoverSettings(r.hub.config)).toBe(true);
      expect(r.creates).toBe(creates); expect(r.runtime.directoryDecision()).toBeNull();
      expect(r.writer.pending()).toBe(false);
      await r.runtime.apply(r.hub.config);
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("ready");
      expect(r.runtime.directorySettings()!.source().epoch).toBe(point === "staged" ? 0 : 1);
      expect((await get(r.hub.webPort, "/hub/v1/session", r.hub.caPem)).status).toBe(200);
    } finally { await r.runtime.close(); }
  });
  it("a lost authority row holds before creation, and direct apply cannot bypass recovery or recreate it", async () => {
    const r = await directoryRuntimeRig();
    try {
      expect(() => r.commit("directory-decision")).toThrow(); await r.runtime.close();
      const db = new Database(join(r.hub.home, SERVER_SET.database)); db.exec("DELETE FROM hub_settings_head"); db.close();
      const creates = r.creates; r.build();
      await expect(r.runtime.recoverSettings(r.hub.config)).rejects.toThrow();
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("unavailable");
      await r.runtime.apply(r.hub.config);
      expect(r.runtime.currentHolds()).toMatchObject([{ code: "hub-storage", reason: "settings-recovery" }]);
      expect(r.creates).toBe(creates); expect(await refused(r.hub.webPort)).toBe(true); expect(r.writer.pending()).toBe(true);
      const inspect = new Database(join(r.hub.home, SERVER_SET.database));
      try { expect(inspect.prepare("SELECT count(*) n FROM hub_settings_head").get()).toEqual({ n: 0 }); }
      finally { inspect.close(); }
    } finally { await r.runtime.close(); }
  });
  it.each(["stop", "replacement", "apply"])("held cold import honors %s before any writer effect", async mode => {
    const r = await directoryRuntimeRig();
    try {
      expect(() => r.commit("directory-decision")).toThrow(); await r.runtime.close();
      let release!: () => void, entered!: () => void, calls = 0;
      const held = new Promise<void>(r => { release = r; }), ready = new Promise<void>(r => { entered = r; });
      r.build(async () => { if (++calls === 1) { entered(); await held; } return r.entry; });
      const first = r.runtime.recoverSettings(r.hub.config); await ready;
      if (mode === "stop") r.runtime.fence();
      else if (mode === "apply") await r.runtime.apply(r.hub.config);
      else expect(await r.runtime.recoverSettings(r.hub.config)).toBe(true);
      const manifest = readFileSync(join(r.hub.home, "hub/init-manifest.json"), "utf8");
      release(); expect(await first).toBe(false);
      expect(readFileSync(join(r.hub.home, "hub/init-manifest.json"), "utf8")).toBe(manifest);
      expect(r.writer.pending()).toBe(mode !== "replacement");
    } finally { await r.runtime.close(); }
  });
  it("mounted proof-source reads share the existing physical eligibility pool", async () => {
    const r = await directoryRuntimeRig(); let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    try {
      const mounted = r.runtime.directorySettings()!, requests = Array.from({ length: 4 }, () => mounted.withDirectoryRead(ADMIN.key, () => held));
      await expect(r.deps.groups!.prepareOwnerEligibility(ADMIN.key, { requestId: randomUUID(), current: () => true })).rejects.toThrow();
      expect(r.eligibility).toBe(0); release(); await Promise.all(requests);
      await expect(r.deps.groups!.prepareOwnerEligibility(ADMIN.key, { requestId: randomUUID(), current: () => true })).resolves.toBeDefined();
      expect(r.eligibility).toBe(1);
    } finally { release(); await r.runtime.close(); }
  });
  it("mounted HTTP and pairing eligibility share the proof-source admission owner", async () => {
    const r = await directoryRuntimeRig(); let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const signed = await directoryBrowser(r.hub, undefined, { login: ADMIN.login, password: "Dummy-browser-only" });
    const mounted = r.runtime.directorySettings()!, pending = Array.from({ length: 4 }, () => mounted.withDirectoryRead(ADMIN.key, () => held));
    forgetKept(r, ADMIN.key); // M-4150: management reads the kept answer; with none, it reads the directory through the shared owner
    const before = r.eligibility, actor = { kind: "directory" as const, person: ADMIN.key, sessionId: "owned-test-session" };
    try {
      const response = await directoryBrowser(r.hub, signed.cookie, undefined, "/hub/v1/admin/enrolment-codes");
      expect(response).toMatchObject({ status: 429, json: { code: "backpressure" } });
      await expect(r.deps.pairing.create({ requestId: randomUUID(), current: async () => actor,
        isCurrent: () => true, isIdentityCurrent: () => true, requirePerson: async () => ADMIN.key, requireAdmin: async () => actor }, ADMIN.key))
        .rejects.toMatchObject({ code: "backpressure" });
      expect(r.eligibility).toBe(before);
      release(); await Promise.all(pending);
      expect((await directoryBrowser(r.hub, signed.cookie, undefined, "/hub/v1/admin/enrolment-codes")).status).toBe(200);
    } finally { release(); await Promise.allSettled(pending); await r.runtime.close(); }
  });
  it("mounted sign-in shares the total physical directory admission bound", async () => {
    const r = await directoryRuntimeRig(), release: (() => void)[] = [];
    const read = r.deps.directoryReads!, signIn = vi.spyOn(r.deps.directory, "signIn");
    const pending = Array.from({ length: 32 }, (_, i) => read.withDirectoryRead({ realm: "corp",
      objectId: `${String(i).padStart(8, "0")}-1111-4111-8111-111111111111` }, () => new Promise<void>(resolve => release.push(resolve))));
    try {
      const response = await directoryBrowser(r.hub, undefined, { login: ADMIN.login, password: "Dummy-browser-only" });
      expect(response).toMatchObject({ status: 429, json: { code: "backpressure" } }); expect(signIn).not.toHaveBeenCalled();
      release.forEach(resolve => resolve()); await Promise.all(pending);
      expect((await directoryBrowser(r.hub, undefined, { login: ADMIN.login, password: "Dummy-browser-only" })).status).toBe(200);
      expect(signIn).toHaveBeenCalledOnce();
    } finally { release.forEach(resolve => resolve()); await Promise.allSettled(pending); signIn.mockRestore(); await r.runtime.close(); }
  });
  it("mounted teardown drains admitted physical work before closing its directory client", async () => {
    const r = await directoryRuntimeRig(); let release!: () => void, entered!: () => void;
    const physical = new Promise<void>(resolve => { release = resolve; }), draining = new Promise<void>(resolve => { entered = resolve; });
    const owner = r.deps.directoryReads! as NonNullable<HubHttpDeps["directoryReads"]> & { drain(): Promise<void> };
    const originalDrain = owner.drain.bind(owner), drain = vi.spyOn(owner, "drain").mockImplementation(() => { entered(); return originalDrain(); });
    const close = vi.spyOn(r.deps.directory, "close"), read = owner.withDirectoryRead(ADMIN.key, () => physical);
    let stopped = false; const stopping = r.runtime.close().then(() => { stopped = true; });
    try {
      expect(await Promise.race([draining.then(() => "draining"), stopping.then(() => "stopped")])).toBe("draining");
      expect(stopped).toBe(false); expect(close).not.toHaveBeenCalled();
      await expect(owner.withDirectoryRead(ADMIN.key, async () => true)).rejects.toThrow("unavailable");
      release(); await read; await stopping; expect(close).toHaveBeenCalledOnce(); expect(stopped).toBe(true);
    } finally { release(); await Promise.allSettled([read, stopping]); drain.mockRestore(); close.mockRestore(); await r.runtime.close(); }
  });
  it("rechecks material after a held HTTP import before constructing a directory client", async () => {
    const r = await directoryRuntimeRig();
    try {
      await r.runtime.close(); let release!: () => void, entered!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; }), ready = new Promise<void>(resolve => { entered = resolve; });
      const creates = r.creates;
      r.build(async () => { entered(); await held; return r.entry; });
      const mounting = r.runtime.apply(r.hub.config); await ready;
      writeFileSync(join(r.hub.home, "hub/init-manifest.json"), "{}", { mode: 0o600 });
      release(); await mounting;
      expect(r.creates).toBe(creates); expect(r.runtime.directorySettings()).toBeNull();
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("unavailable"); expect(await refused(r.hub.webPort)).toBe(true);
    } finally { await r.runtime.close(); }
  });
  it("binds the driver's secret bytes to the exact captured material before construction", async () => {
    const r = await directoryRuntimeRig();
    const files = await import("../src/hub/private-files.js"), actual = files.readPrivateFile;
    let changed = false;
    try {
      await r.runtime.close(); const creates = r.creates; r.build();
      const reading = vi.spyOn(files, "readPrivateFile").mockImplementation((...args) => {
        const result = actual(...args);
        if (!changed && args[0] === r.hub.home && args[1] === "hub/secrets/directory-bind") {
          changed = true; writeFileSync(join(r.hub.home, args[1]), "Dummy-secret-raced", { mode: 0o600 });
        }
        return result;
      });
      try { await r.runtime.apply(r.hub.config); } finally { reading.mockRestore(); }
      expect(changed).toBe(true); expect(r.creates).toBe(creates);
      expect(r.runtime.currentHolds()).toMatchObject([{ code: "hub-directory-secret" }]);
      expect(await refused(r.hub.webPort)).toBe(true);
    } finally { await r.runtime.close(); }
  });
  it("a rename journal recovers without importing the HTTP registry or requiring a directory DB", async () => {
    const hub = await initializedHub(); let runtime: HubRuntime, stop = true, imports = 0;
    const writer = createHubSettingsWriter({ home: hub.home, readHub: () => hub.config.hub,
      directoryDecision: () => runtime?.directoryDecision() ?? null,
      saveHub(patches) { for (const patch of patches) hub.config.hub[patch.path[1]!] = patch.value;
        atomicWriteFileSync(join(hub.home, "fleet.yaml"), yaml.dump(hub.config), { mode: 0o600 }); },
      step(point) { if (point === "committed" && stop) { stop = false; throw Error("stop rename"); } } });
    runtime = new HubRuntime({ home: hub.home, settingsWriter: writer, log: () => {},
      components: { http: async () => { imports++; throw Error("must not import"); } } });
    const actor = { person: ADMIN.key, sessionId: "own-admin", requestId: randomUUID() }, draft = writer.prepare({ kind: "rename", name: "Renamed" }, actor);
    try {
      expect(() => writer.commit(draft.ref, actor, () => true)).toThrow("stop rename");
      expect(writer.pendingDirectory()).toBe(false);
      expect(await runtime.recoverSettings(hub.config)).toBe(true);
      expect(hub.config.hub.name).toBe("Renamed"); expect(imports).toBe(0);
      expect(existsSync(join(hub.home, SERVER_SET.database))).toBe(false); expect(writer.pending()).toBe(false);
    } finally { await runtime.close(); }
  });
});


/** Ordinary verified HTTPS only; no intercepted API responses or personal credentials. */
function directoryBrowser(hub: Awaited<ReturnType<typeof initializedHub>>, cookie?: string, body?: unknown, path = "/hub/v1/session",
  options: { method?: string; headers?: Record<string, string>; signal?: AbortSignal } = {}) {
  return new Promise<{ status: number; json: any; cookie: string; cache: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: hub.webPort, path, servername: "hub.example.test", ca: hub.caPem,
      agent: false, signal: options.signal, method: options.method ?? (body === undefined ? "GET" : "POST"), headers: { Origin: String(hub.config.hub.webOrigin),
        ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...options.headers } }, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", data => { text += data; });
      res.on("end", () => { try { resolve({ status: res.statusCode!, json: text ? JSON.parse(text) : null,
        cookie: res.headers["set-cookie"]?.[0]?.split(";")[0] ?? "", cache: res.headers["cache-control"] ?? "" }); } catch (error) { reject(error); } });
    });
    req.on("error", reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const NOTICE_READER: typeof ADMIN = { ...ADMIN, key: { realm: "corp", objectId: "11111111-1111-4111-8111-111111111111" },
  login: "notice-reader", displayName: "Fictional Reader", dn: "uid=notice-reader,dc=example,dc=test" };
const NOTICE_OTHER: typeof ADMIN = { ...NOTICE_READER, key: { realm: "corp", objectId: "22222222-2222-4222-8222-222222222222" },
  login: "notice-other", displayName: "Fictional Other", dn: "uid=notice-other,dc=example,dc=test" };
const NOTICE_PATH = "/hub/v1/security-notices/directory";

/** Explicit legacy-entry fixture: exercise the independent management composition before UI activation. */
function provisionMountedRoles(r: Awaited<ReturnType<typeof directoryRuntimeRig>>) {
  const plan = hubServerDatabasePlan(r.hub.config.hub, r.entry.migrations);
  let owning!: Database.Database;
  r.deps.uow.atomic(tx => { owning = hubTxDatabase(tx); }); // Test-only access to the actual factory-owned database.
  expect(createHubRoleCutover({ db: owning, hubId: plan.settings.hubId, root: ADMIN.key, realm: "corp", generation: plan.groupGeneration,
    migrations: plan.migrations, transport: r.deps.store, current: () => true, refreshAuthorization() {}, now: r.deps.now }).migrate())
    .toMatchObject({ ok: true, changed: true });
  r.deps.uow.atomic(tx => {
    const db = hubTxDatabase(tx);
    const policy = parseRolePolicy(JSON.parse((db.prepare("SELECT body FROM hub_group_policy").get() as { body: string }).body));
    policy.revision++;
    policy.roles.push({ id: "join-only", kind: "custom", name: "Join", permissions: ["join.manage"], defaultMaxFleets: 0 });
    policy.assignments.push({ id: "join-manager", roleId: "join-only", subject: { kind: "person", person: NOTICE_READER.key },
      scope: { kind: "hub" }, maxFleets: null, startsAt: 0, expiresAt: null, assignedAt: 0, assignedBy: ADMIN.key });
    db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(policy));
  });
}

describe.skipIf(process.platform === "win32")("S129 mounted management factory", () => {
  it("keeps legacy root access and applies a join-only assignment on the actual HTTPS routes", async () => {
    const r = await directoryRuntimeRig(undefined, { people: [NOTICE_READER], roleSettings: false });
    try {
      const root = await directoryBrowser(r.hub, undefined, { login: ADMIN.login, password: "Dummy-browser-only" });
      const join = await directoryBrowser(r.hub, undefined, { login: NOTICE_READER.login, password: "Dummy-browser-only" });
      const path = "/hub/v1/admin/company-join";
      expect((await directoryBrowser(r.hub, root.cookie, undefined, path)).status).toBe(200);
      expect((await directoryBrowser(r.hub, join.cookie, undefined, path)).status).toBe(403);
      provisionMountedRoles(r);
      const configured = await directoryBrowser(r.hub, join.cookie, { enabled: true, expectedRevision: 1 }, path,
        { method: "PUT", headers: { "X-AgEnD-Hub-CSRF": join.json.csrf } });
      expect(configured.status).toBe(200);
      const created = await directoryBrowser(r.hub, join.cookie,
        { expires: "1h", maxUses: 5, perPersonFleets: 1, scope: { kind: "directory" } }, "/hub/v1/admin/enrolment-codes",
        { headers: { "X-AgEnD-Hub-CSRF": join.json.csrf } });
      expect(created.status).toBe(201);
      expect((await directoryBrowser(r.hub, join.cookie, undefined, path)).status).toBe(200);
      expect((await directoryBrowser(r.hub, join.cookie, { login: NOTICE_READER.login }, "/hub/v1/admin/pairings",
        { headers: { "X-AgEnD-Hub-CSRF": join.json.csrf } })).status).toBe(200);
      expect((await directoryBrowser(r.hub, join.cookie, undefined, "/hub/v1/admin/overview")).status).toBe(403);
      r.deps.uow.atomic(tx => {
        const db = hubTxDatabase(tx), row = db.prepare("SELECT body FROM hub_group_policy").get() as { body: string };
        const policy = parseRolePolicy(JSON.parse(row.body)); policy.assignments = []; policy.revision++;
        db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(policy));
      });
      expect((await directoryBrowser(r.hub, join.cookie, undefined, path)).status).toBe(403);
      expect((await directoryBrowser(r.hub, root.cookie, undefined, path)).status).toBe(200);
    } finally { await r.runtime.close(); }
  });

  it("uses the same role issuer and clock in the actual manual-enrollment preparation", async () => {
    const r = await directoryRuntimeRig(undefined, { people: [NOTICE_READER], roleSettings: false });
    try {
      provisionMountedRoles(r);
      const prepared = await r.deps.groups!.prepareManualEnrollment({ kind: "fleet", id: randomUUID(), revision: 1, owner: NOTICE_READER.key },
        NOTICE_READER.key, { requestId: randomUUID(), current: () => true });
      expect(prepared).toBeDefined(); prepared.assertCurrent();
      // Losing join.manage retires this exact first-issuance proof; no browser/root impersonation.
      r.deps.uow.atomic(tx => {
        const db = hubTxDatabase(tx), row = db.prepare("SELECT body FROM hub_group_policy").get() as { body: string };
        const policy = parseRolePolicy(JSON.parse(row.body)); policy.rolesActive = false; policy.revision++;
        db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(policy));
      });
      expect(() => prepared.assertCurrent()).toThrow();
      await expect(r.deps.groups!.prepareManualEnrollment({ kind: "fleet", id: randomUUID(), revision: 1, owner: NOTICE_READER.key },
        NOTICE_READER.key, { requestId: randomUUID(), current: () => true })).rejects.toThrow();
    } finally { await r.runtime.close(); }
  });

  it.each(["rollback", "settled"])("refuses a persisted role clock %s on a mounted root route", async mode => {
    let at = Date.now();
    const r = await directoryRuntimeRig(undefined, { now: () => at, roleSettings: false });
    try {
      const root = await directoryBrowser(r.hub, undefined, { login: ADMIN.login, password: "Dummy-browser-only" });
      provisionMountedRoles(r);
      const path = "/hub/v1/admin/company-join";
      expect((await directoryBrowser(r.hub, root.cookie, undefined, path)).status).toBe(200);
      if (mode === "rollback") at--;
      else r.deps.uow.atomic(tx => hubTxDatabase(tx).prepare("INSERT INTO hub_role_expiry_terms VALUES(?,?,?,?,?)")
        .run("synthetic-clock-floor", "synthetic-assignment", at, randomUUID(), at + 1));
      expect((await directoryBrowser(r.hub, root.cookie, undefined, path)).status).toBe(503);
    } finally { await r.runtime.close(); }
  });


  it.each(["legacy", "roles"])("keeps the generation repair exception restricted to an intact %s image", async image => {
    const r = await directoryRuntimeRig(undefined, { roleSettings: false });
    try {
      const root = await directoryBrowser(r.hub, undefined, { login: ADMIN.login, password: "Dummy-browser-only" });
      if (image === "roles") provisionMountedRoles(r);
      r.deps.uow.atomic(tx => {
        const db = hubTxDatabase(tx), row = db.prepare("SELECT body FROM hub_group_policy").get() as { body: string };
        const policy = JSON.parse(row.body); policy.generation = "owned-old-generation";
        db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(policy));
      });
      expect((await directoryBrowser(r.hub, root.cookie, undefined, "/hub/v1/admin/company-join")).status)
        .toBe(image === "legacy" ? 200 : 503);
    } finally { await r.runtime.close(); }
  });

  it("retires a mounted write when join authority changes during its owned directory read", async () => {
    const r = await directoryRuntimeRig(undefined, { people: [NOTICE_READER], roleSettings: false });
    let release!: () => void, entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; }), pendingRead = new Promise<void>(resolve => { entered = resolve; });
    let write: ReturnType<typeof directoryBrowser> | undefined;
    try {
      const join = await directoryBrowser(r.hub, undefined, { login: NOTICE_READER.login, password: "Dummy-browser-only" });
      // Preserve the directory method identity: hold its original implementation through the shared owner.
      const owner = r.deps.directoryReads!, method = owner.withDirectoryRead.bind(owner);
      const spy = vi.spyOn(owner, "withDirectoryRead").mockImplementation(async (person, work) => method(person, async () => {
        entered(); await gate; return work();
      }));
      provisionMountedRoles(r);
      forgetKept(r, NOTICE_READER.key); // M-4150: with no kept answer, the management check reads the directory (held here)
      write = directoryBrowser(r.hub, join.cookie, { enabled: true, expectedRevision: 1 }, "/hub/v1/admin/company-join",
        { method: "PUT", headers: { "X-AgEnD-Hub-CSRF": join.json.csrf } });
      await pendingRead;
      r.deps.uow.atomic(tx => {
        const db = hubTxDatabase(tx), row = db.prepare("SELECT body FROM hub_group_policy").get() as { body: string };
        const policy = parseRolePolicy(JSON.parse(row.body)); policy.assignments = []; policy.revision++;
        db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(policy));
      });
      release(); expect((await write).status).toBe(503);
      expect(r.deps.companyJoin!.control()).toMatchObject({ enabled: false, revision: 1 });
      spy.mockRestore();
    } finally { release(); if (write) await Promise.allSettled([write]); await r.runtime.close(); }
  });
});
async function directoryNoticeCommit(r: Awaited<ReturnType<typeof directoryRuntimeRig>>, n: number, remount = true) {
  const source = r.runtime.directorySettings()!, candidate = r.candidate();
  const draft = r.writer.directory!.prepare({ ...candidate, directory: { ...candidate.directory, url: `ldaps://notice-${n}.example.test` },
    bindPassword: `Dummy-notice-bind-${n}`, changes: [...candidate.changes],
    recipients: [{ kind: "host", sink: "owner-needs-you" }, { kind: "person", person: NOTICE_READER.key }] }, r.actor, source.current);
  r.writer.directory!.commit(draft.ref, r.actor, source.current);
  const id = r.runtime.directoryDecision()!.notices().at(-1)!.id;
  if (remount) { await r.runtime.apply(r.hub.config); expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("ready"); }
  return id;
}
const noticeSignIn = (r: Awaited<ReturnType<typeof directoryRuntimeRig>>, who = NOTICE_READER) =>
  directoryBrowser(r.hub, undefined, { login: who.login, password: "Dummy-browser-only" });

describe.skipIf(process.platform === "win32")("directory security notices on real HTTPS", () => {
  it("reads and acknowledges host notices through the serving Hub's owner connection", async () => {
    const r = await directoryRuntimeRig();
    try {
      const owner = { kind: "host-session" as const, ownerKey: {}, sessionId: "owned-host-session",
        authorityEpoch: 1, requestId: randomUUID(), current: () => true };
      const notices = createHubDirectoryHostNotices({ home: r.hub.home, readHub: () => r.hub.config.hub,
        current: () => true, mounted: () => r.runtime.directorySettings() });
      expect(notices.read(owner).items).toEqual([]);
      const id = await directoryNoticeCommit(r, 1);
      expect(notices.read(owner).items).toEqual([expect.objectContaining({ id, acknowledged: false })]);
      notices.acknowledge(owner, id);
      expect(notices.read(owner).items).toEqual([expect.objectContaining({ id, acknowledged: true })]);
    } finally { await r.runtime.close(); }
  });

  it("allows only original eligible recipients with groups absent; ACK is CSRF protected, independent and durable", async () => {
    const r = await directoryRuntimeRig(undefined, { people: [NOTICE_READER, NOTICE_OTHER], noGroupHttp: true });
    try {
      const old = await noticeSignIn(r), id = await directoryNoticeCommit(r, 1), reader = await noticeSignIn(r);
      expect(reader.status).toBe(200); expect(reader.json.admin).toBe(false);
      expect(reader.json.features).toContain("directory-security-notices-v1"); expect(reader.json.features).not.toContain("group-policy-v1");
      expect(r.http.features).toContain("directory-security-notices-v1");
      expect((await directoryBrowser(r.hub, undefined, undefined, NOTICE_PATH)).status).toBe(401);
      expect((await directoryBrowser(r.hub, old.cookie, undefined, NOTICE_PATH)).status).toBe(401);
      const admin = await noticeSignIn(r, ADMIN), other = await noticeSignIn(r, NOTICE_OTHER);
      for (const browser of [admin, other]) {
        expect((await directoryBrowser(r.hub, browser.cookie, undefined, NOTICE_PATH)).json.items).toEqual([]);
        expect((await directoryBrowser(r.hub, browser.cookie, {}, `${NOTICE_PATH}/${id}/ack`, { headers: { "X-AgEnD-Hub-CSRF": browser.json.csrf } })).status).toBe(404);
      }
      const page = await directoryBrowser(r.hub, reader.cookie, undefined, NOTICE_PATH);
      expect(page.status).toBe(200); expect(page.cache).toContain("no-store");
      expect(page.json.items).toEqual([{ id, operationId: r.runtime.directoryDecision()!.inspect().operationId,
        kind: "directory", phase: "applying", at: expect.any(Number), actor: { kind: "host-owner" }, changes: ["server", "secret"], acknowledged: false }]);
      expect((await directoryBrowser(r.hub, reader.cookie, {}, `${NOTICE_PATH}/${id}/ack`)).status).toBe(403);
      expect((await directoryBrowser(r.hub, reader.cookie, {}, `${NOTICE_PATH}/${id}/ack`, { headers: {
        "X-AgEnD-Hub-CSRF": reader.json.csrf, Origin: "https://other.example.test" } })).status).toBe(403);
      expect((await directoryBrowser(r.hub, reader.cookie, {}, `${NOTICE_PATH}/${id}/ack`, { headers: { "X-AgEnD-Hub-CSRF": reader.json.csrf } })).status).toBe(200);
      expect((await directoryBrowser(r.hub, reader.cookie, undefined, `${NOTICE_PATH}?unread=1`)).json.items).toEqual([]);
      await r.runtime.close(); r.build(); await r.runtime.apply(r.hub.config);
      expect((await directoryBrowser(r.hub, reader.cookie, undefined, NOTICE_PATH)).json.items[0]).toMatchObject({ id, acknowledged: true });
      const db = new Database(join(r.hub.home, SERVER_SET.database), { readonly: true });
      try { expect(db.prepare("SELECT state FROM hub_settings_security_targets WHERE notice_id=? AND kind='host'").get(id)).toEqual({ state: "queued" }); }
      finally { db.close(); }
    } finally { await r.runtime.close(); }
  });
  it("serves older pages and exact older ACK, while refusing malformed query, method and disabled eligibility", async () => {
    const r = await directoryRuntimeRig(undefined, { people: [NOTICE_READER] });
    try {
      const first = await directoryNoticeCommit(r, 1), second = await directoryNoticeCommit(r, 2), reader = await noticeSignIn(r);
      const page = (await directoryBrowser(r.hub, reader.cookie, undefined, `${NOTICE_PATH}?limit=1`)).json;
      expect(page.items.map((n: { id: string }) => n.id)).toEqual([second]); expect(page.nextBefore).toBe(second);
      expect((await directoryBrowser(r.hub, reader.cookie, undefined, `${NOTICE_PATH}?before=${second}&limit=1`)).json.items[0].id).toBe(first);
      expect((await directoryBrowser(r.hub, reader.cookie, {}, `${NOTICE_PATH}/${first}/ack`, { headers: { "X-AgEnD-Hub-CSRF": reader.json.csrf } })).status).toBe(200);
      for (const query of ["limit=101", "limit=0", "limit=one", "limit=1&limit=2", "unread=yes", "before=invalid", "target=other"]) {
        expect((await directoryBrowser(r.hub, reader.cookie, undefined, `${NOTICE_PATH}?${query}`)).status).toBe(400);
      }
      expect((await directoryBrowser(r.hub, reader.cookie, {}, NOTICE_PATH)).status).toBe(405);
      expect((await directoryBrowser(r.hub, reader.cookie, undefined, `${NOTICE_PATH}/${first}/ack`)).status).toBe(405);
      const eligibility = vi.spyOn(r.deps.directory, "checkEligibility").mockResolvedValue({ eligible: false, reason: "disabled" });
      // M-4143: the Hub keeps each person's answer; with none kept, the request reads the directory (and is refused).
      const people = new Database(join(r.hub.home, SERVER_SET.database));
      try { people.prepare("UPDATE hub_people SET status='unknown'").run(); } finally { people.close(); }
      try { expect((await directoryBrowser(r.hub, reader.cookie, undefined, NOTICE_PATH)).status).toBe(401); }
      finally { eligibility.mockRestore(); }
    } finally { await r.runtime.close(); }
  });
  it("omits its mark and returns 404 with an older entry missing the notice adapter", async () => {
    const r = await directoryRuntimeRig(undefined, { noDirectoryNotices: true });
    try {
      const browser = await noticeSignIn(r, ADMIN);
      expect(browser.json.features).not.toContain("directory-security-notices-v1");
      expect(r.http.features).not.toContain("directory-security-notices-v1");
      expect((await directoryBrowser(r.hub, browser.cookie, undefined, NOTICE_PATH)).status).toBe(404);
      expect((await directoryBrowser(r.hub, browser.cookie, {}, `${NOTICE_PATH}/${randomUUID()}/ack`, { headers: { "X-AgEnD-Hub-CSRF": browser.json.csrf } })).status).toBe(404);
    } finally { await r.runtime.close(); }
  });
  it.each(["read", "ack"] as const)("rechecks the actual browser session after a held %s settles", async kind => {
    const r = await directoryRuntimeRig(undefined, { people: [NOTICE_READER] }); let release!: () => void, entered!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; }), ready = new Promise<void>(resolve => { entered = resolve; });
    let pending: ReturnType<typeof directoryBrowser> | undefined;
    try {
      const id = await directoryNoticeCommit(r, 1), reader = await noticeSignIn(r), notices = r.deps.directoryNotices!;
      const originalRead = notices.forSession.bind(notices), originalAck = notices.acknowledgeSession.bind(notices);
      const spy = kind === "read" ? vi.spyOn(notices, "forSession").mockImplementation(async (...args) => {
        const page = await originalRead(...args); entered(); await held; return page;
      }) : vi.spyOn(notices, "acknowledgeSession").mockImplementation(async (...args) => { await originalAck(...args); entered(); await held; });
      try {
        pending = directoryBrowser(r.hub, reader.cookie, kind === "ack" ? {} : undefined,
          kind === "ack" ? `${NOTICE_PATH}/${id}/ack` : NOTICE_PATH, { headers: { "X-AgEnD-Hub-CSRF": reader.json.csrf } });
        await ready;
        expect((await directoryBrowser(r.hub, reader.cookie, undefined, "/hub/v1/session", { method: "DELETE", headers: { "X-AgEnD-Hub-CSRF": reader.json.csrf } })).status).toBe(200);
        release(); expect((await pending).status).toBe(401); pending = undefined;
        const db = new Database(join(r.hub.home, SERVER_SET.database), { readonly: true });
        try { expect(db.prepare("SELECT state FROM hub_settings_security_targets WHERE notice_id=? AND kind='person'").get(id))
          .toEqual({ state: kind === "ack" ? "delivered" : "queued" }); }
        finally { db.close(); }
      } finally { release(); await pending?.catch(() => {}); spy.mockRestore(); }
    } finally { release(); await r.runtime.close(); }
  });
  it("answers unavailable when a real directory decision fences a held disclosure before its response", async () => {
    const r = await directoryRuntimeRig(undefined, { people: [NOTICE_READER] }); let release!: () => void, entered!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; }), ready = new Promise<void>(resolve => { entered = resolve; });
    let pending: ReturnType<typeof directoryBrowser> | undefined;
    try {
      await directoryNoticeCommit(r, 1); const reader = await noticeSignIn(r), notices = r.deps.directoryNotices!, original = notices.forSession.bind(notices);
      const spy = vi.spyOn(notices, "forSession").mockImplementation(async (...args) => { const page = await original(...args); entered(); await held; return page; });
      try {
        pending = directoryBrowser(r.hub, reader.cookie, undefined, NOTICE_PATH); await ready;
        await directoryNoticeCommit(r, 2, false); release();
        expect(await pending).toMatchObject({ status: 503, json: { code: "unavailable" } }); pending = undefined;
      } finally { release(); await pending?.catch(() => {}); spy.mockRestore(); }
    } finally { release(); await r.runtime.close(); }
  });
});

describe.skipIf(process.platform === "win32")("directory browser facade belongs to its mounted generation", () => {
  it("releases only the committed successor once after remount; old cookies and held old sign-in remain revoked", async () => {
    const r = await directoryRuntimeRig(); let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; }); let entered!: () => void;
    const inDriver = new Promise<void>(resolve => { entered = resolve; });
    let pending: ReturnType<typeof directoryBrowser> | undefined;
    const inspect = () => new Database(join(r.hub.home, SERVER_SET.database), { readonly: true });
    try {
      const credentials = { login: ADMIN.login, password: "Dummy-browser-only" };
      const signed = await directoryBrowser(r.hub, undefined, credentials), other = await directoryBrowser(r.hub, undefined, credentials);
      expect(signed.status).toBe(200); expect(other.status).toBe(200); expect(signed.json.admin).toBe(true);
      const token = signed.cookie.slice(signed.cookie.indexOf("=") + 1), db = inspect();
      let original: { id: string; expires_at: number };
      try { original = db.prepare("SELECT id,expires_at FROM hub_sessions WHERE token_hash=?").get(createHash("sha256").update(token).digest("hex")) as typeof original; }
      finally { db.close(); }
      const actor = { kind: "hub-administrator" as const, person: ADMIN.key, sessionId: original.id, requestId: randomUUID() };
      const old = r.runtime.directorySettings()!, oldSessions = old.sessions();
      expect(oldSessions.recentAuthentication(actor)).toEqual(expect.any(Number));
      const rotation = oldSessions.prepareDirectoryRotation(token, actor);
      const proof = createHubDirectorySettingsProof({ source: old.source, withDirectoryRead: old.withDirectoryRead,
        recentAuthentication: a => oldSessions.recentAuthentication(a), writer: () => r.writer.directory!,
        createDirectory: () => ({ realm: "corp", signIn: async () => { throw Error("personal credentials reached candidate"); },
          checkEligibility: async () => ({ eligible: true, person: ADMIN }), close: async () => {} }), probeTls: async () => "a".repeat(64) });
      let saved: { receiptId: string; directoryEpoch: number };
      try {
        const candidate = r.candidate(), ctx = { actor, current: () => true };
        const draft = await proof.prepare({ ...candidate, changes: [...candidate.changes] }, ctx);
        r.holdSignIn(async () => { entered(); await held; });
        pending = directoryBrowser(r.hub, undefined, credentials); await inDriver;
        saved = await proof.apply(draft.ref, { confirmation: draft.trust!.challenge }, ctx, rotation);
      } finally { proof.close(); }
      expect(saved.directoryEpoch).toBe(1);
      expect(() => old.sessions()).toThrow();
      expect(() => oldSessions.completeDirectoryRotation(rotation, saved.receiptId)).toThrow();
      release(); expect((await pending).status).toBe(503); pending = undefined; r.holdSignIn();
      await r.runtime.apply(r.hub.config);
      const fresh = r.runtime.directorySettings()!.sessions();
      expect((await directoryBrowser(r.hub, signed.cookie)).json.signedIn).toBe(false);
      expect((await directoryBrowser(r.hub, other.cookie)).json.signedIn).toBe(false);
      expect(() => fresh.completeDirectoryRotation(rotation, randomUUID())).toThrow();
      const beforeRelease = Date.now(), successor = fresh.completeDirectoryRotation(rotation, saved.receiptId), afterRelease = Date.now();
      expect(successor.maxAgeMs).toBeGreaterThan(0);
      expect(successor.maxAgeMs).toBeLessThanOrEqual(original.expires_at - beforeRelease);
      expect(successor.maxAgeMs).toBeGreaterThanOrEqual(original.expires_at - afterRelease);
      expect(() => fresh.completeDirectoryRotation(rotation, saved.receiptId)).toThrow();
      const cookie = hubSetCookie(String(r.hub.config.hub.hubId), successor.token, successor.maxAgeMs).split(";")[0]!;
      expect((await directoryBrowser(r.hub, cookie)).json).toMatchObject({ signedIn: true, admin: true, login: ADMIN.login });
      const after = inspect();
      try {
        const rows = after.prepare("SELECT id,expires_at,state FROM hub_sessions").all() as Array<{ id: string; expires_at: number; state: string }>;
        expect(rows).toHaveLength(3); expect(rows.filter(row => row.state === "active")).toHaveLength(1);
        const active = rows.find(row => row.state === "active")!; expect(active.expires_at).toBe(original.expires_at);
        expect(fresh.recentAuthentication({ ...actor, sessionId: active.id })).toBeNull();
      } finally { after.close(); }
      r.runtime.fence(); expect(() => fresh.prepareDirectoryRotation(successor.token, actor)).toThrow();
    } finally { release(); await pending?.catch(() => {}); await r.runtime.close(); }
  });
  it("an older HTTP entry without the private session adapter refuses handoff", async () => {
    const hub = await initializedHub(), http = fakeHttp();
    const runtime = new HubRuntime({ home: hub.home, log: () => {}, components: { http: async () => http.entry } });
    try { await runtime.apply(hub.config); expect(runtime.directorySettings()).not.toBeNull(); expect(() => runtime.directorySettings()!.sessions()).toThrow(); }
    finally { await runtime.close(); }
  });
});

/** This owned test route exercises only the physical adapter; no public AD route or authority bypass is installed. */
async function directoryResponseRig(manual = false) {
  let enter!: (response: HubDirectoryResponse) => void;
  const entered = new Promise<HubDirectoryResponse>(resolve => { enter = resolve; });
  let attempt!: (capture: (proof: () => boolean) => HubDirectoryResponse) => void;
  const attempting = new Promise<(proof: () => boolean) => HubDirectoryResponse>(resolve => { attempt = resolve; });
  const r = await directoryRuntimeRig((http, deps) => ({ ...http, handle(req, res) {
    if (req.url !== "/test-only/owned-response") return http.handle(req, res);
    req.resume(); req.once("end", () => {
      const capture = (proof: () => boolean) => deps.directoryResponse!.capture(req, res, proof);
      if (manual) attempt(capture); else enter(capture(() => deps.current().serverEnabled()));
    });
    return true;
  } }));
  return { ...r, get coldBorrows() { return r.coldBorrows; }, begin: (cookie?: string) => directoryBrowser(r.hub, cookie, {}, "/test-only/owned-response"), entered, attempting };
}

describe.skipIf(process.platform === "win32")("directory response survives its owning listener remount", () => {
  it("refuses revoked-generation capture before calling its caller proof", async () => {
    const r = await directoryResponseRig(true), pending = r.begin().catch(() => null);
    try {
      const capture = await r.attempting; r.commit(); const proof = vi.fn(() => true);
      expect(() => capture(proof)).toThrow(); expect(proof).not.toHaveBeenCalled();
    } finally { await r.runtime.close(); await pending; }
  });
  it("refuses capture if the caller proof revokes its generation", async () => {
    const r = await directoryResponseRig(true), pending = r.begin().catch(() => null);
    try {
      const capture = await r.attempting;
      expect(() => capture(() => { r.commit(); return true; })).toThrow();
    } finally { await r.runtime.close(); await pending; }
  });
  it("refuses reply under its old generation's authority after revocation", async () => {
    const r = await directoryResponseRig(true), pending = r.begin().catch(() => null);
    try {
      const capture = await r.attempting, old = r.runtime.directorySettings()!, response = capture(() => true); r.commit();
      const build = vi.fn(() => ({ status: 200, json: "{}" }));
      await expect(response.reply(build, old.current)).rejects.toThrow(); expect(build).not.toHaveBeenCalled();
      expect(await pending).toBeNull();
    } finally { await r.runtime.close(); await pending; }
  });
  it("delivers the committed successor on the original HTTPS response after same-port remount", async () => {
    const r = await directoryResponseRig(); let pending: ReturnType<typeof r.begin> | undefined;
    try {
      const signed = await directoryBrowser(r.hub, undefined, { login: ADMIN.login, password: "Dummy-browser-only" });
      expect(signed.status).toBe(200);
      const token = signed.cookie.slice(signed.cookie.indexOf("=") + 1), db = new Database(join(r.hub.home, SERVER_SET.database), { readonly: true });
      let sessionId: string;
      try { sessionId = (db.prepare("SELECT id FROM hub_sessions WHERE token_hash=?").get(createHash("sha256").update(token).digest("hex")) as { id: string }).id; }
      finally { db.close(); }
      const actor = { kind: "hub-administrator" as const, person: ADMIN.key, sessionId, requestId: randomUUID() };
      const old = r.runtime.directorySettings()!, sessions = old.sessions(), rotation = sessions.prepareDirectoryRotation(token, actor);
      const proof = createHubDirectorySettingsProof({ source: old.source, withDirectoryRead: old.withDirectoryRead,
        recentAuthentication: a => sessions.recentAuthentication(a), writer: () => r.writer.directory!,
        createDirectory: () => ({ realm: "corp", signIn: async () => { throw Error("personal credentials reached candidate"); },
          checkEligibility: async () => ({ eligible: true, person: ADMIN }), close: async () => {} }), probeTls: async () => "a".repeat(64) });
      try {
        const candidate = r.candidate(), ctx = { actor, current: () => true };
        const draft = await proof.prepare({ ...candidate, changes: [...candidate.changes] }, ctx);
        pending = r.begin(signed.cookie); const response = await r.entered;
        const saved = await proof.apply(draft.ref, { confirmation: draft.trust!.challenge }, ctx, rotation);
        expect(old.current()).toBe(false); expect(response.current()).toBe(true);
        await r.runtime.apply(r.hub.config);
        expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("ready");
        const fresh = r.runtime.directorySettings()!;
        const sending = response.reply(() => {
          const successor = fresh.sessions().completeDirectoryRotation(rotation, saved.receiptId);
          return { status: 200, json: JSON.stringify({ ok: true }), cookie: hubSetCookie(String(r.hub.config.hub.hubId), successor.token, successor.maxAgeMs) };
        }, fresh.current);
        const result = await pending; pending = undefined; await sending;
        expect(result.status).toBe(200); expect(result.json).toEqual({ ok: true }); expect(result.cookie).not.toBe(signed.cookie);
        expect((await directoryBrowser(r.hub, result.cookie)).json).toMatchObject({ signedIn: true, admin: true });
        expect((await directoryBrowser(r.hub, signed.cookie)).json.signedIn).toBe(false);
        await expect(response.reply(() => ({ status: 200, json: "{}" }), fresh.current)).rejects.toThrow();
      } finally { proof.close(); }
    } finally { await r.runtime.close(); await pending?.catch(() => {}); }
  });
  it("Stop aborts a transferred response synchronously and drains it before finishing", async () => {
    const r = await directoryResponseRig(); const pending = r.begin().catch(() => null);
    try {
      const response = await r.entered; r.commit(); await r.runtime.apply(r.hub.config);
      expect(response.current()).toBe(true); r.runtime.fence(); expect(response.current()).toBe(false);
      const build = vi.fn(() => ({ status: 200, json: "{}" }));
      await expect(response.reply(build, () => true)).rejects.toThrow(); expect(build).not.toHaveBeenCalled();
      await r.runtime.close(); expect(await pending).toBeNull(); expect(await refused(r.hub.webPort)).toBe(true);
    } finally { await r.runtime.close(); await pending; }
  });
  it("Stop retains the transferred server until its physical close acknowledges", async () => {
    const r = await directoryResponseRig(), pending = r.begin().catch(() => null); await r.entered;
    const { createSecureServer } = await import("node:http2");
    const h2Probe = createSecureServer();
    const h2Proto = Object.getPrototypeOf(h2Probe) as { address(): unknown; close(cb?: (error?: Error) => void): unknown };
    h2Probe.close();
    const original = h2Proto.close; let held = false, release: (() => void) | undefined, acknowledge!: () => void;
    const acknowledged = new Promise<void>(resolve => { acknowledge = resolve; });
    let drain!: () => void;
    const draining = new Promise<void>(resolve => { drain = resolve; });
    const originalDrain = HubDirectoryResponseOwner.prototype.close;
    // Entry is after mount.close and drainLeftovers have settled; only the transferred server remains held.
    const ownerClose = vi.spyOn(HubDirectoryResponseOwner.prototype, "close").mockImplementation(function(this: HubDirectoryResponseOwner) {
      drain(); return originalDrain.call(this);
    });
    const close = vi.spyOn(h2Proto, "close").mockImplementation(function(this: typeof h2Proto, callback?: (error?: Error) => void) {
      const address = this.address(), hold = !held && typeof address === "object" && (address as { port?: number } | null)?.port === r.hub.webPort;
      if (hold) held = true;
      return original.call(this, error => { if (hold) { release = () => callback?.(error); acknowledge(); } else callback?.(error); });
    });
    let stopping: Promise<void> | undefined;
    try {
      r.commit(); await r.runtime.apply(r.hub.config); let stopped = false;
      stopping = r.runtime.close().then(() => { stopped = true; }); await acknowledged;
      expect(await Promise.race([draining.then(() => "draining"), stopping.then(() => "stopped")])).toBe("draining");
      expect(await Promise.race([stopping.then(() => "stopped"), new Promise<string>(resolve => setImmediate(() => resolve("held")))])).toBe("held");
      expect(stopped).toBe(false);
      release!(); await stopping; expect(stopped).toBe(true); expect(await pending).toBeNull();
    } finally { release?.(); close.mockRestore(); ownerClose.mockRestore(); await stopping; await r.runtime.close(); await pending; }
  });
});

describe.skipIf(process.platform === "win32")("private Save orchestration with real SQL and HTTPS", () => {
  it.each(["refused", "decided", "rollback"] as const)("reports only a proven pre-decision refusal, not a %s uncertain outcome", async phase => {
    const r = await directoryResponseRig(true), oldDirectory = structuredClone(r.hub.config.hub.directory);
    let pending: Promise<Awaited<ReturnType<typeof r.begin>> | null> | undefined, coordinator: ReturnType<typeof createHubDirectorySaveCoordinator> | undefined;
    let commit: ReturnType<typeof vi.spyOn> | undefined;
    let audit: ReturnType<typeof vi.spyOn> | undefined;
    try {
      const signed = await directoryBrowser(r.hub, undefined, { login: ADMIN.login, password: "Dummy-browser-only" });
      const token = signed.cookie.slice(signed.cookie.indexOf("=") + 1), db = new Database(join(r.hub.home, SERVER_SET.database), { readonly: true });
      let sessionId: string;
      try { sessionId = (db.prepare("SELECT id FROM hub_sessions WHERE token_hash=?").get(createHash("sha256").update(token).digest("hex")) as { id: string }).id; }
      finally { db.close(); }
      const actor = { kind: "hub-administrator" as const, person: ADMIN.key, sessionId, requestId: randomUUID() };
      const old = r.runtime.directorySettings()!, sessions = old.sessions(), before = old.decision.inspect();
      const rotation = sessions.prepareDirectoryRotation(token, actor);
      const proof = createHubDirectorySettingsProof({ source: old.source, withDirectoryRead: old.withDirectoryRead,
        recentAuthentication: a => sessions.recentAuthentication(a), writer: () => r.writer.directory!,
        createDirectory: () => ({ realm: "corp", signIn: async () => { throw Error("personal credentials reached candidate"); },
          checkEligibility: async () => ({ eligible: true, person: ADMIN }), close: async () => {} }), probeTls: async () => "a".repeat(64) });
      const remount = vi.fn(() => r.runtime.apply(r.hub.config));
      coordinator = createHubDirectorySaveCoordinator({ hubId: String(r.hub.config.hub.hubId), proof,
        mounted: () => r.runtime.directorySettings(), writer: () => r.writer.directory!, withDecision: async work => r.withDecision(work),
        remount, current: () => true });
      const candidate = r.candidate(), context = { actor, current: () => true };
      const draft = await proof.prepare({ ...candidate, changes: [...candidate.changes] }, context);
      if (phase === "refused") commit = vi.spyOn(r.writer.directory!, "commit").mockImplementation(() => { throw new HubSettingsError("stale"); });
      else if (phase === "decided") r.crashAt("directory-decision");
      else audit = vi.spyOn(r.deps.audit, "appendInTransaction").mockImplementationOnce(() => { throw Error("owned audit failure after floor advance"); });
      pending = r.begin(signed.cookie).catch(() => null); const capture = await r.attempting;
      await expect(coordinator.apply(draft.ref, { confirmation: draft.trust!.challenge }, context,
        { capture: () => capture(old.current), rotation })).rejects.toThrow();
      const result = await pending; pending = undefined;
      expect(remount).not.toHaveBeenCalled(); expect(r.hub.config.hub.directory).toEqual(oldDirectory);
      if (phase === "refused") {
        expect(result).toMatchObject({ status: 409, json: { ok: false, code: "stale", committed: false }, cookie: "" });
        expect(old.decision.inspect()).toEqual(before);
        expect((await directoryBrowser(r.hub, signed.cookie)).json).toMatchObject({ signedIn: true, admin: true });
        expect(r.writer.pending()).toBe(false);
      } else {
        expect(result).toBeNull(); expect(old.current()).toBe(false); expect(r.writer.pending()).toBe(true);
        if (phase === "decided") expect(r.withDecision(d => d.inspect().directoryEpoch)).toBe(1);
        else {
          expect(() => r.withDecision(d => d.inspect())).toThrow("uncertain");
          const rolledBack = new Database(join(r.hub.home, SERVER_SET.database), { readonly: true });
          try {
            expect(rolledBack.prepare("SELECT directory_epoch FROM hub_settings_head").get()).toEqual({ directory_epoch: 0 });
            expect(rolledBack.prepare("SELECT count(*) n FROM hub_settings_operations").get()).toEqual({ n: 0 });
          } finally { rolledBack.close(); }
        }
      }
    } finally { commit?.mockRestore(); audit?.mockRestore(); await coordinator?.close(); await r.runtime.close(); await pending?.catch(() => {}); }
  });

  it.each(["ready", "restored"] as const)("returns %s on the original response without reviving an old session", async outcome => {
    const r = await directoryResponseRig(true), originalDirectory = structuredClone(r.hub.config.hub.directory);
    let pending: ReturnType<typeof r.begin> | undefined;
    let coordinator: ReturnType<typeof createHubDirectorySaveCoordinator> | undefined, running = true;
    try {
      const signed = await directoryBrowser(r.hub, undefined, { login: ADMIN.login, password: "Dummy-browser-only" }); expect(signed.status).toBe(200);
      const token = signed.cookie.slice(signed.cookie.indexOf("=") + 1), db = new Database(join(r.hub.home, SERVER_SET.database), { readonly: true });
      let sessionId: string;
      try { sessionId = (db.prepare("SELECT id FROM hub_sessions WHERE token_hash=?").get(createHash("sha256").update(token).digest("hex")) as { id: string }).id; }
      finally { db.close(); }
      const actor = { kind: "hub-administrator" as const, person: ADMIN.key, sessionId, requestId: randomUUID() };
      const old = r.runtime.directorySettings()!, sessions = old.sessions(), rotation = sessions.prepareDirectoryRotation(token, actor);
      const proof = createHubDirectorySettingsProof({ source: old.source, withDirectoryRead: old.withDirectoryRead,
        recentAuthentication: a => sessions.recentAuthentication(a), writer: () => r.writer.directory!,
        createDirectory: () => ({ realm: "corp", signIn: async () => { throw Error("personal credentials reached candidate"); },
          checkEligibility: async () => ({ eligible: true, person: ADMIN }), close: async () => {} }), probeTls: async () => "a".repeat(64) });
      coordinator = createHubDirectorySaveCoordinator({ hubId: String(r.hub.config.hub.hubId), proof,
        mounted: () => r.runtime.directorySettings(), writer: () => r.writer.directory!, withDecision: async work => r.withDecision(work),
        remount: () => r.runtime.apply(r.hub.config), current: () => running });
      const candidate = r.candidate(), context = { actor, current: () => true };
      const draft = await proof.prepare({ ...candidate, changes: [...candidate.changes] }, context);
      if (outcome === "restored") r.refuseNextDirectory();
      pending = r.begin(signed.cookie); const capture = await r.attempting;
      const saved = await coordinator.apply(draft.ref, { confirmation: draft.trust!.challenge }, context, { capture: () => capture(old.current), rotation });
      const result = await pending; pending = undefined;
      expect(saved.state).toBe(outcome); expect(result.json.state).toBe(outcome); expect(result.status).toBe(outcome === "ready" ? 200 : 503);
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("ready"); expect((await directoryBrowser(r.hub, signed.cookie)).json.signedIn).toBe(false);
      const after = new Database(join(r.hub.home, SERVER_SET.database), { readonly: true });
      try {
        const epoch = outcome === "ready" ? 1 : 2;
        expect(after.prepare("SELECT directory_epoch FROM hub_settings_head").get()).toEqual({ directory_epoch: epoch });
        expect(after.prepare("SELECT count(*) n FROM hub_settings_operations").get()).toEqual({ n: epoch });
        expect(after.prepare("SELECT count(*) n FROM hub_settings_security_notices").get()).toEqual({ n: epoch });
        const intent = after.prepare("SELECT expires_at,state,completed_at FROM hub_settings_mount_recovery").get() as { expires_at: number; state: string; completed_at: number };
        expect(intent).toMatchObject({ state: outcome === "ready" ? "ready" : "compensated", completed_at: expect.any(Number) });
        const original = JSON.parse((after.prepare("SELECT body FROM hub_settings_operations ORDER BY rowid LIMIT 1").get() as { body: string }).body);
        expect(original.recovery).toEqual({ v: 1, expiresAt: intent.expires_at });
        expect(intent.expires_at - original.at).toBeGreaterThan(0); expect(intent.expires_at - original.at).toBeLessThanOrEqual(300_000);
        expect(after.prepare("SELECT count(*) n FROM hub_sessions WHERE state='active'").get()).toEqual({ n: outcome === "ready" ? 1 : 0 });
      } finally { after.close(); }
      if (outcome === "ready") {
        expect((await directoryBrowser(r.hub, result.cookie)).json).toMatchObject({ signedIn: true, admin: true });
      } else {
        expect(r.hub.config.hub.directory).toEqual(originalDirectory); expect(result.cookie).toBe("");
        const counters = r.withDecision(d => ({ compensation: d.operation(saved.receiptId).compensates, head: d.inspect() }));
        expect(counters.compensation).toEqual(expect.any(String)); expect(r.coldBorrows).toBeGreaterThan(0);
      }
    } finally { running = false; await coordinator?.close(); await r.runtime.close(); await pending?.catch(() => {}); }
  });
});

describe.skipIf(process.platform === "win32")("directory runtime review regressions", () => {
  it.each(["member-await", "before-publication"])("refuses changed material at %s without publishing the directory control", async stage => {
    const hub = await initializedHub(), http = fakeHttp(), published = vi.fn(() => vi.fn());
    let release!: () => void, entered!: () => void;
    const wait = new Promise<void>(r => { release = r; }), ready = new Promise<void>(r => { entered = r; });
    const originalStart = HubServer.prototype.start;
    const start = vi.spyOn(HubServer.prototype, "start").mockImplementation(async function(this: HubServer) {
      if (stage === "member-await") { entered(); await wait; }
      return originalStart.call(this);
    });
    const change = () => atomicWriteFileSync(join(hub.home, "hub/secrets/directory-bind"), "Changed-during-start", { mode: 0o600 });
    const f = factory(hub.home, http.entry, { directoryReady: published,
      retentionReady: () => { if (stage === "before-publication") change(); return () => {}; } });
    const runtime = new HubRuntime({ home: hub.home, log: () => {}, createServer: f.create });
    try {
      const applying = runtime.apply(hub.config);
      if (stage === "member-await") { await ready; change(); release(); }
      await applying;
      expect(start).toHaveBeenCalledOnce(); expect(published).not.toHaveBeenCalled();
      expect(runtime.directorySettings()).toBeNull(); expect(runtime.serverHealth(hub.config.hub)).toBe("unavailable");
      // Member already started: its probe must still depend on production teardown.
      if (stage === "member-await") await hub.ports.release(hub.webPort);
      expect(await refused(hub.webPort)).toBe(true); expect(await refused(hub.memberPort)).toBe(true);
    } finally { release(); await runtime.close(); start.mockRestore(); }
  });

  it.each(["recovery", "pending-apply"])("%s holds only this server, retaining the unrelated member link and honoring member disconnect", async mode => {
    const hub = await initializedHub(), config = { ...hub.config, hub_member: { enabled: true, hub: "other.example.test" } };
    const writer = createHubSettingsWriter({ home: hub.home, readHub: () => hub.config.hub, saveHub: () => {} });
    const server = { start: vi.fn(async () => {}), close: vi.fn(async () => {}), fence: vi.fn() };
    const member = { start: vi.fn(async () => {}), close: vi.fn(async () => {}), fence: vi.fn() };
    let memberCurrent!: () => boolean;
    const createMember = vi.fn(async (_cfg, current: () => boolean) => { memberCurrent = current; return member; });
    const runtime = new HubRuntime({ home: hub.home, log: () => {}, settingsWriter: writer,
      createServer: async () => server, createMember });
    const pending = vi.spyOn(writer, "pending"), recover = vi.spyOn(writer, "recover");
    try {
      await runtime.apply(config); expect(memberCurrent()).toBe(true); member.fence.mockClear();
      pending.mockReturnValue(true); recover.mockImplementation(() => { throw Error("owned refusal"); });
      if (mode === "recovery") await expect(runtime.recoverSettings(config)).rejects.toThrow("owned refusal");
      else await runtime.apply(config);
      expect(memberCurrent()).toBe(true); expect(member.fence).not.toHaveBeenCalled(); expect(member.close).not.toHaveBeenCalled();
      expect(createMember).toHaveBeenCalledOnce(); expect(server.close).toHaveBeenCalledOnce();
      expect(runtime.currentHolds()).toContainEqual(expect.objectContaining({ side: "server", reason: "settings-recovery" }));
      await runtime.apply({ ...config, hub_member: { enabled: false } });
      expect(memberCurrent()).toBe(false); expect(member.close).toHaveBeenCalledOnce(); expect(createMember).toHaveBeenCalledOnce();
    } finally { pending.mockRestore(); recover.mockRestore(); await runtime.close(); }
  });

  it("an initially held server still admits the independently configured member", async () => {
    const hub = await initializedHub(), member = { start: vi.fn(async () => {}), close: vi.fn(async () => {}), fence: vi.fn() };
    const writer = createHubSettingsWriter({ home: hub.home, readHub: () => hub.config.hub, saveHub: () => {} });
    const pending = vi.spyOn(writer, "pending").mockReturnValue(true), server = vi.fn(async () => member);
    let current!: () => boolean;
    const runtime = new HubRuntime({ home: hub.home, log: () => {}, settingsWriter: writer, createServer: server,
      createMember: async (_cfg, live) => { current = live; return member; } });
    try {
      await runtime.apply({ ...hub.config, hub_member: { enabled: true } });
      expect(member.start).toHaveBeenCalledOnce(); expect(current()).toBe(true); expect(server).not.toHaveBeenCalled();
      expect(runtime.serverHealth(hub.config.hub)).toBe("unavailable");
    } finally { pending.mockRestore(); await runtime.close(); }
  });

  it.each(["factory", "start"])("a server-only hold during a held %s cannot cancel the member startup or a newer pending apply", async phase => {
    const hub = await initializedHub(), config = { ...hub.config, hub_member: { enabled: true } };
    let entered!: () => void, release!: () => void, memberCurrent!: () => boolean;
    const ready = new Promise<void>(r => { entered = r; }), held = new Promise<void>(r => { release = r; });
    const pause = async () => { entered(); await held; };
    const server = { start: vi.fn(async () => { if (phase === "start") await pause(); }), close: vi.fn(async () => {}), fence: vi.fn() };
    const member = { start: vi.fn(async () => {}), close: vi.fn(async () => {}), fence: vi.fn() };
    const writer = createHubSettingsWriter({ home: hub.home, readHub: () => hub.config.hub, saveHub: () => {} });
    const pending = vi.spyOn(writer, "pending"), recover = vi.spyOn(writer, "recover");
    const runtime = new HubRuntime({ home: hub.home, log: () => {}, settingsWriter: writer,
      createServer: async () => { if (phase === "factory") await pause(); return server; },
      createMember: async (_cfg, current) => { memberCurrent = current; return member; } });
    try {
      const first = runtime.apply(config); await ready;
      pending.mockReturnValue(true); recover.mockImplementation(() => { throw Error("owned refusal"); });
      const refusing = expect(runtime.recoverSettings(config)).rejects.toThrow("owned refusal");
      const latest = runtime.apply({ ...config, hub: { ...hub.config.hub, name: "Held new server config" } });
      release(); await first; await latest; await refusing;
      expect(member.start).toHaveBeenCalledOnce(); expect(memberCurrent()).toBe(true); expect(member.close).not.toHaveBeenCalled();
      expect(server.start).toHaveBeenCalledTimes(phase === "factory" ? 0 : 1); expect(server.close).toHaveBeenCalledOnce();
      expect(runtime.serverHealth(hub.config.hub)).toBe("unavailable");
    } finally { release(); pending.mockRestore(); recover.mockRestore(); await runtime.close(); }
  });

  it("an old captured disposer cannot withdraw a later directory publication", async () => {
    const module = await import("../src/hub/compose/server.js"), original = module.createHubServerFactory;
    let publish!: NonNullable<import("../src/hub/compose/server.js").HubServerFactoryOptions["directoryReady"]>;
    const spy = vi.spyOn(module, "createHubServerFactory").mockImplementation(options => { publish = options.directoryReady!; return original(options); });
    const hub = await initializedHub(), runtime = new HubRuntime({ home: hub.home, log: () => {} });
    const first = { current: () => true } as import("../src/hub/settings-directory-runtime.js").HubMountedDirectory;
    const second = { current: () => true } as import("../src/hub/settings-directory-runtime.js").HubMountedDirectory;
    try {
      const oldDispose = publish(first), newDispose = publish(second); oldDispose();
      expect(runtime.directorySettings()).toBe(second); newDispose(); expect(runtime.directorySettings()).toBeNull();
    } finally { spy.mockRestore(); await runtime.close(); }
  });
});


describe.skipIf(process.platform === "win32")("durable directory startup reconciliation", () => {
  it("closes an exact pending intent after restart and the actual ready HTTPS mount", async () => {
    const r = await directoryRuntimeRig();
    try {
      const saved = r.commit(undefined, Date.now() + 300_000); await r.runtime.close(); r.build();
      await r.runtime.apply(r.hub.config);
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("ready");
      expect(r.runtime.directorySettings()!.decision.mountRecovery()).toMatchObject({state:"ready",operation:{id:saved.receiptId}});
      expect((await get(r.hub.webPort, "/hub/v1/session", r.hub.caPem)).status).toBe(200);
    } finally { await r.runtime.close(); }
  });
  it("reconstructs a post-decision crash after cold file recovery without inventing a later deadline", async () => {
    const r = await directoryRuntimeRig(), deadline = Date.now() + 300_000;
    try {
      expect(() => r.commit("directory-decision", deadline)).toThrow("stop:directory-decision"); await r.runtime.close(); r.build();
      expect(await r.runtime.recoverSettings(r.hub.config)).toBe(true); await r.runtime.apply(r.hub.config);
      expect(r.runtime.directorySettings()!.decision.mountRecovery()).toMatchObject({state:"ready",expiresAt:deadline});
    } finally { await r.runtime.close(); }
  });
  it("a refused replacement mount consumes the exact allowance in one forward restoration and serves the old content", async () => {
    const r = await directoryRuntimeRig(), old = structuredClone(r.hub.config.hub);
    try {
      const saved = r.commit(undefined, Date.now() + 300_000); await r.runtime.close(); r.build(); r.refuseNextDirectory();
      await r.runtime.apply(r.hub.config);
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("ready");
      const d = r.runtime.directorySettings()!.decision, head = d.inspect(), restored = d.operation(head.operationId!);
      expect(restored).toMatchObject({kind:"directory-compensation",compensates:saved.receiptId,directoryEpoch:2});
      expect(r.hub.config.hub.directory).toEqual(old.directory);
      const db = new Database(join(r.hub.home, SERVER_SET.database));
      try {
        expect(db.prepare("SELECT state FROM hub_settings_mount_recovery WHERE operation_id=?").get(saved.receiptId)).toEqual({state:"compensated"});
        expect(db.prepare("SELECT count(*) n FROM hub_settings_security_notices").get()).toEqual({n:2});
        expect(db.prepare("SELECT count(*) n FROM hub_sessions WHERE state='active'").get()).toEqual({n:0});
      } finally { db.close(); }
      expect((await get(r.hub.webPort, "/hub/v1/session", r.hub.caPem)).status).toBe(200);
    } finally { await r.runtime.close(); }
  });
  it.each([999, 1200])("a failed mount at clock %s keeps the expired/backward intent held without restoration", async time => {
    let now = 1000; const r = await directoryRuntimeRig(undefined, { now: () => now });
    try {
      const saved = r.commit(undefined, 1200); await r.runtime.close(); now = time; r.build(); r.refuseNextDirectory();
      await r.runtime.apply(r.hub.config);
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("unavailable");
      expect(r.runtime.currentHolds()).toMatchObject([{side:"server",reason:"settings-recovery"}]);
      r.withDecision(d => {
        expect(d.inspect()).toMatchObject({operationId:saved.receiptId,directoryEpoch:1});
        expect(d.mountRecovery()).toMatchObject({state:"pending",expiresAt:1200});
      });
      expect(await refused(r.hub.webPort)).toBe(true);
    } finally { await r.runtime.close(); }
  });
  it("a failed restored mount stays held at its new epoch and never recursively restores", async () => {
    const r = await directoryRuntimeRig();
    try {
      const saved = r.commit(undefined, Date.now() + 300_000); await r.runtime.close(); r.build(); r.refuseAllDirectories();
      await r.runtime.apply(r.hub.config);
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("unavailable");
      r.withDecision(d => {
        const op = d.operation(d.inspect().operationId!);
        expect(op).toMatchObject({kind:"directory-compensation",compensates:saved.receiptId,directoryEpoch:2});
        expect(d.mountRecovery()).toBeNull();
      });
      expect(await refused(r.hub.webPort)).toBe(true);
    } finally { await r.runtime.close(); }
  });
  it.each(["stop", "replacement"])("a held cold selection honors %s before any compensation", async mode => {
    const r = await directoryRuntimeRig(); let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    try {
      const saved = r.commit(undefined, Date.now() + 300_000); await r.runtime.close(); r.refuseNextDirectory();
      let calls = 0, enter!: () => void; const entered = new Promise<void>(resolve => { enter = resolve; });
      r.build(async () => { if (++calls === 2) { enter(); await held; } return r.entry; });
      const startup = r.runtime.apply(r.hub.config); await entered;
      if (mode === "stop") r.runtime.fence();
      else void r.runtime.apply({...r.hub.config,hub:{...r.hub.config.hub,enabled:false}});
      release(); await startup;
      r.withDecision(d => {
        expect(d.inspect()).toMatchObject({operationId:saved.receiptId,directoryEpoch:1});
        expect(d.mountRecovery()).toMatchObject({state:"pending"});
      });
      expect(await refused(r.hub.webPort)).toBe(true);
    } finally { release(); await r.runtime.close(); }
  });

  it("Stop inside the final writer staging proof cannot commit a late compensation", async () => {
    const r = await directoryRuntimeRig();
    try {
      const saved = r.commit(undefined, Date.now() + 300_000); await r.runtime.close(); r.build(); r.refuseNextDirectory();
      r.atStage(() => r.runtime.fence()); await r.runtime.apply(r.hub.config);
      r.withDecision(d => {
        expect(d.inspect()).toMatchObject({operationId:saved.receiptId,directoryEpoch:1});
        expect(d.mountRecovery()).toMatchObject({state:"pending"});
      });
      expect(r.writer.pending()).toBe(false); expect(await refused(r.hub.webPort)).toBe(true);
    } finally { await r.runtime.close(); }
  });
  it("a changed intent between cold selection and final writer proof is not the captured operation", async () => {
    const r = await directoryRuntimeRig(); let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    try {
      const saved = r.commit(undefined, Date.now() + 300_000); await r.runtime.close(); r.refuseNextDirectory();
      let calls = 0, enter!: () => void; const entered = new Promise<void>(resolve => { enter = resolve; });
      r.build(async () => { if (++calls === 3) { enter(); await held; } return r.entry; });
      const startup = r.runtime.apply(r.hub.config); await entered;
      const db = new Database(join(r.hub.home, SERVER_SET.database));
      try {
        const row = db.prepare("SELECT body FROM hub_settings_operations WHERE id=?").get(saved.receiptId) as {body:string};
        const op = JSON.parse(row.body); op.actor.requestId = randomUUID();
        db.prepare("UPDATE hub_settings_operations SET body=? WHERE id=?").run(JSON.stringify(op), saved.receiptId);
      } finally { db.close(); }
      release(); await startup;
      r.withDecision(d => expect(d.inspect()).toMatchObject({operationId:saved.receiptId,directoryEpoch:1}));
      expect(r.runtime.currentHolds()).toMatchObject([{reason:"settings-recovery"}]);
      expect(r.writer.pending()).toBe(false); expect(await refused(r.hub.webPort)).toBe(true);
    } finally { release(); await r.runtime.close(); }
  });

  it("a stale accepted-config reader never queues the wrong image after forward restoration", async () => {
    const r = await directoryRuntimeRig();
    try {
      r.commit(undefined, Date.now() + 300_000); await r.runtime.close();
      const stale = structuredClone(r.hub.config); r.build(undefined, () => stale); r.refuseNextDirectory();
      await r.runtime.apply(r.hub.config);
      expect(r.hub.config.hub.directory).not.toMatchObject({url:"ldaps://next.example.test"});
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("unavailable");
      expect(r.runtime.currentHolds()).toMatchObject([{reason:"settings-recovery"}]);
      r.withDecision(d => expect(d.inspect().directoryEpoch).toBe(2));
      expect(await refused(r.hub.webPort)).toBe(true);
    } finally { await r.runtime.close(); }
  });

  it("a live Save remount leaves its pending intent to the request instead of running startup recovery again", async () => {
    const r = await directoryRuntimeRig();
    try {
      // This runtime already completed startup. The existing private request now owns its new pending operation.
      const saved = r.commit(undefined, Date.now() + 300_000); r.refuseNextDirectory(); await r.runtime.apply(r.hub.config);
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("unavailable");
      r.withDecision(d => {
        expect(d.inspect()).toMatchObject({operationId:saved.receiptId,directoryEpoch:1});
        expect(d.mountRecovery()).toMatchObject({state:"pending"});
      });
    } finally { await r.runtime.close(); }
  });

  it.each([1, 2])("A-Off-A during startup import %s never revives the superseded attempt", async heldCall => {
    const r = await directoryRuntimeRig(); let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    try {
      const saved = r.commit(undefined, Date.now() + 300_000); await r.runtime.close(); r.refuseNextDirectory();
      let calls = 0, enter!: () => void; const entered = new Promise<void>(resolve => { enter = resolve; });
      r.build(async () => { if (++calls === heldCall) { enter(); await held; } return r.entry; });
      const startup = r.runtime.apply(r.hub.config); await entered;
      void r.runtime.apply({...r.hub.config,hub:{...r.hub.config.hub,enabled:false}}); void r.runtime.apply(r.hub.config);
      release(); await startup;
      r.withDecision(d => {
        expect(d.inspect()).toMatchObject({operationId:saved.receiptId,directoryEpoch:1});
        expect(d.mountRecovery()).toMatchObject({state:"pending"});
      });
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("unavailable");
    } finally { release(); await r.runtime.close(); }
  });
  it("an unchanged admitted view during cold selection retains the original restoration attempt", async () => {
    const r = await directoryRuntimeRig(); let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    try {
      const saved = r.commit(undefined, Date.now() + 300_000); await r.runtime.close(); r.refuseNextDirectory();
      let calls = 0, enter!: () => void; const entered = new Promise<void>(resolve => { enter = resolve; });
      r.build(async () => { if (++calls === 2) { enter(); await held; } return r.entry; });
      const startup = r.runtime.apply(r.hub.config); await entered; void r.runtime.apply(r.hub.config); release(); await startup;
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("ready");
      const d = r.runtime.directorySettings()!.decision;
      expect(d.operation(d.inspect().operationId!)).toMatchObject({kind:"directory-compensation",compensates:saved.receiptId,directoryEpoch:2});
    } finally { release(); await r.runtime.close(); }
  });
  it("A-Off-A inside final staging cannot revive the writer compensation proof", async () => {
    const r = await directoryRuntimeRig();
    try {
      const saved = r.commit(undefined, Date.now() + 300_000); await r.runtime.close(); r.build(); r.refuseNextDirectory();
      r.atStage(() => { void r.runtime.apply({...r.hub.config,hub:{...r.hub.config.hub,enabled:false}}); void r.runtime.apply(r.hub.config); });
      await r.runtime.apply(r.hub.config);
      r.withDecision(d => {
        expect(d.inspect()).toMatchObject({operationId:saved.receiptId,directoryEpoch:1});
        expect(d.mountRecovery()).toMatchObject({state:"pending"});
      });
      expect(r.writer.pending()).toBe(false);
    } finally { await r.runtime.close(); }
  });

});

const DIRECTORY_SETTINGS_PATH = "/hub/v1/admin/hub/directory";
describe.skipIf(process.platform === "win32")("configured administrator AD settings HTTP", () => {
  it.each(["inspect","fetch"] as const)("authorizes CA %s and advertises its distinct capability",async action=>{
    const operation=vi.fn(async(_input:unknown,_context:unknown)=>({ref:"fixture",certificates:[]}));
    const create=vi.fn(async()=>({[action==="inspect"?"inspectCa":"fetchCa"]:operation}) as unknown as HubDirectorySettingsControl);
    const r=await directoryRuntimeRig(undefined,{people:[NOTICE_READER],directorySettings:create});
    try{
      const path=DIRECTORY_SETTINGS_PATH+"/ca/"+action;
      expect((await directoryBrowser(r.hub,undefined,{url:"ldaps://next.example.test"},path)).status).toBe(401);
      const other=await noticeSignInForDirectory(r,NOTICE_READER);
      expect((await directoryBrowser(r.hub,other.cookie,{url:"ldaps://next.example.test"},path,{headers:{"X-AgEnD-Hub-CSRF":other.json.csrf}})).status).toBe(403);
      expect(create).not.toHaveBeenCalled();const signed=await noticeSignInForDirectory(r,ADMIN);
      expect(signed.json.features).toContain("directory-ca-v1");expect(r.http.features).toContain("directory-ca-v1");
      const body={url:"ldaps://next.example.test"};
      const result=await directoryBrowser(r.hub,signed.cookie,body,path,{headers:{"X-AgEnD-Hub-CSRF":signed.json.csrf}});
      expect(result.status).toBe(200);expect(operation).toHaveBeenCalledExactlyOnceWith(body,expect.objectContaining({actor:expect.objectContaining({kind:"hub-administrator",person:ADMIN.key})}));
    }finally{await r.runtime.close();}
  });

  it("authorizes the configured administrator before lazily acquiring the AD control", async () => {
    const read = vi.fn((_ctx: HubDirectoryProofContext) => ({ directory: { realm: "corp", profile: "openldap" }, bindPasswordSet: true }));
    const create = vi.fn(async () => ({ read }) as unknown as HubDirectorySettingsControl);
    const r = await directoryRuntimeRig(undefined, { directorySettings: create });
    try {
      const signed = await directoryBrowser(r.hub, undefined, { login: ADMIN.login, password: "Dummy-browser-only" });
      const result = await directoryBrowser(r.hub, signed.cookie, undefined, DIRECTORY_SETTINGS_PATH);
      expect(result.status).toBe(200); expect(result.json.bindPasswordSet).toBe(true);
      expect(signed.json.features).toContain("directory-settings-v1");
      expect(signed.json.features).toContain("directory-editor-v1");
      expect(r.http.features).toContain("directory-settings-v1");
      expect(r.http.features).toContain("directory-editor-v1");
      expect(create).toHaveBeenCalledOnce(); expect(read).toHaveBeenCalledOnce();
      expect(read.mock.calls[0]?.[0]).toMatchObject({ actor: { kind: "hub-administrator", person: ADMIN.key } });
    } finally { await r.runtime.close(); }
  });
  it("refuses unsigned, other-person, cross-site, CSRF, query and method requests before acquiring the control", async () => {
    const create = vi.fn(async () => ({ read: vi.fn() }) as unknown as HubDirectorySettingsControl);
    const r = await directoryRuntimeRig(undefined, { people: [NOTICE_READER], directorySettings: create });
    try {
      expect((await directoryBrowser(r.hub, undefined, undefined, DIRECTORY_SETTINGS_PATH)).status).toBe(401);
      const other = await noticeSignInForDirectory(r, NOTICE_READER), signed = await noticeSignInForDirectory(r, ADMIN);
      expect((await directoryBrowser(r.hub, other.cookie, undefined, DIRECTORY_SETTINGS_PATH)).status).toBe(403);
      expect((await directoryBrowser(r.hub, signed.cookie, {}, DIRECTORY_SETTINGS_PATH + "/prepare")).status).toBe(403);
      expect((await directoryBrowser(r.hub, signed.cookie, {}, DIRECTORY_SETTINGS_PATH + "/prepare", { headers: {
        Origin: "https://foreign.example.test", "X-AgEnD-Hub-CSRF": signed.json.csrf } })).status).toBe(403);
      expect((await directoryBrowser(r.hub, signed.cookie, undefined, DIRECTORY_SETTINGS_PATH + "?authority=host")).status).toBe(400);
      expect((await directoryBrowser(r.hub, signed.cookie, undefined, DIRECTORY_SETTINGS_PATH + "/save")).status).toBe(405);
      expect(create).not.toHaveBeenCalled();
    } finally { await r.runtime.close(); }
  });
  it.each(["sign-out", "disconnect"])("%s during lazy acquisition never reaches the control", async mode => {
    let release!: () => void, enter!: () => void, close!: () => void, settle!: () => void, released = false;
    const wait = new Promise<void>(r => { release = r; }), entered = new Promise<void>(r => { enter = r; }), closed = new Promise<void>(r => { close = r; });
    const settled = new Promise<void>(resolve => { settle = resolve; });
    const read = vi.fn(), create = vi.fn(async () => { enter(); await wait; return { read } as unknown as HubDirectorySettingsControl; });
    const r = await directoryRuntimeRig((http) => ({ ...http, handle(req, res) {
      if (req.url === DIRECTORY_SETTINGS_PATH) {
        res.once("close", close);
        const remove = res.removeListener.bind(res);
        vi.spyOn(res, "removeListener").mockImplementation((event, listener) => {
          const result = remove(event, listener); if (event === "close" && released) settle(); return result;
        });
      }
      return http.handle(req, res);
    } }), { directorySettings: create });
    const abort = new AbortController(); let pending: Promise<Awaited<ReturnType<typeof directoryBrowser>> | null> | undefined;
    try {
      const signed = await noticeSignInForDirectory(r, ADMIN);
      pending = directoryBrowser(r.hub, signed.cookie, undefined, DIRECTORY_SETTINGS_PATH, { signal: abort.signal }).catch(() => null);
      await entered;
      if (mode === "sign-out") expect((await directoryBrowser(r.hub, signed.cookie, undefined, "/hub/v1/session", { method: "DELETE",
        headers: { "X-AgEnD-Hub-CSRF": signed.json.csrf } })).status).toBe(200);
      else { abort.abort(); await closed; }
      released = true; release(); const result = await pending; pending = undefined; await settled;
      expect(result?.status ?? null).toBe(mode === "sign-out" ? 401 : null); expect(read).not.toHaveBeenCalled();
    } finally { release(); await pending?.catch(() => {}); await r.runtime.close(); }
  });
  it("omits the mark and keeps routes unavailable without a controller", async () => {
    const r = await directoryRuntimeRig();
    try {
      const signed = await noticeSignInForDirectory(r, ADMIN);
      expect(signed.json.features).not.toContain("directory-settings-v1");
      expect(signed.json.features).not.toContain("directory-editor-v1");
      expect(signed.json.features).not.toContain("directory-ca-v1");
      expect((await directoryBrowser(r.hub, signed.cookie, undefined, DIRECTORY_SETTINGS_PATH)).status).toBe(404);
    } finally { await r.runtime.close(); }
  });
  it("returns a bounded unavailable response when the private factory refuses", async () => {
    const create = vi.fn(async (): Promise<HubDirectorySettingsControl> => { throw Error("Dummy-private-bind-material"); });
    const r = await directoryRuntimeRig(undefined, { directorySettings: create });
    try {
      const signed = await noticeSignInForDirectory(r, ADMIN), result = await directoryBrowser(r.hub, signed.cookie, undefined, DIRECTORY_SETTINGS_PATH);
      expect(result.status).toBe(503); expect(result.json).toEqual({ ok: false, code: "unavailable" });
      expect(JSON.stringify(result)).not.toContain("Dummy-private-bind-material");
    } finally { await r.runtime.close(); }
  });
});

const noticeSignInForDirectory = (r: Awaited<ReturnType<typeof directoryRuntimeRig>>, who: typeof ADMIN) =>
  directoryBrowser(r.hub, undefined, { login: who.login, password: "Dummy-browser-only" });

describe.skipIf(process.platform === "win32")("AD settings public HTTP with the real shared controller", () => {
  it.each(["ready", "restored", "unknown", "stale"] as const)("runs prepare/test/Save as %s through sealed SQL, sessions and original HTTPS", async outcome => {
    let control: HubDirectorySettingsControl | undefined, r!: Awaited<ReturnType<typeof directoryRuntimeRig>>;
    let commit: ReturnType<typeof vi.spyOn> | undefined;
    const personal = vi.fn(async () => { throw Error("personal credentials reached candidate"); });
    const candidate = vi.fn(() => ({ realm: "corp", signIn: personal,
      checkEligibility: async () => outcome === "unknown" ? { eligible: false as const, reason: "unavailable" as const }
        : { eligible: true as const, person: ADMIN }, close: async () => {} }));
    const create = async () => control ??= createHubDirectorySettingsControl({ hubId: String(r.hub.config.hub.hubId),
      mounted: () => r.runtime.directorySettings(), writer: () => r.writer.directory!, createDirectory: candidate, probeTls: async () => "a".repeat(64),
      withDecision: work => r.runtime.withDirectoryDecision(String(r.hub.config.hub.hubId), work, () => true),
      remount: () => r.runtime.apply(r.hub.config), current: () => true });
    r = await directoryRuntimeRig(undefined, { directorySettings: create });
    const beforeDirectory = structuredClone(r.hub.config.hub.directory);
    try {
      const signed = await noticeSignInForDirectory(r, ADMIN), headers = { "X-AgEnD-Hub-CSRF": signed.json.csrf };
      const readsBefore = r.eligibility, view = await directoryBrowser(r.hub, signed.cookie, undefined, DIRECTORY_SETTINGS_PATH);
      expect(r.eligibility - readsBefore).toBe(0); // M-4150: the management check reads the admin's kept answer (sign-in just read it)
      expect(view.status).toBe(200); expect(view.json.reauthentication).toBe("recent"); expect(view.json.bindPasswordSet).toBe(true);
      expect(view.json.directory.bindPasswordRef).toBeUndefined(); expect(JSON.stringify(view.json)).not.toContain(BIND);
      const { realm: _realm, profile: _profile, ...directory } = view.json.directory;
      const prepared = await directoryBrowser(r.hub, signed.cookie, { directory: { ...directory, url: "ldaps://next.example.test" },
        bindPassword: "Dummy-next-bind-only" }, DIRECTORY_SETTINGS_PATH + "/prepare", { headers });
      expect(prepared.status).toBe(200); expect(prepared.json.trust).toMatchObject({ server: "ldaps://next.example.test:636", leafFingerprint: "A".repeat(64) });
      const ref = prepared.json.ref, confirmation = prepared.json.trust.challenge;
      expect((await directoryBrowser(r.hub, signed.cookie, { ref }, DIRECTORY_SETTINGS_PATH + "/test", { headers })).status).toBe(409);
      const tested = await directoryBrowser(r.hub, signed.cookie, { ref, confirmation }, DIRECTORY_SETTINGS_PATH + "/test", { headers });
      expect(tested.status).toBe(outcome === "unknown" ? 503 : 200);
      if (outcome === "restored") r.refuseNextDirectory();
      if (outcome === "stale") commit = vi.spyOn(r.writer.directory!, "commit").mockImplementation(() => { throw new HubSettingsError("stale"); });
      const saved = await directoryBrowser(r.hub, signed.cookie, { ref, confirmation }, DIRECTORY_SETTINGS_PATH + "/save", { headers });
      expect(saved.status).toBe(outcome === "ready" ? 200 : outcome === "stale" ? 409 : 503); expect(personal).not.toHaveBeenCalled();
      expect(candidate).toHaveBeenCalledWith(expect.anything(), { bindPassword: "Dummy-next-bind-only" }, { expectedServerFingerprint: "A".repeat(64) });
      if (outcome === "unknown" || outcome === "stale") {
        expect(r.runtime.directoryDecision()!.inspect().directoryEpoch).toBe(0); expect(saved.cookie).toBe("");
        expect((await directoryBrowser(r.hub, signed.cookie)).json.signedIn).toBe(true);
        if (outcome === "stale") expect(saved.json).toEqual({ ok: false, code: "stale", committed: false });
      } else {
        expect(saved.json.state).toBe(outcome);
        expect((await directoryBrowser(r.hub, signed.cookie)).json.signedIn).toBe(false);
        const operation = r.withDecision(d => d.operation(saved.json.receiptId));
        expect(operation.recipients).toEqual([{ kind: "host", sink: "owner-needs-you" }, { kind: "person", person: ADMIN.key }]);
        expect(operation.changes).toEqual(["server", "secret"]);
        expect(operation.actor).toMatchObject({ kind: "hub-administrator", person: ADMIN.key });
        if (outcome === "ready") {
          expect((await directoryBrowser(r.hub, saved.cookie)).json.admin).toBe(true);
          const after = await directoryBrowser(r.hub, saved.cookie, undefined, DIRECTORY_SETTINGS_PATH);
          expect(after.json.reauthentication).toBe("required"); // Successor never inherits the old authentication proof.
        } else expect(saved.cookie).toBe("");
      }
      if (outcome !== "ready") expect(r.hub.config.hub.directory).toEqual(beforeDirectory);
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("ready");
    } finally { commit?.mockRestore(); await control?.close(); await r.runtime.close(); }
  });
  it("requires renewed OLD-directory authentication after five minutes and no trust click for a same-host search change", async () => {
    let now = 1000, control: HubDirectorySettingsControl | undefined, r!: Awaited<ReturnType<typeof directoryRuntimeRig>>;
    const personal = vi.fn(async () => { throw Error("personal credentials reached candidate"); });
    const create = async () => control ??= createHubDirectorySettingsControl({ hubId: String(r.hub.config.hub.hubId),
      mounted: () => r.runtime.directorySettings(), writer: () => r.writer.directory!, current: () => true, now: () => now,
      createDirectory: () => ({ realm: "corp", signIn: personal, checkEligibility: async () => ({ eligible: true, person: ADMIN }), close: async () => {} }),
      probeTls: async () => "A".repeat(64), withDecision: work => r.runtime.withDirectoryDecision(String(r.hub.config.hub.hubId), work, () => true),
      remount: () => r.runtime.apply(r.hub.config) });
    r = await directoryRuntimeRig(undefined, { now: () => now, directorySettings: create });
    try {
      const signed = await noticeSignInForDirectory(r, ADMIN), headers = { "X-AgEnD-Hub-CSRF": signed.json.csrf };
      const old = r.runtime.directorySettings()!.source().directory, reauth = vi.spyOn(old, "signIn");
      now += 300_000;
      const view = await directoryBrowser(r.hub, signed.cookie, undefined, DIRECTORY_SETTINGS_PATH);
      expect(view.json.reauthentication).toBe("required");
      const { realm: _realm, profile: _profile, ...directory } = view.json.directory;
      const prepare = () => directoryBrowser(r.hub, signed.cookie, { directory: { ...directory, baseDn: "ou=people,dc=example,dc=test" } }, DIRECTORY_SETTINGS_PATH + "/prepare", { headers });
      const first = await prepare(); expect(first.json.trust).toBeNull();
      expect((await directoryBrowser(r.hub, signed.cookie, { ref: first.json.ref }, DIRECTORY_SETTINGS_PATH + "/save", { headers })).json.code).toBe("reauthentication");
      expect(r.runtime.directoryDecision()!.inspect().directoryEpoch).toBe(0);
      const second = await prepare();
      const saved = await directoryBrowser(r.hub, signed.cookie, { ref: second.json.ref, credentials: { login: ADMIN.login, password: "Dummy-browser-only" } }, DIRECTORY_SETTINGS_PATH + "/save", { headers });
      expect(saved.status).toBe(200); expect(saved.json.state).toBe("ready");
      expect(reauth).toHaveBeenCalledExactlyOnceWith(ADMIN.login, "Dummy-browser-only"); expect(personal).not.toHaveBeenCalled();
      expect(r.withDecision(d => d.operation(saved.json.receiptId).changes)).toEqual(["search"]);
    } finally { await control?.close(); await r.runtime.close(); }
  });
});

describe.skipIf(process.platform === "win32")("local directory settings while off or held", () => {
  const off = async (r: Awaited<ReturnType<typeof directoryRuntimeRig>>) => {
    r.hub.config.hub = { ...r.hub.config.hub, enabled: false };
    atomicWriteFileSync(join(r.hub.home, "fleet.yaml"), yaml.dump(r.hub.config), { mode: 0o600 });
    await r.runtime.apply(r.hub.config);
  };
  it("reuses one cold source without an AD sign-in or any listener", async () => {
    const r = await directoryRuntimeRig(), retired = r.runtime.directorySettings()!; await off(r);
    const before = { creates: r.creates, eligibility: r.eligibility };
    try {
      const [a, b] = await Promise.all([r.runtime.acquireDirectorySettings(), r.runtime.acquireDirectorySettings()]);
      expect(a).toBe(b); expect(r.creates).toBe(before.creates + 1); expect(r.eligibility).toBe(before.eligibility);
      expect(a.source().config.url).toBe((r.hub.config.hub.directory as { url: string }).url);
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("off");
      expect(() => a.sessions()).toThrow(); expect(await r.runtime.acquireDirectorySettings()).toBe(a);
      // Model a stale generation reference; the cold lease owns the new source's SQL proof basis.
      const internal = r.runtime as unknown as { mountedDirectory: typeof retired | null };
      internal.mountedDirectory = retired;
      try { expect(r.runtime.directoryDecision() === a.decision).toBe(true); }
      finally { internal.mountedDirectory = null; }

    } finally { await r.runtime.close(); }
  });
  it("Save while off changes the sealed source and epoch through the existing writer without starting", async () => {
    const r = await directoryRuntimeRig(); await off(r); await r.runtime.acquireDirectorySettings();
    const control = createHubDirectorySettingsControl({ hubId: String(r.hub.config.hub.hubId), mounted: () => r.runtime.directorySettings(),
      writer: () => r.writer.directory!, current: () => true, probeTls: async () => "A".repeat(64),
      createDirectory: () => ({ realm: ADMIN.key.realm, checkEligibility: async () => ({ eligible: true, person: ADMIN }), close: async () => {} }) as any,
      withDecision: work => r.runtime.withDirectoryDecision(String(r.hub.config.hub.hubId), work, () => true),
      remount: async () => { await r.runtime.apply(r.hub.config); await r.runtime.acquireDirectorySettings(); } });
    try {
      const { realm: _realm, profile: _profile, bindPasswordRef: _ref, ...directory } = r.runtime.directorySettings()!.source().config;
      const draft = await control.prepare({ directory: { ...directory, baseDn: "ou=people,dc=example,dc=test" } }, { actor: r.actor, current: () => true });
      expect(draft.trust).toBeNull();
      const saved = await control.apply({ ref: draft.ref }, { actor: r.actor, current: () => true });
      expect(saved.state).toBe("ready"); expect(saved.directoryEpoch).toBe(1);
      expect(r.hub.config.hub.enabled).toBe(false); expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("off");
      expect(r.runtime.directorySettings()!.source().config.baseDn).toBe("ou=people,dc=example,dc=test");
      expect(r.eligibility).toBe(0);
      r.hub.config.hub.enabled = true; await r.runtime.apply(r.hub.config);
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("ready"); expect(r.runtime.directorySettings()!.source().epoch).toBe(1);
    } finally { await control.close(); await r.runtime.close(); }
  });
  it("drains the cold physical pool before creating a live replacement", async () => {
    const r = await directoryRuntimeRig(); await off(r); const source = await r.runtime.acquireDirectorySettings();
    let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
    const read = source.withDirectoryRead(ADMIN.key, async () => { await held; });
    let replaced = false; const creates = r.creates;
    r.hub.config.hub.enabled = true;
    const replacement = r.runtime.apply(r.hub.config).then(() => { replaced = true; });
    try {
      expect(source.current()).toBe(false);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(replaced).toBe(false); expect(r.creates).toBe(creates);
      release(); await read; await replacement;
      expect(r.creates).toBe(creates + 1); expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("ready");
    } finally { release(); await read; await replacement; await r.runtime.close(); }
  });
  it("Stop retains a cold source until its last physical read settles", async () => {
    const r = await directoryRuntimeRig(); await off(r); const source = await r.runtime.acquireDirectorySettings();
    let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
    const read = source.withDirectoryRead(ADMIN.key, async () => { await held; });
    let stopped = false; const closing = r.runtime.close().then(() => { stopped = true; });
    try {
      // Drain the other close participant explicitly; only the cold source still owns physical work.
      await (r.runtime as unknown as { mount: { close(): Promise<void> } }).mount.close();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(stopped).toBe(false); expect(source.current()).toBe(false);
      release(); await read; await closing; expect(stopped).toBe(true);
    } finally { release(); await read; await closing; }
  });
  it("does not admit a configured member connection while reading local stopped settings", async () => {
    const r = await directoryRuntimeRig(); await r.runtime.close();
    const config = { ...r.hub.config, hub: { ...r.hub.config.hub, enabled: false }, hub_member: { enabled: true, fixture: "not yet applied" } };
    const createMember = vi.fn(async () => ({ start: async () => {}, fence: () => {}, close: async () => {} }));
    const runtime = new HubRuntime({ home: r.hub.home, log: () => {}, readConfig: () => config, createMember,
      components: { http: async () => r.entry }, createDirectory: () => ({ realm: ADMIN.key.realm, close: async () => {} }) as any });
    try { await runtime.acquireDirectorySettings(); expect(createMember).not.toHaveBeenCalled(); }
    finally { await runtime.close(); }
  });
  it("can inspect a sealed source when a listener port is held, without claiming the server is ready", async () => {
    const r = await directoryRuntimeRig(); await off(r);
    const blocker = createNetServer();
    const port = (r.hub.config.hub.webListen as { port: number }).port;
    await new Promise<void>((resolve, reject) => { blocker.once("error", reject); blocker.listen(port, "127.0.0.1", resolve); });
    let control: HubDirectorySettingsControl | undefined;
    try {
      r.hub.config.hub.enabled = true;
      await r.runtime.apply(r.hub.config);
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("unavailable");
      const source = await r.runtime.acquireDirectorySettings();
      expect(source.current()).toBe(true); expect(source.source().epoch).toBe(0);
      expect(blocker.listening).toBe(true); expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("unavailable");
      const before = structuredClone(r.hub.config.hub.directory);
      control = createHubDirectorySettingsControl({ hubId: String(r.hub.config.hub.hubId), mounted: () => r.runtime.directorySettings(),
        writer: () => r.writer.directory!, current: () => true, probeTls: async () => "A".repeat(64),
        createDirectory: () => ({ realm: ADMIN.key.realm, checkEligibility: async () => ({ eligible: true, person: ADMIN }), close: async () => {} }) as any,
        withDecision: work => r.runtime.withDirectoryDecision(String(r.hub.config.hub.hubId), work, () => true),
        // Simulate another authorized read publishing a headless source after the failed listener mount.
        remount: async () => { await r.runtime.apply(r.hub.config); await r.runtime.acquireDirectorySettings(); } });
      const { realm: _realm, profile: _profile, bindPasswordRef: _ref, ...directory } = source.source().config;
      const draft = await control.prepare({ directory: { ...directory, baseDn: "ou=people,dc=example,dc=test" } }, { actor: r.actor, current: () => true });
      const saved = await control.apply({ ref: draft.ref }, { actor: r.actor, current: () => true }).then(result => result, error => ({ code: error.code }));
      expect(saved).toEqual({ code: "unavailable" });
      expect(r.hub.config.hub.directory).toEqual(before); expect(r.runtime.directorySettings()!.source().epoch).toBe(2);
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("unavailable");

    } finally { await control?.close(); await r.runtime.close(); await new Promise<void>(resolve => blocker.close(() => resolve())); }
  });
  it.each(["constructor", "microtask"])("Refresh in a %s waits for stale driver cleanup before any replacement", async when => {
    const r = await directoryRuntimeRig(); await r.runtime.close();
    const config = { ...r.hub.config, hub: { ...r.hub.config.hub, enabled: false } };
    let runtime!: HubRuntime, release!: () => void, reached!: () => void, refreshed: Promise<void> | undefined;
    const held = new Promise<void>(resolve => { release = resolve; }), closing = new Promise<void>(resolve => { reached = resolve; });
    let first = true;
    const createDirectory = vi.fn(() => {
      if (first) { first = false;
        if (when === "constructor") refreshed = runtime.refresh(); else queueMicrotask(() => { refreshed = runtime.refresh(); });
        return { realm: ADMIN.key.realm, close: async () => { reached(); await held; } } as any; }
      return { realm: ADMIN.key.realm, signIn: async () => ({ ok: false, reason: "invalid-credentials" }), checkEligibility: async () => ({ eligible: false, reason: "disabled" }), close: async () => {} } as any;
    });
    runtime = new HubRuntime({ home: r.hub.home, log: () => {}, readConfig: () => config, createDirectory, components: { http: async () => r.entry } });
    await runtime.apply(config);
    const pending = runtime.acquireDirectorySettings().catch(error => error);
    try {
      await Promise.race([closing, pending.then(() => undefined)]); let finished = false; const refresh = refreshed!.then(() => { finished = true; });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(finished).toBe(false); expect(createDirectory).toHaveBeenCalledOnce(); expect(runtime.directorySettings()).toBeNull();
      release(); expect(await pending).toBeInstanceOf(Error); await refresh;
      expect((await runtime.acquireDirectorySettings()).current()).toBe(true); expect(createDirectory).toHaveBeenCalledTimes(2);
    } finally { release(); await pending; await refreshed; await runtime.close(); }
  });
  it.each(["replacement", "Run", "Stop"])("retains a failed constructor cleanup until its driver acknowledges %s", async mode => {
    const r = await directoryRuntimeRig(); await r.runtime.close();
    const config = { ...r.hub.config, hub: { ...r.hub.config.hub, enabled: false } };
    const secretPath = join(r.hub.home, "hub/secrets/directory-bind"), secret = readFileSync(secretPath);
    let release!: () => void, enter!: () => void, attempts = 0;
    const held = new Promise<void>(resolve => { release = resolve; }), entered = new Promise<void>(resolve => { enter = resolve; });
    const close = vi.fn(async () => { if (++attempts === 1) throw Error("injected cleanup failure"); enter(); await held; });
    const createDirectory = vi.fn(() => {
      if (createDirectory.mock.calls.length === 1) { writeFileSync(secretPath, "changed during construction"); return { realm: ADMIN.key.realm, close } as any; }
      return { realm: ADMIN.key.realm, signIn: async () => ({ ok: false, reason: "invalid-credentials" }), checkEligibility: async () => ({ eligible: false, reason: "disabled" }), close: async () => {} } as any;
    });
    const runtime = new HubRuntime({ home: r.hub.home, log: () => {}, readConfig: () => config, createDirectory, components: { http: async () => r.entry } });
    await runtime.apply(config);
    // Observe only the cold connection, after the original live generation has physically closed.
    const probe = new Database(":memory:"), closeDb = vi.spyOn(Object.getPrototypeOf(probe), "close");
    let continuation: Promise<unknown> | undefined;
    try {
      await expect(runtime.acquireDirectorySettings()).rejects.toThrow();
      expect(createDirectory).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce();
      expect(closeDb).not.toHaveBeenCalled(); expect(runtime.directorySettings()).toBeNull();
      writeFileSync(secretPath, secret);
      if (mode === "Run") config.hub.enabled = true;
      continuation = mode === "Stop" ? runtime.close() : mode === "Run" ? runtime.apply(config) : runtime.acquireDirectorySettings();
      let completed = false; const result = continuation.then(value => { completed = true; return value; });
      await Promise.race([entered, result.then(() => undefined)]); await new Promise<void>(resolve => setImmediate(resolve));
      expect(completed).toBe(false); expect(createDirectory).toHaveBeenCalledOnce(); expect(closeDb).not.toHaveBeenCalled();
      release(); await result;
      // The state DB closes before the separate lease DB, even after a failed drain.
      expect(closeDb.mock.contexts.map(db => (db as Database.Database).name)).toEqual([
        join(r.hub.home, "hub", "hub.sqlite"),
        join(realpathSync(r.hub.home), ".hub-owner.sqlite"),
      ]);
      expect(createDirectory).toHaveBeenCalledTimes(mode === "Stop" ? 1 : 2);
    } finally { release(); writeFileSync(secretPath, secret); await continuation?.catch(() => {}); await runtime.close(); closeDb.mockRestore(); probe.close(); }
  });
  it.each(["unchanged", "ABA", "Refresh", "Stop"])("a held cold selection has the expected lifetime after %s", async mode => {
    const r = await directoryRuntimeRig(); await r.runtime.close();
    r.hub.config.hub.enabled = false;
    let release!: () => void, entered!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
    const createDirectory = vi.fn(() => ({ realm: ADMIN.key.realm }) as any);
    const runtime = new HubRuntime({ home: r.hub.home, log: () => {}, readConfig: () => r.hub.config, createDirectory,
      components: { http: async () => { entered(); await held; return r.entry; } } });
    await runtime.apply(r.hub.config);
    const pending = runtime.acquireDirectorySettings().catch(error => error);
    try {
      await started;
      if (mode === "ABA") {
        const original = structuredClone(r.hub.config.hub);
        r.hub.config.hub = { ...original, name: "Different off-state image" }; await runtime.apply(r.hub.config);
        r.hub.config.hub = original; await runtime.apply(r.hub.config);
      } else if (mode === "Refresh") await runtime.refresh();
      else if (mode === "Stop") runtime.fence();
      release(); const outcome = await pending;
      if (mode === "unchanged") { expect(outcome.current()).toBe(true); expect(createDirectory).toHaveBeenCalledOnce(); }
      else { expect(outcome).toBeInstanceOf(Error); expect(createDirectory).not.toHaveBeenCalled(); expect(runtime.directorySettings()).toBeNull(); }
    } finally { release(); await pending; await runtime.close(); }
  });
});

describe.skipIf(process.platform === "win32")("directory Save decision borrowing", () => {
  it.each(["unchanged", "ABA"])("%s cold import retains its original admission ticket", async mode => {
    const r = await directoryRuntimeRig(); await r.runtime.close();
    let release!: () => void, enter!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; }), entered = new Promise<void>(resolve => { enter = resolve; });
    const service = { start: async () => {}, fence: () => {}, close: async () => {} };
    const runtime = new HubRuntime({ home: r.hub.home, log: () => {}, readConfig: () => r.hub.config,
      components: { http: async () => { enter(); await wait; return r.entry; } }, createServer: async () => service });
    const work = vi.fn((d: HubDirectorySettingsDecision) => d.inspect().directoryEpoch);
    const borrowing = runtime.withDirectoryDecision(String(r.hub.config.hub.hubId), work, () => true).catch(error => error);
    try {
      await entered;
      if (mode === "ABA") {
        await runtime.apply(r.hub.config);
        await runtime.apply({ ...r.hub.config, hub: { ...r.hub.config.hub, enabled: false } });
        await runtime.apply(r.hub.config);
      }
      release(); const result = await borrowing;
      if (mode === "ABA") { expect(result).toBeInstanceOf(Error); expect(work).not.toHaveBeenCalled(); }
      else { expect(result).toBe(0); expect(work).toHaveBeenCalledOnce(); }
    } finally { release(); await borrowing; await runtime.close(); }
  });
  it("refuses another Hub and asynchronous callback escape on the mounted participant", async () => {
    const r = await directoryRuntimeRig(), work = vi.fn(() => 0);
    try {
      await expect(r.runtime.withDirectoryDecision(randomUUID(), work, () => true)).rejects.toThrow("owner changed");
      expect(work).not.toHaveBeenCalled();
      await expect(r.runtime.withDirectoryDecision(String(r.hub.config.hub.hubId), async d => d.inspect(), () => true)).rejects.toThrow("synchronous");
      expect(await r.runtime.withDirectoryDecision(String(r.hub.config.hub.hubId), d => d.inspect().directoryEpoch, () => true)).toBe(0);
      let retained: HubDirectorySettingsDecision | undefined;
      await r.runtime.withDirectoryDecision(String(r.hub.config.hub.hubId), d => { retained = d; return 0; }, () => true);
      expect(() => retained!.inspect()).toThrow("owner changed");
    } finally { await r.runtime.close(); }
  });
});

/** Production factory wiring: no manual consent migration or dependency injection in this fixture. */
describe.skipIf(process.platform === "win32")("room consent factory composition", () => {
  it("keeps the personal-agent schema and refuses existing Runtime entry points", async () => {
    const r = await directoryRuntimeRig();
    try {
      const plan = hubServerDatabasePlan(r.hub.config.hub, r.entry.migrations);
      expect(plan.migrations.filter(m => m.component === "s3-personal-agents")).toHaveLength(1);
      expect(r.deps.personalAgents).toBeUndefined();
      r.deps.uow.atomic(tx => {
        const db = hubTxDatabase(tx);
        expect(db.prepare("SELECT version FROM hub_schema WHERE component='s3-personal-agents'").get()).toEqual({ version: 1 });
        expect(db.prepare("SELECT COUNT(*) AS n FROM hub_personal_agents").get()).toEqual({ n: 0 });
      });
      const signed = await directoryBrowser(r.hub, undefined, { login: ADMIN.login, password: "Dummy-browser-only" });
      expect(signed.json.features).not.toContain("personal-agents-v1");
      expect((await directoryBrowser(r.hub, signed.cookie, undefined, "/hub/v1/admin/personal-agents")).status).toBe(404);
      expect((await directoryBrowser(r.hub, signed.cookie, undefined, "/hub/v1/me/personal-agent")).status).toBe(410);
      const retired = await directoryBrowser(r.hub, undefined, {}, "/runtime/v1/enroll-hello");
      expect(retired).toMatchObject({ status: 410, json: { code: "hubPointer.personalRetired" } });
      const closed = await new Promise<{ code: number; text: string }>((resolve, reject) => {
        const tls = { servername: "hub.example.test", ca: r.hub.caPem };
        const ws = new WebSocket(`wss://127.0.0.1:${r.hub.webPort}${RUNTIME_CONNECT_PATH}`, tls);
        ws.once("error", reject);
        ws.once("close", (code, reason) => resolve({ code, text: reason.toString() }));
      });
      expect(closed).toEqual({ code: 1008, text: "Personal agents are replaced by My AI apps: connect your own Claude Code or Codex there." });
      // M-5329: a message over the limit ends the connection at once, still after the goodbye.
      const ended = await new Promise<string>((resolve, reject) => {
        const socket = tlsConnect({ host: "127.0.0.1", port: r.hub.webPort, servername: "hub.example.test", ca: r.hub.caPem }); let seen = "", sent = false;
        const late = setTimeout(() => { socket.destroy(); reject(new Error("the connection stayed open")); }, 5000);
        socket.on("secureConnect", () => socket.write(`GET ${RUNTIME_CONNECT_PATH} HTTP/1.1\r\nHost: hub.example.test\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nSec-WebSocket-Version: 13\r\n\r\n`));
        socket.on("data", chunk => { seen += chunk.toString("latin1");
          if (!sent && seen.includes("\r\n\r\n")) { sent = true; socket.write(Buffer.from([0x82, 0x80 | 126, 0x20, 0x00, 0, 0, 0, 0])); } });   // a masked binary frame of 8192 bytes, header only
        socket.on("error", error => { clearTimeout(late); reject(error); }); socket.on("close", () => { clearTimeout(late); resolve(seen); });
      });
      expect(ended).toContain("101 Switching Protocols"); expect(ended).toContain("Personal agents are replaced by My AI apps");
    } finally { await r.runtime.close(); }
  });

  it("freezes a previously published personal agent when the Hub starts again", async () => {
    const r = await directoryRuntimeRig(undefined, { people: [NOTICE_READER] });
    const exposureId = randomUUID(), agentId = randomUUID(), now = Date.now();
    const owner = personKeyString(ADMIN.key), reader = personKeyString(NOTICE_READER.key);
    const readExposure = (db: Database.Database) =>
      db.prepare("SELECT state, frozen_through FROM hub_exposures WHERE id=?").get(exposureId);
    try {
      r.deps.uow.atomic(tx => {
        const db = hubTxDatabase(tx);
        db.prepare("INSERT INTO hub_personal_agents(id,owner,machine_id,cli,created_at,updated_at) VALUES(?,?,?,'codex',?,?)")
          .run(agentId, owner, randomUUID(), now, now);
        db.prepare(`INSERT INTO hub_exposures(id,owner,display_name,revision,state,updated_at,source_kind,personal_agent_id)
          VALUES(?,?,?,3,'published',?,'personal',?)`).run(exposureId, owner, "Example personal agent", now, agentId);
        db.prepare(`INSERT INTO hub_grants(id,revision,owner,exposure_id,exposure_revision,approved_by,approved_at,subject,permissions,starts_at,expires_at,state)
          VALUES(?,1,?,?,3,?,?,?,'["ask"]',?,?,'active')`).run(randomUUID(), owner, exposureId, owner, now, reader, now, now + 60_000);
      });
      expect(r.deps.uow.atomic(tx => readExposure(hubTxDatabase(tx)))).toEqual({ state: "published", frozen_through: -1 });

      await r.runtime.close();
      r.build();
      await r.runtime.apply(r.hub.config);
      expect(r.runtime.serverHealth(r.hub.config.hub), JSON.stringify(r.runtime.currentHolds())).toBe("ready");
      expect(r.deps.uow.atomic(tx => readExposure(hubTxDatabase(tx)))).toEqual({ state: "frozen", frozen_through: 3 });

      const session = await directoryBrowser(r.hub, undefined, { login: NOTICE_READER.login, password: "Dummy-browser-only" });
      expect(session.status).toBe(200);
      expect(await directoryBrowser(r.hub, session.cookie, undefined, "/hub/v1/exposures"))
        .toMatchObject({ status: 200, json: { askable: [] } });
    } finally { await r.runtime.close(); }
  });

  it("registers Team migrations and mounts Team routes through the sealed Hub factory", async () => {
    const r = await directoryRuntimeRig();
    try {
      const plan = hubServerDatabasePlan(r.hub.config.hub, r.entry.migrations);
      const names = plan.migrations.map(m => m.component);
      expect(names.filter(name => name === "s5-teams")).toHaveLength(1);
      expect(names.filter(name => name === "s5-team-management")).toHaveLength(1);
      expect(names.filter(name => name === "s3-team-grants")).toHaveLength(1);
      expect(names.indexOf("s3-team-grants")).toBeGreaterThan(names.indexOf("s3-grant-subjects"));
      expect(Reflect.get(r.deps, "teams")).toBeTypeOf("function");
      r.deps.uow.atomic(tx => {
        const db = hubTxDatabase(tx);
        expect(db.prepare("SELECT COUNT(*) AS n FROM hub_teams").get()).toEqual({ n: 0 });
        expect(db.prepare("SELECT version FROM hub_schema WHERE component='s3-team-grants'").get()).toEqual({ version: 1 });
      });
      const root = await directoryBrowser(r.hub, undefined, { login: ADMIN.login, password: "Dummy-browser-only" });
      expect(root.json.features).toContain("teams-v1");
      expect((await directoryBrowser(r.hub, root.cookie, undefined, "/hub/v1/teams")).json).toEqual({ teams: [] });
      const created = await directoryBrowser(r.hub, root.cookie, { name: "Allowed-list fixture" }, "/hub/v1/teams",
        { headers: { "X-AgEnD-Hub-CSRF": root.json.csrf } });
      expect(created.status).toBe(201);
      const teamId = created.json.team.id;
      // Private policy fixture only: pin the production factory's local Used-for callback, not another policy writer.
      r.deps.uow.atomic(tx => {
        const db = hubTxDatabase(tx), row = db.prepare("SELECT body FROM hub_group_policy").get() as { body: string };
        const policy = JSON.parse(row.body);
        policy.teams = [{ teamId, name: "Allowed-list fixture", allow: ["ask_agents"], maxFleets: 1 }];
        db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(policy));
      });
      const detail = await directoryBrowser(r.hub, root.cookie, undefined, `/hub/v1/teams/${teamId}`);
      expect(detail.json.team.impact.allowedList).toBe(true);
    } finally { await r.runtime.close(); }
  });

  it("registers consent once after the room schema before mounting the real HTTP entry", async () => {
    const r = await directoryRuntimeRig();
    try {
      const plan = hubServerDatabasePlan(r.hub.config.hub, r.entry.migrations);
      const index = plan.migrations.findIndex(m => m.component === HUB_ROOM_INVITATIONS_MIGRATION.component);
      const roomsIndex = plan.migrations.findIndex(m => m.component === "s3-rooms");
      expect(plan.migrations.filter(m => m.component === HUB_ROOM_INVITATIONS_MIGRATION.component)).toHaveLength(1);
      expect(roomsIndex).toBeGreaterThanOrEqual(0); expect(index).toBeGreaterThan(roomsIndex);
      expect(Reflect.get(r.deps, "roomInvitations")).toBeTypeOf("function");
      r.deps.uow.atomic(tx => {
        const db = hubTxDatabase(tx);
        expect(db.prepare("SELECT version FROM hub_schema WHERE component=?").get(HUB_ROOM_INVITATIONS_MIGRATION.component)).toEqual({ version: 1 });
        expect(db.prepare("SELECT COUNT(*) AS n FROM hub_room_invitations").get()).toEqual({ n: 0 });
      });
    } finally { await r.runtime.close(); }
  });

  it("retains pending consent across a sealed-Hub restart, then accepts and lets the linked owner remove its agent", async () => {
    const r = await directoryRuntimeRig(undefined, { people: [NOTICE_READER] });
    try {
      const root = await directoryBrowser(r.hub, undefined, { login: ADMIN.login, password: "Dummy-browser-only" });
      const headers = { "X-AgEnD-Hub-CSRF": root.json.csrf };
      const created = await directoryBrowser(r.hub, root.cookie, { name: "Consent project" }, "/hub/v1/rooms", { headers });
      expect(created.status).toBe(200);
      const roomId = created.json.room.id, fleetId = randomUUID(), exposureId = randomUUID();
      r.deps.store.mutate({ at: Date.now(), requestId: randomUUID(), actor: { kind: "person", person: ADMIN.key }, action: "test.fleet", result: "completed" }, state => {
        state.fleets.push({ id: fleetId, owner: NOTICE_READER.key, credentialHash: "a".repeat(64), generation: 1, status: "active" });
      });
      const fleetLink = { fleetId, owner: NOTICE_READER.key, linkEpoch: 1,
        features: new Set(["welcome-caps-v1", "fleet-update-v1", "owner-manage-v1"]), current: () => true };
      await r.http.receive({ v: 1, type: "exposure.snapshot", requestId: randomUUID(), linkEpoch: 1, payload: { revision: 1,
        exposures: [{ id: exposureId, fleetId, owner: NOTICE_READER.key, displayName: "Project notes", revision: 1,
          state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) }] } },
      fleetLink);
      const grant = await r.http.owner!({ op: "grant", operationId: randomUUID(), input: {
        exposureId, exposureRevision: 1, login: ADMIN.login, days: 7, subject: { kind: "person", person: ADMIN.key },
      } }, fleetLink);
      expect(grant.result).toMatchObject({ ok: true });
      const invited = await directoryBrowser(r.hub, root.cookie, { agents: [exposureId] }, `/hub/v1/rooms/${roomId}/invitations`, { headers });
      expect(invited.status).toBe(200);
      const invitationId = invited.json.invited[0].id;
      await r.runtime.close();
      await r.build().apply(r.hub.config);
      expect(r.runtime.serverHealth(r.hub.config.hub)).toBe("ready");
      const owner = await directoryBrowser(r.hub, undefined, { login: NOTICE_READER.login, password: "Dummy-browser-only" });
      const ownerHeaders = { "X-AgEnD-Hub-CSRF": owner.json.csrf };
      const pending = await directoryBrowser(r.hub, owner.cookie, undefined, "/hub/v1/invitations");
      expect(pending.status).toBe(200);
      expect(pending.json.invitations).toEqual([expect.objectContaining({ id: invitationId, agent: { exposureId, name: "Project notes" } })]);
      const accepted = await directoryBrowser(r.hub, owner.cookie, {}, `/hub/v1/invitations/${invitationId}/accept`, { headers: ownerHeaders });
      expect(accepted).toMatchObject({ status: 200, json: { ok: true } });
      r.deps.uow.atomic(tx => {
        const db = hubTxDatabase(tx);
        expect(db.prepare("SELECT COUNT(*) AS n FROM hub_room_members WHERE room_id=? AND kind='agent' AND subject=?").get(roomId, exposureId)).toEqual({ n: 1 });
        expect(db.prepare("SELECT 1 FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?").get(roomId, personKeyString(NOTICE_READER.key))).toBeUndefined();
      });
      const rooms = async () => (await r.http.owner!({ op: "rooms", input: { exposureId } }, fleetLink)).result;
      expect(await rooms()).toMatchObject({ ok: true, value: { rooms: [{ id: roomId, name: "Consent project" }] } });
      const left = await r.http.owner!({ op: "room-remove", operationId: randomUUID(), input: { exposureId, roomId } }, fleetLink);
      expect(left.result).toMatchObject({ ok: true });
      expect(await rooms()).toMatchObject({ ok: true, value: { rooms: [] } });
    } finally { await r.runtime.close(); }
  });
});

describe.skipIf(process.platform === "win32")("M-3118 member capability composition", () => {
  it.each([false,true])("offers room-post only with its mounted HTTP feature (%s)", async offered => {
    const hub=await initializedHub(), http=fakeHttp(), create=http.entry.createHubHttp;
    http.entry.createHubHttp=(...args)=>({...create(...args),features:offered?["room-ask-v1","room-post-v1"]:[]});
    let capabilities:readonly string[]=[];const original=HubServer.prototype.start;
    const start=vi.spyOn(HubServer.prototype,"start").mockImplementation(async function(this:HubServer){ capabilities=(this as any).options.capabilities;return original.call(this); });
    const service=await factory(hub.home,http.entry).create(hub.config.hub,()=>true);
    try {await service.start();expect(capabilities.includes("room-post-v1")).toBe(offered);expect(capabilities.includes("room-ask-v1")).toBe(offered);}
    finally {await service.close();start.mockRestore();}
  });
});

describe.skipIf(process.platform!=="linux")("personal receiver registration seam (inert, unstarted factory)",()=>{
  it.each([false,true])("retains registered personal state without mounting a Runtime: %s",async registered=>{
    const hub=await initializedHub(),real=await import("../src/hub/runtime.js").then(m=>m.S3B_HTTP_ENTRY());
    const {HUB_PERSONAL_AGENTS_MIGRATION,HUB_PERSONAL_ANSWER_ONLY_MIGRATION}=await import("../src/hub/personal/schema.js");
    let deps:HubHttpDeps|undefined,http:HubHttp|undefined;
    const entry:HubHttpEntry={...real,migrations:[...real.migrations.filter(m=>m.component!==HUB_PERSONAL_AGENTS_MIGRATION.component&&m.component!==HUB_PERSONAL_ANSWER_ONLY_MIGRATION.component),...(registered?[HUB_PERSONAL_AGENTS_MIGRATION,HUB_PERSONAL_ANSWER_ONLY_MIGRATION]:[])],
      createHubHttp(value){deps=value;http=real.createHubHttp(value);return http;}};
    const f=factory(hub.home,entry),service=await f.create(hub.config.hub,()=>true);
    try{
      expect(http!.features).not.toContain("personal-agents-v1");
      expect(deps!.personalAgents).toBeUndefined();
      expect(deps!.personalInstaller).toBeUndefined();
      expect(existsSync(join(hub.home,"hub/personal-runtime"))).toBe(false);
      if (registered) deps!.uow.atomic(tx => expect(hubTxDatabase(tx).prepare("SELECT enabled FROM hub_personal_settings").get()).toEqual({ enabled: 0 }));
    }finally{await service.close();}
  });
});

describe.skipIf(process.platform === "win32")("M3223 production role activation",()=>{
 it.each(["root","auxiliary"] as const)("allows %s directory prepare/save across slow steps while keeping current authority",async who=>{
  let at=1000,control:HubDirectorySettingsControl|undefined,r!:Awaited<ReturnType<typeof directoryRuntimeRig>>;
  const create=async()=>control??=createHubDirectorySettingsControl({hubId:String(r.hub.config.hub.hubId),mounted:()=>r.runtime.directorySettings(),writer:()=>r.writer.directory!,current:()=>true,now:()=>at,
   createDirectory:()=>({realm:"corp",checkEligibility:async()=>{at+=6000;return{eligible:true,person:ADMIN};},close:async()=>{}}) as any,
   probeTls:async()=>{at+=6000;return"A".repeat(64);},withDecision:work=>r.runtime.withDirectoryDecision(String(r.hub.config.hub.hubId),work,()=>true),remount:()=>r.runtime.apply(r.hub.config)});
  r=await directoryRuntimeRig(undefined,{people:[NOTICE_READER],now:()=>at,directorySettings:create});
  try{
   if(who==="auxiliary")r.deps.uow.atomic(tx=>{const db=hubTxDatabase(tx),policy=parseRolePolicy(JSON.parse((db.prepare("SELECT body FROM hub_group_policy").get() as {body:string}).body));policy.revision++;policy.assignments.push({id:"slow-admin",roleId:"builtin:admin",subject:{kind:"person",person:NOTICE_READER.key},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:ADMIN.key,assignedAt:0});db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(policy));});
   const signed=await noticeSignInForDirectory(r,who==="root"?ADMIN:NOTICE_READER),headers={"X-AgEnD-Hub-CSRF":signed.json.csrf};
   const view=await directoryBrowser(r.hub,signed.cookie,undefined,DIRECTORY_SETTINGS_PATH);expect(view.status).toBe(200);
   const {realm:_realm,profile:_profile,...directory}=view.json.directory;
   const draft=await directoryBrowser(r.hub,signed.cookie,{directory:{...directory,baseDn:"ou=slow,dc=example,dc=test"}},DIRECTORY_SETTINGS_PATH+"/prepare",{headers});expect(draft.json).not.toHaveProperty("code");expect(draft.status).toBe(200);
   const saved=await directoryBrowser(r.hub,signed.cookie,{ref:draft.json.ref},DIRECTORY_SETTINGS_PATH+"/save",{headers});expect(saved.status).toBe(200);expect(saved.json.state).toBe("ready");
   expect(at).toBeGreaterThan(1000+12000);expect(r.runtime.directorySettings()!.source().config.baseDn).toBe("ou=slow,dc=example,dc=test");
  }finally{await control?.close();await r.runtime.close();}
 },60000);
 it("lets a second administrator save directory settings, then requires fresh sign-in without a root successor cookie",async()=>{
  let control:HubDirectorySettingsControl|undefined,r!:Awaited<ReturnType<typeof directoryRuntimeRig>>;
  const create=async()=>control??=createHubDirectorySettingsControl({hubId:String(r.hub.config.hub.hubId),mounted:()=>r.runtime.directorySettings(),writer:()=>r.writer.directory!,current:()=>true,
   createDirectory:()=>({realm:"corp",checkEligibility:async()=>({eligible:true,person:ADMIN}),close:async()=>{}}) as any,probeTls:async()=>"A".repeat(64),
   withDecision:work=>r.runtime.withDirectoryDecision(String(r.hub.config.hub.hubId),work,()=>true),remount:()=>r.runtime.apply(r.hub.config)});
  r=await directoryRuntimeRig(undefined,{people:[NOTICE_READER],directorySettings:create});
  try{
   r.deps.uow.atomic(tx=>{const db=hubTxDatabase(tx),policy=parseRolePolicy(JSON.parse((db.prepare("SELECT body FROM hub_group_policy").get() as {body:string}).body));
    policy.revision++;policy.assignments.push({id:"directory-admin",roleId:"builtin:admin",subject:{kind:"person",person:NOTICE_READER.key},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:ADMIN.key,assignedAt:0});db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(policy));});
   const signed=await noticeSignInForDirectory(r,NOTICE_READER),headers={"X-AgEnD-Hub-CSRF":signed.json.csrf};
   const view=await directoryBrowser(r.hub,signed.cookie,undefined,DIRECTORY_SETTINGS_PATH);expect(view.status).toBe(200);expect(view.json.reauthentication).toBe("recent");
   const {realm:_realm,profile:_profile,...directory}=view.json.directory;
   const draft=await directoryBrowser(r.hub,signed.cookie,{directory:{...directory,baseDn:"ou=people,dc=example,dc=test"}},DIRECTORY_SETTINGS_PATH+"/prepare",{headers});expect(draft.status).toBe(200);expect(draft.json.trust).toBeNull();
   const saved=await directoryBrowser(r.hub,signed.cookie,{ref:draft.json.ref},DIRECTORY_SETTINGS_PATH+"/save",{headers});
   expect(saved.status).toBe(200);expect(saved.json).toMatchObject({state:"ready",reauthenticationRequired:true});
   expect(saved.cookie).toBe(`__Host-agend_hub_${r.hub.config.hub.hubId}=`); // Clear the retired cookie; no successor token.
   expect((await directoryBrowser(r.hub,signed.cookie)).json.signedIn).toBe(false);
   const next=await noticeSignInForDirectory(r,NOTICE_READER);expect(next.status).toBe(200);expect(next.json.admin).toBe(true);
   expect(r.withDecision(d=>d.operation(saved.json.receiptId).actor)).toMatchObject({kind:"hub-administrator",person:NOTICE_READER.key});
  }finally{await control?.close();await r.runtime.close();}
 },60000);
 it("migrates once, exposes checked roles and a second admin, and reopens the same graph",async()=>{
  const installer=vi.spyOn(RuntimeInstallService.prototype,"installer").mockReturnValue({
   version:"2.4.0-test",scriptSha256:"a".repeat(64),scriptBytes:10,bundleSha256:"b".repeat(64),
  });
  const r=await directoryRuntimeRig(undefined,{people:[NOTICE_READER,NOTICE_OTHER]});
  try{
   const root=await directoryBrowser(r.hub,undefined,{login:ADMIN.login,password:"Dummy-browser-only"});expect(root.status).toBe(200);expect(root.json.features).toContain("role-settings-v1");
   const read=await directoryBrowser(r.hub,root.cookie,undefined,"/hub/v1/roles");expect(read.status).toBe(200);expect(read.json.view.policy).toMatchObject({rolesActive:true,state:"never-enabled",everEnabled:false,assignments:[]});
   const proposal=structuredClone(read.json.view.policy);proposal.assignments.push({id:"second-admin",roleId:"builtin:admin",subject:{kind:"person",person:NOTICE_READER.key},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:ADMIN.key,assignedAt:0});
   const headers={"X-AgEnD-Hub-CSRF":root.json.csrf};
   const preview=await directoryBrowser(r.hub,root.cookie,{policy:proposal},"/hub/v1/roles/preview",{headers});expect(preview.json).toMatchObject({ok:true});expect(preview.status).toBe(200);
   const saved=await directoryBrowser(r.hub,root.cookie,{policy:proposal,previewDigest:preview.json.previewDigest},"/hub/v1/roles/apply",{headers});expect(saved.json).toMatchObject({ok:true,revision:2});
   const second=await directoryBrowser(r.hub,undefined,{login:NOTICE_READER.login,password:"Dummy-browser-only"});expect(second.json.admin).toBe(true);expect(second.json.management).toContain("hub.admin");
   const ordinary=await noticeSignInForDirectory(r,NOTICE_OTHER);
   const adminReads=["/hub/v1/admin/hub","/hub/v1/admin/dashboard","/hub/v1/admin/overview","/hub/v1/admin/recommended-version","/hub/v1/admin/rooms","/hub/v1/admin/rooms/creators","/hub/v1/admin/company-join","/hub/v1/admin/enrolment-codes"];
   let checked=0;
   for(const path of adminReads){
    expect((await directoryBrowser(r.hub,root.cookie,undefined,path)).status,path+" root").toBe(200);
    expect((await directoryBrowser(r.hub,second.cookie,undefined,path)).status,path+" auxiliary").toBe(200);
    expect((await directoryBrowser(r.hub,ordinary.cookie,undefined,path)).status,path+" ordinary").toBe(403);checked++;
   }
   expect(checked).toBe(adminReads.length);
   const roomsPath="/hub/v1/rooms",groupPath="/hub/v1/admin/group-policy";
   for(const [browser,allowed,tag] of [[root,true,"root"],[second,true,"second"],[ordinary,false,"ordinary"]] as const){
    const headers={"X-AgEnD-Hub-CSRF":browser.json.csrf};
    expect((await directoryBrowser(r.hub,browser.cookie,undefined,roomsPath+"?v=2")).json.me.canCreateRooms,tag).toBe(allowed);
    expect((await directoryBrowser(r.hub,browser.cookie,{name:`${tag} room`},roomsPath,{headers})).status,tag).toBe(allowed?200:403);
    expect((await directoryBrowser(r.hub,browser.cookie,undefined,groupPath)).status,tag).toBe(allowed?200:403);
   }
   for(const browser of [root,second])expect((await directoryBrowser(r.hub,browser.cookie,undefined,"/hub/v1/teams/settings")).json.settings.canConfigure).toBe(true);
   expect((await directoryBrowser(r.hub,ordinary.cookie,undefined,"/hub/v1/teams/settings")).json.settings.canConfigure).toBe(false);
   // S-305: Department is an AD group; the settings say whether this directory can list them (the editor draws the field only then).
   // This rig's directory has no AD group policy, so no Department field.
   expect((await directoryBrowser(r.hub,root.cookie,undefined,"/hub/v1/teams/settings")).json.settings.departments).toBe(false);
   const audit=await directoryBrowser(r.hub,second.cookie,undefined,"/hub/v1/roles/audit");expect(audit.status).toBe(200);expect(JSON.stringify(audit.json)).not.toContain("contentRef");
   await r.runtime.close();await r.build().apply(r.hub.config);expect(r.runtime.currentHolds()).toEqual([]);
   const reopened=await directoryBrowser(r.hub,second.cookie,undefined,"/hub/v1/roles");expect(reopened.status).toBe(200);expect(reopened.json.view.policy.assignments).toMatchObject([{id:"second-admin"}]);
   r.deps.uow.atomic(tx=>{const db=hubTxDatabase(tx);expect(db.prepare("SELECT COUNT(*) AS n FROM hub_audit WHERE action='role.migrated'").get()).toEqual({n:1});expect(db.prepare("SELECT COUNT(*) AS n FROM hub_role_cutover").get()).toEqual({n:1});});
   // #5361: an auxiliary admin may narrow their inherited limit, but cannot grant it back.
   const own=structuredClone(reopened.json.view.policy);
   expect(own.assignments[0]).toMatchObject({roleId:"builtin:admin",maxFleets:null});
   const secondHeaders={"X-AgEnD-Hub-CSRF":second.json.csrf};
   own.assignments[0].maxFleets=1;
   const reduction=await directoryBrowser(r.hub,second.cookie,{policy:own},"/hub/v1/roles/preview",{headers:secondHeaders});
   expect(reduction.status).toBe(200);
   const reduced=await directoryBrowser(r.hub,second.cookie,{policy:own,previewDigest:reduction.json.previewDigest},"/hub/v1/roles/apply",{headers:secondHeaders});
   expect(reduced.json).toMatchObject({ok:true,revision:3});
   const raise=(await directoryBrowser(r.hub,second.cookie,undefined,"/hub/v1/roles")).json.view.policy;
   expect(raise.assignments[0].maxFleets).toBe(1);
   raise.assignments[0].maxFleets=null;
   const refused=await directoryBrowser(r.hub,second.cookie,{policy:raise},"/hub/v1/roles/preview",{headers:secondHeaders});
   expect(refused.status).toBe(403);
   expect(refused.json).toMatchObject({code:"self-target"});
   r.deps.uow.atomic(tx=>{const db=hubTxDatabase(tx),policy=parseRolePolicy(JSON.parse((db.prepare("SELECT body FROM hub_group_policy").get() as {body:string}).body));policy.rolesActive=false;policy.revision++;db.prepare("UPDATE hub_group_policy SET body=?").run(JSON.stringify(policy));});
   for(const path of adminReads){
    expect((await directoryBrowser(r.hub,second.cookie,undefined,path)).status,path+" roles off").toBe(403);
    expect((await directoryBrowser(r.hub,root.cookie,undefined,path)).status,path+" root fallback").toBe(200);
   }
  }finally{installer.mockRestore();await r.runtime.close();}
 },60000);
 // S-300 (leader 12/5): reading another person's permissions is hub.admin only — a roles.assign or audit.view holder is refused.
 it("S-300: one person's permissions: a second Hub administrator may read them; a roles.assign-only or audit.view-only holder may not",async()=>{
  const installer=vi.spyOn(RuntimeInstallService.prototype,"installer").mockReturnValue({
   version:"2.4.0-test",scriptSha256:"a".repeat(64),scriptBytes:10,bundleSha256:"b".repeat(64),
  });
  const r=await directoryRuntimeRig(undefined,{people:[NOTICE_READER,NOTICE_OTHER]});
  try{
   const root=await directoryBrowser(r.hub,undefined,{login:ADMIN.login,password:"Dummy-browser-only"});expect(root.status).toBe(200);
   const read=await directoryBrowser(r.hub,root.cookie,undefined,"/hub/v1/roles");expect(read.status).toBe(200);
   const proposal=structuredClone(read.json.view.policy),grant=(id:string,roleId:string,who:typeof ADMIN.key)=>({id,roleId,subject:{kind:"person",person:who},scope:{kind:"hub"},maxFleets:null,startsAt:0,expiresAt:null,assignedBy:ADMIN.key,assignedAt:0});
   proposal.roles.push({id:"assigner",name:"Assigner",kind:"custom",permissions:["roles.assign"],defaultMaxFleets:0},{id:"auditor",name:"Auditor",kind:"custom",permissions:["audit.view"],defaultMaxFleets:0});
   proposal.assignments.push(grant("a-assigner","assigner",NOTICE_READER.key),grant("a-auditor","auditor",NOTICE_OTHER.key));
   const headers={"X-AgEnD-Hub-CSRF":root.json.csrf};
   const preview=await directoryBrowser(r.hub,root.cookie,{policy:proposal},"/hub/v1/roles/preview",{headers});expect(preview.json).toMatchObject({ok:true});
   expect((await directoryBrowser(r.hub,root.cookie,{policy:proposal,previewDigest:preview.json.previewDigest},"/hub/v1/roles/apply",{headers})).json).toMatchObject({ok:true});
   const assigner=await directoryBrowser(r.hub,undefined,{login:NOTICE_READER.login,password:"Dummy-browser-only"}),auditor=await noticeSignInForDirectory(r,NOTICE_OTHER);
   expect(assigner.json.management).toContain("roles.assign");expect(assigner.json.admin).not.toBe(true);
   const ask=(b:{cookie:string;json:{csrf:string}})=>directoryBrowser(r.hub,b.cookie,{person:`${NOTICE_OTHER.key.realm}/${NOTICE_OTHER.key.objectId}`},"/hub/v1/admin/people/permissions",{headers:{"X-AgEnD-Hub-CSRF":b.json.csrf}});
   expect((await ask(root)).status,"root").toBe(200);
   expect((await ask(assigner)).status,"roles.assign only").toBe(403);
   expect((await ask(auditor)).status,"audit.view only").toBe(403);
  }finally{installer.mockRestore();await r.runtime.close();}
 },60000);
});

describe.skipIf(process.platform === "win32")("M-5864: the audit recorder beside a real Hub", () => {
  it.each([[undefined, false], [true, true]])("with the switch %s it is there: %s", async (auditRecorder, there) => {
    const hub = await initializedHub(), http = fakeHttp(), f = factory(hub.home, http.entry, { auditRecorder });
    const service = await f.create(hub.config.hub, () => true);
    try {
      await service.start();
      if (there) await vi.waitFor(() => expect(existsSync(join(hub.home, "hub/audit/record.sqlite"))).toBe(true), { timeout: 30_000 });
      expect(existsSync(join(hub.home, "hub/audit"))).toBe(there);
      expect((await get(hub.webPort, "/hub/v1/ping", hub.caPem)).status).toBe(200);
    } finally { await service.close(); }
    // Off again: the same Hub opens with what the recorder left behind.
    const off = await factory(hub.home, http.entry).create(hub.config.hub, () => true);
    await off.start(); await off.close();
  }, 60_000);
  // M-5867: the running Hub, as an installed one starts it.
  it.each([[undefined, true, 0], ["1", true, 0], ["0", false, 0], ["no-thanks", true, 1], ["", true, 1]])("a Hub whose environment says %j records: %s, with %s warnings", async (value, there, warnings) => {
    vi.stubEnv("AGEND_HUB_AUDIT_RECORDER", value);
    const said: string[] = [], log = (level: string, message: string) => { if (message.includes("AGEND_HUB_AUDIT_RECORDER")) said.push(`${level}: ${message}`); };
    const hub = await initializedHub(), http = fakeHttp(), runtime = new HubRuntime({ home: hub.home, log, components: { http: async () => http.entry } });
    try {
      await runtime.apply(hub.config);
      expect(runtime.currentHolds()).toEqual([]);
      expect(said).toEqual(warnings ? [expect.stringMatching(new RegExp(`^warn: .* is "${value}", .* stays on\\.`))] : []);
      if (there) await vi.waitFor(() => expect(existsSync(join(hub.home, "hub/audit/record.sqlite"))).toBe(true), { timeout: 30_000 });
      expect(existsSync(join(hub.home, "hub/audit"))).toBe(there);
    } finally { await runtime.close(); vi.unstubAllEnvs(); }
  }, 60_000);
  it.each([[true, 1], [false, 0]])("switched on (%s) but unable to start: an unrecorded event waits its 30 days longer (%s left)", async (auditRecorder, left) => {
    const hub = await initializedHub(), http = fakeHttp(), first = await factory(hub.home, http.entry).create(hub.config.hub, () => true);
    await first.start(); await first.close();
    // Older than the 180 days of this Hub's retention, by less than the 30 days a recorder gets.
    const db = new Database(join(hub.home, "hub/hub.sqlite")), at = Date.now() - 190 * 86_400_000;
    try {
      db.prepare("INSERT INTO hub_audit_pending(id, at, action, reason, channel, actor_kind, target_kind) VALUES(?,?,'session.expired','idle-limit','schedule','system','session')").run(randomUUID(), at);
      writeFileSync(join(hub.home, "hub/audit"), "", { mode: 0o600 });   // no folder can be made here
      const warned: string[] = [], log = (_level: string, message: string) => { warned.push(message); };
      const service = await factory(hub.home, http.entry, { auditRecorder, log, retentionFirstMs: 1, now: Date.now }).create(hub.config.hub, () => true);
      try {
        await service.start();
        await vi.waitFor(() => expect(db.prepare("SELECT COUNT(*) FROM hub_audit WHERE action='audit.purge'").pluck().get()).toBeGreaterThan(0), { timeout: 20_000 });
        await new Promise(resolve => setTimeout(resolve, 200));
        expect(db.prepare("SELECT COUNT(*) FROM hub_audit_pending").pluck().get()).toBe(left);
        expect(warned.some(message => message.includes("could not start"))).toBe(auditRecorder);
      } finally { await service.close(); }
    } finally { db.close(); }
  }, 60_000);
  // S-1535: what the notice in Administration goes by.
  it.each([[false, 1], [true, 0]])("a Hub that is new with its record (%s) has %s notices that there is one now", async (fresh, count) => {
    const hub = await initializedHub(), http = fakeHttp(), run = async (auditRecorder: boolean, look?: () => void) => {
      const service = await factory(hub.home, http.entry, { auditRecorder }).create(hub.config.hub, () => true);
      try { look?.(); } finally { await service.close(); }   // before it answers anybody, and closed before any cleaning up
    };
    const file = join(hub.home, "hub/audit/people.sqlite"), read = (sql: string): number => { const db = new Database(file, { readonly: true }); try { return db.prepare(sql).pluck().get() as number; } finally { db.close(); } };
    const told = () => read("SELECT COUNT(*) FROM audit_keep_notices WHERE kind='started'");
    if (!fresh) await run(false);
    await run(true, () => expect(told()).toBe(count));
    await run(true, () => expect(told(), "the same at the next start").toBe(count));
  }, 60_000);
});
