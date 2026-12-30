/**
 * M-5375: one Hub and one Fleet over the real transport (local TLS/WSS, scratch home, fake directory): the Hub's HTTP, rooms and
 * attachment store on one side, HubMemberClient, HubRoomAskAdapter and HubMemberFiles on the other. `deliver` is the agent's input.
 * It uses nothing of Vitest, so a check with a real CLI can run it too.
 */
import Database from "better-sqlite3";
import { createHash, createPrivateKey, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { provisionHubIdentity } from "../../src/hub/tls.js";
import { HubTransportStore, migrateHubTransportStore } from "../../src/hub/store.js";
import { HubPairingService } from "../../src/hub/pairing.js";
import { HubServer } from "../../src/hub/server.js";
import { beginHubPairing, claimHubPairing } from "../../src/hub/pairing-client.js";
import { HubMemberClient } from "../../src/hub/client.js";
import { readPrivateFile } from "../../src/hub/private-files.js";
import { signAsker, signQuestionSource, personKeyString } from "../../src/hub/identity.js";
import { createHubHttp, HUB_HTTP_MIGRATIONS } from "../../src/hub/http/compose.js";
import { HUB_ATTACHMENTS_MIGRATION, HubAttachmentStore } from "../../src/hub/attachments/store.js";
import { hubLinkCapabilities } from "../../src/hub/compose/server.js";
import { HUB_FLEET_UPDATE_CAPABILITY, HUB_HEADER_FEATURES } from "../../src/hub/protocol.js";
import { memberLinkCapabilities } from "../../src/hub/compose/member.js";
import { HubMemberFiles } from "../../src/hub/member/attachments.js";
import { HubRoomAskAdapter, migrateRoomAsks, type RoomAskLink } from "../../src/hub/member/room-ask.js";
import { HubRoomPostAdapter, type RoomPostLink } from "../../src/hub/member/room-post.js";
import type { HubRepresentativeDelivery } from "../../src/hub/representative.js";
import type { HubDirectory, HubTx, PersonKey } from "../../src/hub/types.js";

export const sha256 = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
/** A real Hub (pages, database, its private TLS link) with a Fleet of Olivia's paired to it and not connected yet. `owner`: it also offers Settings → Hub on that Fleet. */
export async function pairedHub(opts: { ports: { next(): Promise<number>; close(): Promise<void> }; root: string; without?: { hub?: string }; owner?: true }) {
  const { root } = opts, cleanup: (() => Promise<void> | void)[] = [];
  const close = async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); };
  const hubHome = join(root, "hub-home"), memberHome = join(root, "member-home");
  for (const dir of [hubHome, memberHome]) { mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700); }
  const { ports } = opts; cleanup.push(() => ports.close());
  const port = await ports.next(), memberOrigin = `https://127.0.0.1:${port}`, webOrigin = "https://hub-web.example.test";
  const identity = await provisionHubIdentity({ home: hubHome, memberOrigin });
  const issuerKey = createPrivateKey(readPrivateFile(hubHome, "hub/keys/issuer-key.pem"));
  const db = new Database(join(hubHome, "hub.sqlite")); chmodSync(join(hubHome, "hub.sqlite"), 0o600); cleanup.push(() => { db.close(); });
  migrateHubTransportStore(db); for (const m of HUB_HTTP_MIGRATIONS) m.up(db); HUB_ATTACHMENTS_MIGRATION.up(db);
  const live = new WeakMap<HubTx, Database.Database>(), contents = new Map<string, { question?: string; answer?: string }>();
  const uow = { atomic<T>(work: (tx: HubTx) => T): T { return db.transaction(() => { const tx = { id: randomUUID() }; live.set(tx, db); try { return work(tx); } finally { live.delete(tx); } }).immediate(); } };
  const sql = (tx: HubTx) => { const d = live.get(tx); if (!d) throw new Error("tx is not running"); return d; };
  const reads: string[] = [];
  const audit = { append(_tx: HubTx, r: { action: string; reasonCode?: string }) { if (r.action === "file.transfer") reads.push(r.reasonCode ?? ""); }, async read() { return []; }, async readContent(): Promise<never> { throw new Error("n/a"); } };
  const content = { put(tx: HubTx, p: { question?: string; answer?: string }) { sql(tx); const ref = randomBytes(16).toString("hex"); contents.set(ref, p); return ref; }, get: (ref: string) => contents.get(ref),
    bindMessage(tx: HubTx) { sql(tx); },
    removeMessage(tx: HubTx, _messageId: string, refs: readonly string[]) { sql(tx); for (const ref of refs) contents.delete(ref); },
    redactRoomContext(tx: HubTx, ref: string, question: string) { sql(tx); contents.set(ref, { ...contents.get(ref), question }); } };
  let floor = 0, enabled = true, server!: HubServer; cleanup.push(() => { enabled = false; });
  const store = new HubTransportStore(db, { floor: { read: () => floor, raise: n => { floor = n; } }, appendAudit: () => {} }); store.initialize();
  const people = new Map<string, PersonKey>();
  for (const login of ["admin", "olivia", "alex", "bea", "carol"]) people.set(login, { realm: "corp", objectId: randomUUID() });
  const person = (login: string) => ({ key: people.get(login)!, login, dn: "private", displayName: login, groups: [] });
  const directory: HubDirectory = { realm: "corp",
    async signIn(login, password) { return people.has(login) && password === `pw-${login}` ? { ok: true, person: person(login) } : { ok: false, reason: "invalid-credentials" }; },
    async checkEligibility(key) { const login = [...people].find(([, k]) => personKeyString(k) === personKeyString(key))?.[0]; return login ? { eligible: true, person: person(login) } : { eligible: false, reason: "gone" }; },
    async close() {} };
  const pairing = new HubPairingService({ store, directory, enabled: () => enabled, fenceFleet: (id, reason) => server?.fenceFleet(id, reason),
    identity: { hubId: identity.hubId, memberOrigin, webOrigin, spkiSha256: identity.spkiSha256, issuerPublicKey: identity.issuerPublicKey } });
  const deps: Parameters<typeof createHubHttp>[0] = { uow, audit: audit as never, directory, pairing, store, content, attachments: new HubAttachmentStore({ contentKey: randomBytes(32) }),
    current: () => ({ serverEnabled: () => enabled, memberEnabled: () => false, epoch: () => 0 }), transport: () => (enabled ? server : null),
    config: Object.freeze({ hubId: identity.hubId, name: "Team Hub", memberOrigin, webOrigin, administrator: people.get("admin")! }),
    issuer: { keyId: identity.issuerKeyId, sign: e => signAsker(e, issuerKey), signQuestionSource: (e, source) => signQuestionSource(e, source, issuerKey) } };
  const http = createHubHttp(deps, sql); cleanup.push(() => http.close());
  const make = () => new HubServer({ home: hubHome, hubId: identity.hubId, memberOrigin, listen: { host: "127.0.0.1", port }, pairing, capabilities: hubLinkCapabilities({ features: ["room-ask-v1", "room-post-v1", ...(opts.owner ? [HUB_FLEET_UPDATE_CAPABILITY] : [])], ...(opts.owner ? { ownerManageV1: true, memberConnected: true } : {}) }).filter(c => c !== opts.without?.hub),
    headerFeatures: HUB_HEADER_FEATURES.filter(c => c !== opts.without?.hub),
    current: () => enabled, hold: () => {}, receive: (frame, link) => http.receive(frame, link), owner: (request, link) => http.owner!(request, link), connected: link => http.memberConnected?.(link), ready: link => http.memberReady?.(link) });
  server = make(); cleanup.push(() => server.close()); await server.start();
  /** The Hub goes away, and `up` brings it back on the same address: every Fleet connects again by itself. */
  const down = () => server.close(), up = async () => { server = make(); await server.start(); };
  const web = createServer((req, res) => { if (!http.handle(req, res)) { res.writeHead(404); res.end(); } });
  await new Promise<void>(resolve => web.listen(0, "127.0.0.1", resolve)); cleanup.push(() => new Promise<void>(resolve => { web.close(() => resolve()); web.closeAllConnections(); }));
  const base = `http://127.0.0.1:${(web.address() as { port: number }).port}`;
  const browser = async (login: string) => {
    const r = await fetch(`${base}/hub/v1/session`, { method: "POST", headers: { "Content-Type": "application/json", Origin: webOrigin }, body: JSON.stringify({ login, password: `pw-${login}` }) });
    const csrf = ((await r.json()) as { csrf: string }).csrf, cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]!;
    return async (method: string, path: string, body?: unknown, file?: { name: string; bytes: Buffer }): Promise<any> => {
      const res = await fetch(`${base}${path}`, { method, headers: { Origin: webOrigin, Cookie: cookie, "X-AgEnD-Hub-CSRF": csrf,
        ...(file ? { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(file.name) } : body ? { "Content-Type": "application/json" } : {}) },
        body: file ? new Uint8Array(file.bytes) : body ? JSON.stringify(body) : undefined });
      if (method === "GET" && /\/files\//.test(path)) return { status: res.status, type: res.headers.get("content-type"), disposition: res.headers.get("content-disposition"), bytes: Buffer.from(await res.arrayBuffer()) };
      const json = await res.json(); if (res.status !== 200) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
      return json;
    };
  };
  const admin = await browser("admin"), olivia = await browser("olivia"), alex = await browser("alex"), bea = await browser("bea"), carol = await browser("carol");
  const offer = await admin("POST", "/hub/v1/admin/pairings", { login: "olivia" });
  const pending = await beginHubPairing({ home: memberHome, memberOrigin, code: offer.code, current: () => enabled });
  await olivia("POST", `/hub/v1/pairings/${pending.pairingId}/confirm`, { fingerprint: pending.fingerprint });
  await admin("POST", `/hub/v1/admin/pairings/${pending.pairingId}/approve`, { fingerprint: pending.fingerprint });
  await claimHubPairing({ home: memberHome, hubId: identity.hubId, approvedFingerprint: pending.fingerprint, expectedProfileDigest: null, current: () => enabled });
  return { db, cleanup, close, contents, reads, identity, memberHome, memberOrigin, webOrigin, base, people, http, down, up, current: () => enabled, admin, olivia, alex, bea, carol };
}
export async function roomLinkWorld(opts: { ports: { next(): Promise<number>; close(): Promise<void> }; root: string; stateDir: string; inboxDir: string; agent: string; without?: { hub?: string; fleet?: string }; receipt?: ConstructorParameters<typeof HubRoomPostAdapter>[0]["receipt"]; deliver(input: HubRepresentativeDelivery): Promise<boolean> }) {
  const { root } = opts, hub = await pairedHub(opts);
  const { db, cleanup, close, contents, reads, identity, memberHome, memberOrigin, people, admin, olivia, alex, bea, carol } = hub, enabled = hub.current;
  const exposureId = randomUUID(), asks = new Database(":memory:"); cleanup.push(() => { asks.close(); }); migrateRoomAsks(asks);
  const files = new HubMemberFiles({ stateDir: opts.stateDir, inboxDir: () => opts.inboxDir, scratchDir: () => join(root, "scratch") });
  const adapter = new HubRoomAskAdapter({ db: asks, bindingKey: "scratch-binding", encryptionKey: randomBytes(32), current: enabled, locale: "en",
    localExposure: id => id === exposureId ? { agent: opts.agent, consentId: "scratch-consent", revision: 1, token: "life-1" } : null,
    files, deliver: opts.deliver });
  cleanup.push(() => adapter.close());
  const postDb = new Database(":memory:"); cleanup.push(() => { postDb.close(); });
  const posts = new HubRoomPostAdapter({ db: postDb, binding: "scratch-binding", encryptionKey: randomBytes(32), current: enabled, files, ...(opts.receipt ? { receipt: opts.receipt } : {}),
    local: agent => agent === opts.agent ? { exposureId, revision: 1, consentId: "scratch-consent", token: "life-1" } : null });
  let source: RoomAskLink | null = null, postLink: RoomPostLink | null = null, features: ReadonlySet<string> = new Set();
  const member = new HubMemberClient({ home: memberHome, hubId: identity.hubId, memberOrigin, current: enabled, hold: () => {}, random: () => 0,
    capabilities: memberLinkCapabilities({ updates: true, askerIdentity: false, roomAsk: true, roomPost: true }).filter(c => c !== opts.without?.fleet), headerFeatures: HUB_HEADER_FEATURES.filter(c => c !== opts.without?.fleet),
    reconcile: async l => {
      features = l.features;
      source = { features: l.features, linkEpoch: l.linkEpoch, current: () => l.current(),
        sendAnswer: payload => l.send({ v: 1, type: "room.answer", requestId: randomUUID(), linkEpoch: l.linkEpoch, payload }),
        fetchFile: async (id, offset) => { const r = await l.exchange({ v: 1, type: "attachment.get", requestId: randomUUID(), linkEpoch: l.linkEpoch, payload: { id, offset } }, "attachment.chunk");
          if (r.type !== "attachment.chunk") throw new Error("not a chunk"); return r.payload; } };
      const putFile: NonNullable<RoomPostLink["putFile"]> = async chunk => { await l.exchange({ v: 1, type: "attachment.put", requestId: randomUUID(), linkEpoch: l.linkEpoch, payload: chunk }, "attachment.ack"); };
      source.putFile = putFile;
      adapter.connected(source);
      postLink = { features: l.features, current: () => l.current(), putFile,
        list: async id => ((await l.exchange({ v: 1, type: "room.list", requestId: randomUUID(), linkEpoch: l.linkEpoch, payload: { exposureId: id } }, "room.list-result")) as { payload: Awaited<ReturnType<RoomPostLink["list"]>> }).payload,
        post: async payload => ((await l.exchange({ v: 1, type: "room.post", requestId: randomUUID(), linkEpoch: l.linkEpoch, payload }, "room.post-result")) as { payload: Awaited<ReturnType<RoomPostLink["post"]>> }).payload };
      posts.connected(postLink);
      await l.send({ v: 1, type: "exposure.snapshot", requestId: randomUUID(), linkEpoch: l.linkEpoch, payload: { revision: 1, exposures: [{ id: exposureId, fleetId: l.profile.fleetId, owner: people.get("olivia")!,
        displayName: "Notes", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) }] } });
      await l.exchange({ v: 1, type: "reconcile", requestId: randomUUID(), linkEpoch: l.linkEpoch, payload: { afterReceiptSequence: 0, messages: [] } }, "reconcile");
    },
    receive: async frame => { if (frame.type === "room.ask") adapter.accept(frame.payload, source!); } });
  cleanup.push(() => member.close()); await member.start();
  for (let i = 0; !(await olivia("GET", "/hub/v1/exposures")).mine?.length; i++) { if (i > 100) throw new Error("the agent was not published"); await new Promise(r => setTimeout(r, 50)); }
  // Only an administrator creates rooms here; Olivia then adds her own agent.
  const roomId = (await admin("POST", "/hub/v1/rooms", { name: "Weekly", people: ["olivia", "alex", "bea"].map(login => personKeyString(people.get(login)!)) })).room.id as string;
  await admin("PATCH", `/hub/v1/rooms/${roomId}`, { membersCanAddOwnAgents: true });
  await olivia("POST", `/hub/v1/rooms/${roomId}/members`, { kind: "agent", id: exposureId });
  type Browser = typeof alex;
  const upload = async (who: Browser, name: string, bytes: Buffer) => (await who("POST", `/hub/v1/rooms/${roomId}/files`, undefined, { name, bytes })).file.id as string;
  const post = async (who: Browser, text: string, more: { files?: string[]; replyTo?: string; ask?: boolean } = {}) => (await who("POST", `/hub/v1/rooms/${roomId}/messages`,
    { text, files: more.files ?? [], mentions: more.ask ? [exposureId] : [], idempotencyKey: randomUUID(), ...(more.replyTo ? { replyTo: more.replyTo } : {}) })).id as string;
  const messages = async () => (await alex("GET", `/hub/v1/rooms/${roomId}/messages`)).messages as { id: string; text: string; author: { kind: string; name: string }; removed?: boolean; files?: { id: string; name: string; mime: string; size: number; url: string }[] }[];
  /** The questions as the Hub keeps them for (re)sending, oldest first. */
  const stored = () => (db.prepare("SELECT payload_ref AS ref, payload_digest AS digest FROM hub_room_deliveries ORDER BY rowid").all() as { ref: string; digest: string }[])
    .map(r => { const bytes = contents.get(r.ref)!.question!; if (sha256(bytes) !== r.digest) throw new Error("the stored question doesn't match its digest"); return JSON.parse(bytes) as { text: string; attachments?: { name: string }[] }; });
  return { db, stored, adapter, posts, postLink: () => postLink!, exposureId, olivia, carol, alex, bea, close, features: () => features, messages, post, reads, roomId, upload };
}
