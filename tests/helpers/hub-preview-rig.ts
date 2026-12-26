import { personKeyString } from "../../src/hub/identity.js";
/** A sealed scratch Hub with real HTTPS/S3/D storage; only directory and member delivery are fakes. */
import { request } from "node:https";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import yaml from "js-yaml";
import { createHubInitializer } from "../../src/hub/init/initializer.js";
import { hubIdentityProvider } from "../../src/hub/init/identity.js";
import { FEATURES } from "./hub-owner-manage-world.js";
import { createHubServerFactory } from "../../src/hub/compose/server.js";
import { createHubHttp, HUB_HTTP_MIGRATIONS } from "../../src/hub/http/compose.js";
import { hubTxDatabase } from "../../src/hub/db.js";
import type { HubBrowserCertificateControl } from "../../src/hub/browser-certificate.js";
import type { HubDirectory, HubMemberFrame, PersonKey } from "../../src/hub/types.js";
import type { DirectoryPerson } from "../../src/hub/directory/index.js";
import type { HubLinkContext } from "../../src/hub/server.js";
import type { PreviewShareSource } from "../../src/hub/preview-share-access.js";
import type { HubPairingService } from "../../src/hub/pairing.js";
import { ADMIN, makeTestCerts } from "../support/hub-init-fixtures.js";
import { hubListenerPorts } from "./hub-listener-ports.js";

export interface PreviewBrowser { cookie: string; csrf: string }
export async function hubPreviewRig(opts: { preview?: boolean; start?: boolean; /** Company groups everyone here is in (AD): group permissions can be used. */ groups?: readonly string[] } = {}) {
  mkdirSync(".artifacts", { recursive: true });
  const home = mkdtempSync(join(process.cwd(), ".artifacts/hub-preview-")); chmodSync(home, 0o700);
  const cleanups: Array<() => void | Promise<void>> = [() => rmSync(home, { recursive: true, force: true })];
  let alive = true, closed = false;
  const close = async () => {
    if (closed) return;
    closed = true; alive = false;
    const errors: unknown[] = [];
    for (const dispose of cleanups.splice(0).reverse()) {
      try { await dispose(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, "Preview fixture cleanup failed");
  };
  try {
    const certs = makeTestCerts(); cleanups.push(() => rmSync(certs.dir, { recursive: true, force: true }));
    const ports = hubListenerPorts(); cleanups.push(ports.close);
    // The actual member/web/preview TLS servers adopt these sockets; none is closed before startup.
    const memberPort = await ports.next(), webPort = await ports.next(), previewPort = await ports.next();
    const webOrigin = `https://hub.example.test:${webPort}`, previewOrigin = `https://hub.example.test:${previewPort}`;
    const plan = { name: "Preview Hub", webOrigin, memberOrigin: `https://hub.example.test:${memberPort}`,
      webListen: { host: "127.0.0.1", port: webPort }, memberListen: { host: "127.0.0.1", port: memberPort },
      webTls: { certFile: certs.cert, keyFile: certs.key },
      directory: { realm: "corp", url: "ldaps://directory.example.test", baseDn: "dc=example,dc=test", bindDn: "cn=reader,dc=example,dc=test", profile: "openldap" as const },
      bindPasswordRef: "file:hub/secrets/directory-bind", administrator: ADMIN.key,
      retention: { contentDays: 30, eventDays: 180 }, coexistence: "dedicated" as const };
    const init = createHubInitializer({ home, identity: hubIdentityProvider(), probe: { pidAlive: () => false } });
    const confirmation = await init.prepareConfirmation(plan, { bindPassword: "Scratch-" + "x".repeat(20) });
    await init.commit(plan, confirmation.reference);
    const config = (yaml.load(readFileSync(join(home, "fleet.yaml"), "utf8")) as { hub: Record<string, unknown> }).hub;
    if (opts.preview !== false) config.web = { preview_port: previewPort };
    const people = new Map<string, { person: DirectoryPerson; eligible: boolean }>();
    people.set("admin", { person: { ...ADMIN, login: "admin" }, eligible: true });
    for (const login of ["owner", "asker", "other"]) people.set(login, { person: { key: { realm: "corp", objectId: randomUUID() }, login, displayName: login, dn: `uid=${login}`, groups: [] }, eligible: true });
    const directory: HubDirectory = {
      realm: "corp", signIn: async (login, password) => {
        const p = people.get(login);
        return p?.eligible && password === `pw-${login}` ? { ok: true, person: p.person } : { ok: false, reason: "invalid-credentials" };
      },
      checkEligibility: async key => {
        const p = [...people.values()].find(p => p.person.key.objectId === key.objectId && p.person.key.realm === key.realm);
        if (directoryDown) return { eligible: false, reason: "unavailable" };
        return p?.eligible ? { eligible: true, person: p.person } : { eligible: false, reason: "disabled" };
      }, close: async () => {},
      ...(opts.groups ? { groupPolicy: "ad-direct-guid" as const,
        readPolicyGroups: async (person: PersonKey) => ({ kind: "complete" as const, person, groups: [...opts.groups!], observedAt: Date.now() }) } : {}),
    };
    let directoryDown = false;
    let httpDeps!: Parameters<typeof createHubHttp>[0];
    let http!: ReturnType<typeof createHubHttp>, pairing!: HubPairingService, certificate: HubBrowserCertificateControl | null = null;
    const webRequests: string[] = [];
    const factory = createHubServerFactory({ home, components: { http: async () => ({ migrations: HUB_HTTP_MIGRATIONS,
      createHubHttp: deps => { httpDeps = deps; pairing = deps.pairing; const entry = http = createHubHttp(deps, hubTxDatabase); return { ...entry,
        handle: (req, res) => { webRequests.push(req.url ?? ""); return entry.handle(req, res); } }; } }) },
      createDirectory: () => directory, report: () => {}, log: () => {},
      browserCertificateReady: control => { certificate = control; return () => { certificate = null; }; } });
    let service = opts.start === false ? null : await factory(config, () => alive);
    if (service) { cleanups.push(() => service!.close()); await service.start(); }
    /** #5914: the Hub stops and starts again on its own data, at the same addresses. */
    const restart = async () => { await service!.close(); service = await factory(config, () => alive); await service.start(); };
    // No preview listener is needed in this already-started off case. Deferred rigs keep it for later opt-in.
    if (opts.preview === false && service) await ports.release(previewPort);
    const call = (browser: PreviewBrowser | null, method: string, path: string, body?: unknown, extra: Record<string, string> = {}, target: "web" | "preview" = "web") => {
      const data = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
      const origin = target === "web" ? webOrigin : previewOrigin;
      const headers: Record<string, string> = { Host: new URL(origin).host, Origin: webOrigin,
        ...(browser ? { Cookie: browser.cookie, "X-AgEnD-Hub-CSRF": browser.csrf } : {}),
        ...(data ? { "Content-Type": Buffer.isBuffer(body) ? "text/html" : "application/json", "Content-Length": String(data.length) } : {}), ...extra };
      return new Promise<{ status: number; headers: import("node:http").IncomingHttpHeaders; bytes: Buffer; text: string; json: any; fingerprint?: string }>((resolve, reject) => {
        const req = request({ hostname: "127.0.0.1", port: target === "web" ? webPort : previewPort, servername: "hub.example.test",
          ca: [readFileSync(certs.caCert), readFileSync(certs.selfSigned)], method, path, headers, agent: false }, res => {
          const parts: Buffer[] = [], fingerprint = (res.socket as import("node:tls").TLSSocket).getPeerCertificate().fingerprint256;
          res.on("data", b => parts.push(Buffer.from(b))); res.on("end", () => {
            const bytes = Buffer.concat(parts), text = bytes.toString("utf8"); let json: any = null; try { json = JSON.parse(text); } catch { /* HTML/binary */ }
            resolve({ status: res.statusCode ?? 0, headers: res.headers, bytes, text, json, fingerprint });
          });
        }); req.on("error", reject); req.end(data);
      });
    };
    const signIn = async (login: string) => {
      const r = await call(null, "POST", "/hub/v1/session", { login, password: `pw-${login}` });
      if (r.status !== 200) throw Error(`sign in failed: ${r.status}`);
      return { cookie: r.headers["set-cookie"]![0]!.split(";")[0]!, csrf: r.json.csrf };
    };
    const htmlWorld = async (html: string) => {
      const owner = await signIn("owner"), asker = await signIn("asker"), other = await signIn("other");
      const admin = await signIn("admin"), offer = await call(admin, "POST", "/hub/v1/admin/pairings", { login: "owner" });
      if (offer.status !== 200) throw Error(`pairing offer failed: ${offer.status} ${offer.text}`);
      const pending = pairing.pair({ code: offer.json.code });
      for (const [browser, path] of [[owner, `/hub/v1/pairings/${pending.pairingId}/confirm`], [admin, `/hub/v1/admin/pairings/${pending.pairingId}/approve`]] as const) {
        const confirmed = await call(browser, "POST", path, { fingerprint: pending.fingerprint });
        if (confirmed.status !== 200) throw Error(`pairing confirmation failed: ${confirmed.status} ${confirmed.text}`);
      }
      const claimed = await pairing.claim({ pairingId: pending.pairingId, fleetId: pending.fleetId, claimSecret: pending.claimSecret });
      if (claimed.status !== "approved") throw Error("paired fixture fleet not approved");
      const binding = await pairing.connect(claimed.credential), fleetId = binding.fleetId, ownerKey = binding.owner;
      const link: HubLinkContext = { fleetId, owner: ownerKey, linkEpoch: binding.linkEpoch, features: new Set([...FEATURES, "attachments-v1"]),
        current: () => alive && pairing.bindingCurrent(fleetId, binding.generation, binding.revocationVersion) };
      const frame = <T extends string, P>(type: T, payload: P) => ({ v: 1 as const, type, requestId: randomUUID(), linkEpoch: link.linkEpoch, payload });
      const exposureId = randomUUID();
      await http.receive(frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner: ownerKey, displayName: "Atlas", revision: 1,
        state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) }] }) as HubMemberFrame & { type: "exposure.snapshot" }, link);
      const out = (await http.owner({ op: "grant", operationId: randomUUID(), input: { exposureId, exposureRevision: 1,
        login: "asker", subject: { kind: "person", person: people.get("asker")!.person.key }, days: 7 } }, link)).result;
      if (!out.ok || out.op !== "grant") throw Error("Fixture grant failed");
      const grant = { id: out.value.grantId, revision: out.value.revision };
      const revokeGrant = async () => (await http.owner({ op: "revoke", operationId: randomUUID(), input: { grantId: grant.id, revision: grant.revision } }, link)).result;
      const room = (await call(asker, "POST", "/hub/v1/rooms", { exposureId, grantId: grant.id })).json.room;
      const upload = await call(asker, "POST", `/hub/v1/rooms/${room.id}/files`, Buffer.from(html), { "X-File-Name": "preview.html" });
      if (upload.status !== 200) throw Error(`HTML upload failed: ${upload.status} ${upload.text}`);
      return { owner, asker, other, grant, revokeGrant, room, file: upload.json.file, link, exposureId };
    };
    return { home, config, factory, service, webOrigin, previewOrigin, webPort, previewPort, memberPort, certs, call, signIn, htmlWorld, people, webRequests,
      write: <T>(work: (db: import("better-sqlite3").Database, add: (value: { question?: string; answer?: string }) => string) => T) =>
        httpDeps.uow.atomic(tx => work(hubTxDatabase(tx), value => {
          const contentRef = httpDeps.content.put(tx, value);
          httpDeps.audit.append(tx, { id: randomUUID(), at: Date.now(), sequence: 0, requestId: randomUUID(),
            actor: { kind: "local-host" }, action: "preview.fixture", result: "completed", policyVersion: 0, contentRef });
          return contentRef;
        })),
      certificate: () => certificate, fence: () => { alive = false; service?.fence(); },
      directoryDown: (down: boolean) => { directoryDown = down; },
      /** M-4143/M-4150: the Hub's background re-check (or an admin's check) reaches `login` now. */
      refreshPerson: async (login: string) => { await http.checkPerson!(people.get(login)!.person.key); },
      /** #5914: what the Hub says about a shared link's sharer now. */
      previewShareAccess: (source: PreviewShareSource) => http.previewShares!.access(source),
      /** #5914: what the Hub does by itself twice a minute (`all`: hourly). */
      tidyPreviewShares: (all = false) => http.previewShares!.tidy(all), previewShares: () => http.previewShares!, restart, refreshEligibility: () => http.refreshEligibility!(),
      groupPolicy: () => httpDeps.grantDirectory!.policy(),
      // Explicit occupied-port negatives must abandon only their unclaimed reservations.
      releasePort: ports.release, close };
  } catch (error) { await close(); throw error; }
}

/** Published test answer, sealed by the real audit store and read by the real room and preview routes. */
export function seedPreviewAnswer(rig: Awaited<ReturnType<typeof hubPreviewRig>>,
  world: Awaited<ReturnType<Awaited<ReturnType<typeof hubPreviewRig>>["htmlWorld"]>>, answer: string) {
  const message = randomUUID(), now = Date.now();
  const { room, grant, exposureId, link } = world;
  const person = personKeyString(rig.people.get("asker")!.person.key);
  rig.write((db, put) => {
    const questionRef = put({ question: "Please make a page" }), answerRef = put({ answer });
    db.prepare(`INSERT INTO hub_messages
      (id,room_id,idempotency_key,sequence,fleet_id,exposure_id,exposure_revision,grant_id,grant_revision,asker,owner,
      content_digest,question_ref,stage,stage_at,answer_id,answer_digest,answer_ref,created_at,expires_at)
      VALUES (?,?,?,?,?,?,1,?,?,?,?,'ask',?,'answered',?,?,'answer',?,?,?)`).run(
      message, room.id, randomUUID(), 1 + Number(db.prepare("SELECT COALESCE(MAX(sequence),0) FROM hub_messages WHERE room_id=?").pluck().get(room.id)), link.fleetId,
      exposureId, grant.id, grant.revision, person, personKeyString(link.owner), questionRef, now, randomUUID(), answerRef, now, now + 86_400_000);
  });
  return message;
}
