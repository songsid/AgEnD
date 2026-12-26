/** Real pairing, transport floor, SQLite and group/audit libraries. Inert directory/session callbacks, no HTTP/native claim. */
import { HubPairingNotices, HUB_PAIRING_NOTICES_MIGRATION, PAIRING_NOTICE_RECONCILE_INTERVAL_MS } from "../src/hub/pairing-notices.js";
import type { HubQuickPairingNotice } from "../src/hub/pairing.js";
import type { HubLinkContext } from "../src/hub/server.js";
import Database from "better-sqlite3";
import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HubPairingService } from "../src/hub/pairing.js";
import { HubTransportStore, HUB_TRANSPORT_MIGRATION } from "../src/hub/store.js";
import { createHubAudit, HUB_AUDIT_MIGRATION } from "../src/hub/audit/index.js";
import { createHubGroupAuthorization } from "../src/hub/group-policy/authorization.js";
import { createHubGroupPolicyStore, groupPolicyMigration, inspectHubGroupPolicyBinding } from "../src/hub/group-policy/store.js";
import { createHubGroupResources, HUB_GROUP_RESOURCES_MIGRATION } from "../src/hub/group-policy/resources.js";
import type { HubDirectory, HubRequestContext, PersonKey } from "../src/hub/types.js";
import type { PolicyGroupFacts } from "../src/hub/directory/groups.js";

const databases: Database.Database[] = [];
afterEach(() => { databases.splice(0).forEach(db => db.close()); vi.restoreAllMocks(); });
const key = (): PersonKey => ({ realm: "example", objectId: randomUUID() });
function gate<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
function fixture() {
  const db = new Database(":memory:"); databases.push(db);
  for (const m of [HUB_TRANSPORT_MIGRATION, HUB_AUDIT_MIGRATION, groupPolicyMigration("hub-1", "example", "gen-1"), HUB_GROUP_RESOURCES_MIGRATION, HUB_PAIRING_NOTICES_MIGRATION]) m.up(db);
  let floor = 0, now = 100, enabled = true;
  const owner = key(), administrator = key(), group = key(), other = key(), clock = () => now;
  const audit = createHubAudit({ db, contentKey: randomBytes(32), now: clock });
  const append = vi.fn((...args: Parameters<typeof audit.appendInTransaction>) => audit.appendInTransaction(...args));
  const store = new HubTransportStore(db, { floor: { read: () => floor, raise: n => { floor = n; } }, appendAudit: (event, tx) => append(event, tx) }); store.initialize();
  const eligible = vi.fn<HubDirectory["checkEligibility"]>(async (person: PersonKey) => ({ eligible: true as const, person: { key: person, login: "morgan", dn: "CN=Morgan,DC=example,DC=test", groups: [] } }));
  const read = vi.fn(async (person: PersonKey): Promise<PolicyGroupFacts> => ({ kind: "complete", person, groups: [group.objectId], observedAt: now }));
  const directory: HubDirectory = { realm: "example", groupPolicy: "ad-direct-guid", signIn: vi.fn(), checkEligibility: eligible, readPolicyGroups: read, close: vi.fn() };
  const send=vi.fn(async()=>{});
  const notices = new HubPairingNotices({db,store,administrator,directory,audit:{appendInTransaction:append},current:()=>enabled,now:clock,transport:()=>({send})});
  db.exec("CREATE TABLE test_notices (body TEXT)");
  const enqueue = vi.fn((database: Database.Database, notice: HubQuickPairingNotice) => { if(database!==db || !db.inTransaction) throw Error("notice outside owning transaction"); db.prepare("INSERT INTO test_notices VALUES(?)").run(JSON.stringify(notice));notices.enqueue(database,notice,store.read()); });
  const committed = vi.fn(() => { if(db.inTransaction)throw Error("delivered before commit"); });
  const current = () => enabled, policy = createHubGroupPolicyStore({ db, hubId: "hub-1", realm: "example", generation: "gen-1", directory,
    audit: { appendInTransaction: append }, current, now: clock });
  const groups = createHubGroupAuthorization({ db, administrator, policy: () => policy,
    binding: () => inspectHubGroupPolicyBinding(db, "hub-1", "example", "gen-1"), audit: { appendInTransaction: append }, current, now: clock,
    version: () => store.read().revocationVersion, advanceAuthorization: () => { throw Error("enrollment must not advance version"); }, refreshAuthorization: () => { throw Error("enrollment must not refresh links"); } });
  const resources = createHubGroupResources({ db, policy, audit: { appendInTransaction: append }, current, now: clock });
  const prepare = vi.fn(groups.prepareEnrollment), atomic = vi.fn();
  const service = new HubPairingService({ store, directory, enabled: current, now: clock, fenceFleet: vi.fn(),
    quick: { enqueue, committed, prepareCapacity: notices.prepareCapacity },
    enrollment: { prepare, atomic: work => { atomic(); return db.transaction(() => work(db)).immediate(); } },
    identity: { hubId: randomUUID(), memberOrigin: "https://hub.example.test:9443", webOrigin: "https://hub.example.test:8443", spkiSha256: "a".repeat(64), issuerPublicKey: "public" } });
  const ctx: HubRequestContext = { requestId: randomUUID(), isCurrent: () => true, current: async () => ({kind:"directory" as const,person:owner,sessionId:"owner-session"}), requirePerson: async () => owner,
    requireAdmin: async () => ({ kind: "directory", person: administrator, sessionId: "admin" }) };
  const action = { requestId: randomUUID(), current };
  const enable = (maxFleets = 1) => policy.replace({ ...policy.read(), state: "enabled", groups: [{ group, dn: "CN=Members,DC=example,DC=test", allow: ["pair_fleet"], maxFleets }] }, administrator, action);
  const pending = async () => {
    const offer = await service.create(ctx, owner), pair = service.pair({ code: offer.code });
    return { ...pair, input: { pairingId: pair.pairingId, fleetId: pair.fleetId, claimSecret: pair.claimSecret }, resource: { kind: "fleet" as const, id: pair.fleetId, revision: 1, owner } };
  };
  const approved = async () => { const p = await pending(); await service.confirmOwner(ctx, p.pairingId, p.fingerprint); await service.approve(ctx, p.pairingId, p.fingerprint); return p; };
  const mutate = (work: Parameters<typeof store.mutate>[1]) => store.mutate({ at: now, requestId: randomUUID(), actor: { kind: "local-host" }, action: "fixture.change", result: "completed" }, work);
  const raw = () => JSON.parse((db.prepare("SELECT state FROM hub_transport_state").get() as { state: string }).state) as ReturnType<typeof store.read>;
  return { db, store, directory, eligible, owner, administrator, group, other, audit, append, groups, resources, policy, read, prepare, atomic, service, ctx, action, enqueue, committed, notices, send,
    enable, pending, approved, mutate, raw, advance: (ms: number) => { now += ms; }, off: () => { enabled = false; }, expire: () => { now += 600_001; } };
}


const session=(w:ReturnType<typeof fixture>,person:PersonKey,id:string):HubRequestContext=>({...w.ctx,requirePerson:async()=>person,current:async()=>({kind:"directory",person,sessionId:id})});
async function quick(w:ReturnType<typeof fixture>,label="Lab"){
 const offer=await w.service.createQuick(w.ctx,{label}),p=w.service.pair({code:offer.code});await w.service.confirmOwner(w.ctx,p.pairingId,p.fingerprint);
 const result=await w.service.claim({pairingId:p.pairingId,fleetId:p.fleetId,claimSecret:p.claimSecret});if(result.status!=="approved")throw Error("quick not approved");return result;
}
describe("durable quick-pairing security notice outbox",()=>{
 it("does not revalidate every idle member on commit or on each notice timer tick (#3713)",async()=>{
  vi.useFakeTimers();const w=fixture();
  try {
   const links=Array.from({length:120},()=>({fleetId:randomUUID(),owner:w.owner,linkEpoch:1,
    features:new Set(["welcome-caps-v1","pairing-notices-v1"]),current:vi.fn(()=>true)}));
   links.forEach(link=>w.notices.noteLink(link));w.notices.start();links.forEach(link=>link.current.mockClear());
   w.notices.committed();await vi.advanceTimersByTimeAsync(1000);
   expect(links.reduce((n,link)=>n+link.current.mock.calls.length,0)).toBeLessThanOrEqual(1);
   expect(w.eligible).not.toHaveBeenCalled();expect(w.send).not.toHaveBeenCalled();
  }finally{w.notices.close();vi.useRealTimers();}
 });
 it("still sweeps idle retired bindings without retaining or rechecking them forever (#3713)",async()=>{
  vi.useFakeTimers();const w=fixture();let live=true;
  try{
   const links=Array.from({length:3},()=>({fleetId:randomUUID(),owner:w.owner,linkEpoch:1,
    features:new Set(["welcome-caps-v1","pairing-notices-v1"]),current:vi.fn(()=>live)}));
   links.forEach(link=>w.notices.noteLink(link));w.notices.start();links.forEach(link=>link.current.mockClear());live=false;
   await vi.advanceTimersByTimeAsync(5000);
   expect(links.map(link=>link.current.mock.calls.length)).toEqual([1,1,1]);
   await vi.advanceTimersByTimeAsync(5000);expect(links.map(link=>link.current.mock.calls.length)).toEqual([1,1,1]);
  }finally{w.notices.close();vi.useRealTimers();}
 });
 it("does not schedule idle members whose retained notice targets are all delivered (#3713)",async()=>{
  const w=fixture();w.enable();await quick(w);
  const noticeId=(w.db.prepare("SELECT id FROM hub_pairing_notices").get() as {id:string}).id;
  const links=Array.from({length:120},()=>({fleetId:randomUUID(),owner:w.owner,linkEpoch:1,
   features:new Set(["welcome-caps-v1","pairing-notices-v1"]),current:vi.fn(()=>true)}));
  w.db.transaction(()=>{
   for(const link of links)w.db.prepare("INSERT INTO hub_pairing_notice_targets VALUES(?,'fleet',?,'delivered')").run(noticeId,link.fleetId);
  }).immediate();
  expect(w.db.prepare("SELECT count(*) n FROM hub_pairing_notice_targets WHERE kind='fleet' AND state='delivered'").get()).toEqual({n:120});
  links.forEach(link=>w.notices.noteLink(link));links.forEach(link=>link.current.mockClear());
  const flush=vi.spyOn(w.notices,"flushFleet");w.eligible.mockClear();
  vi.useFakeTimers();
  try{
   w.notices.start();await vi.advanceTimersByTimeAsync(1000);
   expect(flush).not.toHaveBeenCalled();
   expect(links.reduce((n,link)=>n+link.current.mock.calls.length,0)).toBeLessThanOrEqual(1);
   expect(w.eligible).not.toHaveBeenCalled();expect(w.send).not.toHaveBeenCalled();
   expect(w.db.prepare("SELECT count(*) n FROM hub_pairing_notice_targets WHERE kind='fleet' AND state='delivered'").get()).toEqual({n:120});
  }finally{w.notices.close();vi.useRealTimers();}
 });
 it("finds a retained recipient on the timer even without a committed notification (#3713)",async()=>{
  const w=fixture();w.enable(2);const old=await w.approved();await w.service.claim(old.input);await quick(w);
  const link:HubLinkContext={fleetId:old.fleetId,owner:w.owner,linkEpoch:1,
   features:new Set(["welcome-caps-v1","pairing-notices-v1"]),current:()=>true};
  w.notices.noteLink(link);vi.useFakeTimers();
  try{w.notices.start();await vi.advanceTimersByTimeAsync(1000);expect(w.send).toHaveBeenCalledOnce();
   expect(w.db.prepare("SELECT state FROM hub_pairing_notice_targets WHERE kind='fleet'").get()).toEqual({state:"queued"});
  }finally{w.notices.close();vi.useRealTimers();}
 });
 it("dispatches a queued target among idle members but keeps the post-eligibility binding fence (#3713)",async()=>{
  const w=fixture();w.enable(2);const old=await w.approved();await w.service.claim(old.input);await quick(w);
  let live=true;const link:HubLinkContext={fleetId:old.fleetId,owner:w.owner,linkEpoch:1,
   features:new Set(["welcome-caps-v1","pairing-notices-v1"]),current:()=>live};
  w.notices.noteLink(link);w.eligible.mockClear();const held=gate<Awaited<ReturnType<typeof w.eligible>>>();w.eligible.mockImplementationOnce(()=>held.promise);
  w.notices.committed();expect(w.eligible).toHaveBeenCalledOnce();live=false;
  held.resolve({eligible:true,person:{key:w.owner,login:"morgan",dn:"CN=Morgan,DC=example,DC=test",groups:[]}});
  await new Promise(resolve=>setImmediate(resolve));expect(w.send).not.toHaveBeenCalled();
  expect(w.db.prepare("SELECT state FROM hub_pairing_notice_targets WHERE kind='fleet'").get()).toEqual({state:"queued"});
  live=true;w.notices.committed();await new Promise(resolve=>setImmediate(resolve));expect(w.send).toHaveBeenCalledOnce();
  expect(w.db.prepare("SELECT state FROM hub_pairing_notice_targets WHERE kind='fleet'").get()).toEqual({state:"queued"});
  w.notices.close();
 });

 it("keeps history beyond the first hundred reachable and authorizes an exact older ACK independently",async()=>{
  const w=fixture(),ids:string[]=[];
  w.db.transaction(()=>{for(let i=0;i<101;i++){
   const id=randomUUID(),fleetId=randomUUID();ids.push(id);
   const body={id,fleetId,generation:1,label:`History ${i}`,at:100+i,source:"group",revoked:false};
   w.db.prepare("INSERT INTO hub_pairing_notices VALUES(?,?,?,?,?,?)").run(id,fleetId,1,`example/${w.owner.objectId}`,"first-session",JSON.stringify(body));
   w.db.prepare("INSERT INTO hub_pairing_notice_targets VALUES(?,'person',?,'queued')").run(id,`example/${w.owner.objectId}`);
  }}).immediate();
  const ctx=session(w,w.owner,"history-session"),rows=await w.notices.forSession(ctx);
  expect(rows).toHaveLength(101);expect(rows.at(-1)?.id).toBe(ids[0]);
  w.append.mockClear();
  await expect(w.notices.acknowledgeSession(ctx,ids[0]!)).resolves.toBeUndefined();
  expect(w.append.mock.calls.map(([event])=>event.action)).toEqual(["pairing.notice-delivered"]);
  expect(w.db.prepare("SELECT state FROM hub_pairing_notice_targets WHERE notice_id=? AND kind='session' AND target=?").get(ids[0],"history-session")).toEqual({state:"delivered"});
  await expect(w.notices.acknowledgeSession(session(w,w.other,"stranger"),ids[0]!)).rejects.toThrow("not-found");
  await expect(w.notices.acknowledgeSession(session(w,w.owner,"first-session"),ids[0]!)).rejects.toThrow("not-found");
  await expect(w.notices.acknowledgeSession({...ctx,current:async()=>({kind:"directory",person:w.other,sessionId:"history-session"})},ids[0]!)).rejects.toThrow("revoked");
 });
 it("fences an exact older ACK after its session expires during the eligibility await",async()=>{
  const w=fixture();w.enable();await quick(w);const n=(await w.notices.forSession(session(w,w.owner,"other-session")))[0]!;
  let live=true;const held=gate<PersonKey>(),ctx={...session(w,w.owner,"held-ack"),isCurrent:()=>live,requirePerson:()=>held.promise};
  const work=w.notices.acknowledgeSession(ctx,n.id),failed=expect(work).rejects.toThrow("revoked");live=false;held.resolve(w.owner);await failed;
  expect(w.db.prepare("SELECT * FROM hub_pairing_notice_targets WHERE kind='session'").all()).toEqual([]);
 });
 it("queues owner, admin and existing fleet with credential/audit; excludes only the initiating session",async()=>{
  const w=fixture();w.enable(2);const manual=await w.approved();await w.service.claim(manual.input);const made=await quick(w,"<img src=x onerror=alert(1)>");
  expect(w.db.prepare("SELECT kind,target,state FROM hub_pairing_notice_targets ORDER BY kind,target").all()).toEqual(expect.arrayContaining([
   {kind:"person",target:`example/${w.owner.objectId}`,state:"queued"},{kind:"person",target:`example/${w.administrator.objectId}`,state:"queued"},{kind:"fleet",target:manual.fleetId,state:"queued"}]));
  expect(await w.notices.forSession(w.ctx)).toEqual([]);
  expect(await w.notices.forSession(session(w,w.owner,"other-session"))).toMatchObject([{fleetId:made.fleetId,label:"<img src=x onerror=alert(1)>",source:"group"}]);
  expect(await w.notices.forSession(session(w,w.administrator,"admin-session"))).toHaveLength(1);
  expect(await w.notices.forSession(session(w,w.other,"other-person"))).toEqual([]);
  expect(w.audit.verifyChain()).toMatchObject({ok:true});
 });
 it("retains offline notices over reconstruction and records delivery only after an authenticated ACK",async()=>{
  const w=fixture();w.enable();await quick(w);const ctx=session(w,w.owner,"offline-session");const first=await w.notices.forSession(ctx),n=first[0]!;
  const recreated=new HubPairingNotices({db:w.db,store:w.store,administrator:w.administrator,directory:w.directory,audit:w.audit,current:()=>true,now:()=>100,transport:()=>null});
  expect(await recreated.forSession(ctx)).toEqual(first);
  await expect(recreated.acknowledgeSession(session(w,w.other,"stranger"),n.id)).rejects.toThrow();
  await recreated.acknowledgeSession(ctx,n.id);await recreated.acknowledgeSession(ctx,n.id);
  expect(w.db.prepare("SELECT * FROM hub_pairing_notice_targets WHERE kind='session'").all()).toHaveLength(1);
  expect((await recreated.forSession(ctx))[0]).toEqual(n); // acknowledging doesn't erase other/offline sessions' notice
 });
 it("keeps failed fleet sends queued and accepts only that owner's exact target ACK",async()=>{
  const w=fixture();w.enable(2);const old=await w.approved();await w.service.claim(old.input);await quick(w);
  const link:HubLinkContext={fleetId:old.fleetId,owner:w.owner,linkEpoch:1,features:new Set(["welcome-caps-v1","pairing-notices-v1"]),current:()=>true};
  const noticeId=(w.db.prepare("SELECT id FROM hub_pairing_notices").get() as {id:string}).id;
  w.send.mockRejectedValueOnce(Error("offline"));await w.notices.flushFleet(link);
  expect(w.db.prepare("SELECT state FROM hub_pairing_notice_targets WHERE kind='fleet'").get()).toEqual({state:"failed"});
  await expect(w.notices.flushFleet({...link,features:new Set()})).resolves.toBeUndefined();expect(w.send).toHaveBeenCalledOnce();
  expect(()=>w.notices.acknowledgeFleet({...link,fleetId:randomUUID()},noticeId)).toThrow();
  expect(()=>w.notices.acknowledgeFleet({...link,owner:w.other},noticeId)).toThrow();
  w.notices.acknowledgeFleet(link,noticeId);w.notices.acknowledgeFleet(link,noticeId);
  expect(w.db.prepare("SELECT state FROM hub_pairing_notice_targets WHERE kind='fleet'").get()).toEqual({state:"delivered"});
 });
 it("does not disclose after eligibility/session revocation while the read is held",async()=>{
  const w=fixture();w.enable();await quick(w);let live=true;const held=gate<PersonKey>(),ctx={...session(w,w.owner,"held"),isCurrent:()=>live,requirePerson:()=>held.promise};
  const work=w.notices.forSession(ctx),failed=expect(work).rejects.toThrow();live=false;held.resolve(w.owner);await failed;
 });
 it("a manual v2 notice stays queued through a v1-only link and cannot be ACKed until a v2 reconnect",async()=>{
  const w=fixture();w.enable(2);const old=await w.approved();await w.service.claim(old.input);await quick(w);
  const row=w.db.prepare("SELECT id,body FROM hub_pairing_notices").get() as {id:string;body:string};
  w.db.prepare("UPDATE hub_pairing_notices SET body=? WHERE id=?").run(JSON.stringify({...JSON.parse(row.body),source:"manual"}),row.id);
  const link:HubLinkContext={fleetId:old.fleetId,owner:w.owner,linkEpoch:1,features:new Set(["welcome-caps-v1","pairing-notices-v1"]),current:()=>true};
  await w.notices.flushFleet(link);expect(w.send).not.toHaveBeenCalled();
  expect(()=>w.notices.acknowledgeFleet(link,row.id)).toThrow();
  expect(w.db.prepare("SELECT state FROM hub_pairing_notice_targets WHERE kind='fleet'").get()).toEqual({state:"queued"});
  const upgraded={...link,linkEpoch:2,features:new Set([...link.features,"pairing-notices-v2"])};
  await w.notices.flushFleet(upgraded);expect(w.send).toHaveBeenCalledWith(old.fleetId,expect.objectContaining({type:"pairing.notice-v2",payload:expect.objectContaining({source:"manual"})}));
  w.notices.acknowledgeFleet(upgraded,row.id);
  expect(w.db.prepare("SELECT state FROM hub_pairing_notice_targets WHERE kind='fleet'").get()).toEqual({state:"delivered"});
 });
 it("code v3 notice stays queued through v2 and is sent/ACKed only after v3 negotiation",async()=>{
  const w=fixture();w.enable(2);const old=await w.approved();await w.service.claim(old.input);await quick(w);
  const row=w.db.prepare("SELECT id,body FROM hub_pairing_notices").get() as {id:string;body:string},codeId=randomUUID();
  w.db.prepare("UPDATE hub_pairing_notices SET body=? WHERE id=?").run(JSON.stringify({...JSON.parse(row.body),source:"code",codeId}),row.id);
  const link:HubLinkContext={fleetId:old.fleetId,owner:w.owner,linkEpoch:1,features:new Set(["welcome-caps-v1","pairing-notices-v1","pairing-notices-v2"]),current:()=>true};
  await w.notices.flushFleet(link);expect(w.send).not.toHaveBeenCalled();expect(()=>w.notices.acknowledgeFleet(link,row.id)).toThrow("incompatible");
  expect(w.db.prepare("SELECT state FROM hub_pairing_notice_targets WHERE kind='fleet'").get()).toEqual({state:"queued"});
  const upgraded={...link,linkEpoch:2,features:new Set([...link.features,"pairing-notices-v3"])};
  await w.notices.flushFleet(upgraded);expect(w.send).toHaveBeenCalledWith(old.fleetId,expect.objectContaining({type:"pairing.notice-v3",payload:expect.objectContaining({source:"code",codeId})}));
  w.notices.acknowledgeFleet(upgraded,row.id);expect(w.db.prepare("SELECT state FROM hub_pairing_notice_targets WHERE kind='fleet'").get()).toEqual({state:"delivered"});
 });
 it("refuses credentials and provenance if the durable notice table cannot accept the queue",async()=>{
  const w=fixture();w.enable();w.db.exec("CREATE TRIGGER notice_full BEFORE INSERT ON hub_pairing_notices BEGIN SELECT RAISE(ABORT,'notice full'); END");
  await expect(quick(w)).rejects.toThrow("notice full");expect(w.raw().fleets).toEqual([]);expect(w.db.prepare("SELECT * FROM hub_group_resources").all()).toEqual([]);
 });
});

it("keeps delivery distinct from owner review and relays the review to existing Fleets", async () => {
  const w = fixture();
  w.enable(2);
  const old = await w.approved();
  await w.service.claim(old.input);
  await quick(w);
  const owner = session(w, w.owner, "review-owner");
  const admin = session(w, w.administrator, "review-admin");
  const notice = (await w.notices.forSession(owner))[0]!;
  const link: HubLinkContext = {
    fleetId: old.fleetId, owner: w.owner, linkEpoch: 1, current: () => true,
    features: new Set(["welcome-caps-v1", "pairing-notices-v1", "pairing-notice-review-v1"]),
  };
  await w.notices.acknowledgeSession(owner, notice.id);
  w.notices.acknowledgeFleet(link, notice.id);
  expect((await w.notices.forSession(owner))[0]).not.toHaveProperty("reviewed");
  await w.notices.reviewSession(admin, notice.id);
  expect((await w.notices.forSession(admin))[0]).toMatchObject({ reviewed: true });
  expect((await w.notices.forSession(owner))[0]).not.toHaveProperty("reviewed");
  await w.notices.flushFleet(link);
  expect(w.send).not.toHaveBeenCalled();
  await expect(w.notices.reviewSession(session(w, w.other, "stranger"), notice.id)).rejects.toThrow("not-found");
  await w.notices.reviewSession(owner, notice.id);
  await w.notices.reviewSession(owner, notice.id);
  expect(await w.notices.forSession(owner)).toEqual([{ ...notice, reviewed: true }]);
  await w.notices.flushFleet(link);
  expect(w.send).toHaveBeenCalledExactlyOnceWith(link.fleetId, {
    v: 1, type: "pairing.notice-reviewed", requestId: notice.id, linkEpoch: link.linkEpoch, payload: { id: notice.id },
  });
  await expect(w.notices.flushFleet({ ...link, features: new Set(["welcome-caps-v1", "pairing-notices-v1"]) })).resolves.toBeUndefined();
  expect(w.send).toHaveBeenCalledTimes(1);
  expect(() => w.notices.acknowledgeReviewFleet({ ...link, fleetId: randomUUID() }, notice.id)).toThrow("not-found");
  w.notices.acknowledgeReviewFleet(link, notice.id);
  await w.notices.flushFleet(link);
  expect(w.send).toHaveBeenCalledTimes(1);
  expect(w.audit.verifyChain()).toMatchObject({ ok: true });
});

const thirtyDays = 30 * 86_400_000;
it("retains delivery ACKs and partial reviews past 30 days until the last recipient reviews", async () => {
  const w = fixture();
  w.enable();
  await quick(w);
  const owner = session(w, w.owner, "other-browser"), admin = session(w, w.administrator, "admin");
  const [notice] = await w.notices.forSession(owner);
  await w.notices.acknowledgeSession(owner, notice!.id);
  await w.notices.reviewSession(owner, notice!.id);
  w.advance(thirtyDays + 1);
  expect(await w.notices.forSession(admin)).toEqual([notice]);
  w.append.mockImplementationOnce(() => { throw Error("audit failed"); });
  await expect(w.notices.reviewSession(admin, notice!.id)).rejects.toThrow("audit failed");
  expect(await w.notices.forSession(admin)).toEqual([notice]);
  await w.notices.reviewSession(admin, notice!.id);
  for (const table of ["hub_pairing_notices", "hub_pairing_notice_targets", "hub_pairing_notice_reviews"]) {
    expect(w.db.prepare("SELECT * FROM " + table).all()).toEqual([]);
  }
  expect(w.audit.verifyChain()).toMatchObject({ ok: true });
});

it("keeps reviewed history at exactly 30 days and removes it on the next read after expiry", async () => {
  const w = fixture();
  w.enable();
  await quick(w);
  const owner = session(w, w.owner, "other-browser");
  const [notice] = await w.notices.forSession(owner);
  await w.notices.reviewSession(owner, notice!.id);
  await w.notices.reviewSession(session(w, w.administrator, "admin"), notice!.id);
  w.advance(thirtyDays);
  expect(await w.notices.forSession(owner)).toEqual([{ ...notice, reviewed: true }]);
  w.advance(1);
  expect(await w.notices.forSession(owner)).toEqual([]);
  expect(w.db.prepare("SELECT * FROM hub_pairing_notices").all()).toEqual([]);
});

it("keeps expired outbox work until the offline Fleet acknowledges the owner's review", async () => {
  const w = fixture();
  w.enable(2);
  const old = await w.approved();
  await w.service.claim(old.input);
  await quick(w);
  const owner = session(w, w.owner, "other-browser");
  const [notice] = await w.notices.forSession(owner);
  await w.notices.reviewSession(owner, notice!.id);
  await w.notices.reviewSession(session(w, w.administrator, "admin"), notice!.id);
  w.advance(thirtyDays + 1);
  expect(await w.notices.forSession(owner)).toEqual([]);
  const link: HubLinkContext = { fleetId: old.fleetId, owner: w.owner, linkEpoch: 1, current: () => true,
    features: new Set(["welcome-caps-v1", "pairing-notices-v1", "pairing-notice-review-v1"]) };
  await w.notices.flushFleet(link);
  expect(w.send).toHaveBeenCalledWith(link.fleetId, expect.objectContaining({ type: "pairing.notice" }));
  w.notices.acknowledgeFleet(link, notice!.id);
  expect(await w.notices.forSession(owner)).toEqual([]);
  await w.notices.flushFleet(link);
  expect(w.send).toHaveBeenCalledWith(link.fleetId, expect.objectContaining({ type: "pairing.notice-reviewed" }));
  w.notices.acknowledgeReviewFleet(link, notice!.id);
  expect(w.db.prepare("SELECT * FROM hub_pairing_notices").all()).toEqual([]);
});

it("blocks only at 1,024 unread joins and keeps the oldest unread notice in the bounded view", async () => {
  const w = fixture();
  w.enable();
  await quick(w);
  const owner = session(w, w.owner, "other-browser");
  const [first] = await w.notices.forSession(owner);
  const copy = w.db.prepare(`INSERT INTO hub_pairing_notices SELECT ?,?,generation,owner,initiating_session,
    json_set(body,'$.id',?,'$.fleetId',?) FROM hub_pairing_notices WHERE id=?`);
  const targets = w.db.prepare("INSERT INTO hub_pairing_notice_targets SELECT ?,kind,target,state FROM hub_pairing_notice_targets WHERE notice_id=?");
  const id = randomUUID();
  for (let i = 1; i < 1024; i++) {
    const next = i === 1 ? id : randomUUID(), fleet = randomUUID();
    copy.run(next, fleet, next, fleet, first!.id);
    targets.run(next, first!.id);
  }
  const state = w.store.read(), fleet = state.fleets[0]!;
  const enqueue = w.db.transaction(() => w.notices.enqueue(w.db, {
    fleetId: fleet.id, generation: fleet.generation + 1, owner: w.owner, label: "Next", at: 100, initiatingSessionId: "original",
  }, { ...state, fleets: [{ ...fleet, generation: fleet.generation + 1 }] }));
  await w.notices.reviewSession(owner, id);
  expect(() => enqueue.immediate()).toThrow("backpressure");
  await w.notices.reviewSession(session(w, w.administrator, "admin"), id);
  enqueue.immediate();
  const list = await w.notices.forSession(owner);
  expect(list).toHaveLength(1024);
  expect(list.at(-1)?.id).toBe(first!.id);
  expect(list[0]?.label).toBe("Next");
  expect(w.db.prepare("SELECT id FROM hub_pairing_notices").all()).toHaveLength(1025);
});

it("M-5640 (#5987): a recipient who can no longer review (gone/disabled) stops counting toward the 1,024 cap and follows the 30-day rule", async () => {
  const w = fixture();
  w.enable(3);
  const old = await w.approved();
  await w.service.claim(old.input);
  await quick(w);
  const owner = session(w, w.owner, "other-browser");
  const admin = session(w, w.administrator, "admin-browser");
  const [first] = await w.notices.forSession(owner);

  // Fill to the 1,024 cap with copies targeting both owner and administrator.
  const copy = w.db.prepare(`INSERT INTO hub_pairing_notices SELECT ?,?,generation,owner,initiating_session,
    json_set(body,'$.id',?,'$.fleetId',?) FROM hub_pairing_notices WHERE id=?`);
  const targets = w.db.prepare("INSERT INTO hub_pairing_notice_targets SELECT ?,kind,target,state FROM hub_pairing_notice_targets WHERE notice_id=?");
  const id = randomUUID();
  for (let i = 1; i < 1024; i++) {
    const next = i === 1 ? id : randomUUID(), fleet = randomUUID();
    copy.run(next, fleet, next, fleet, first!.id);
    targets.run(next, first!.id);
  }

  // Case A: owner reviews `id`, administrator leaves the directory ("gone") -> stops counting toward cap!
  await w.notices.reviewSession(owner, id);
  w.eligible.mockImplementation(async (person: PersonKey) => (
    person.objectId === w.administrator.objectId
      ? { eligible: false as const, reason: "gone" as const }
      : { eligible: true as const, person: { key: person, login: "morgan", dn: "CN=Morgan,DC=example,DC=test", groups: [] } }
  ));
  await w.notices.prepareCapacity();
  // Now 1,023 unread remain (owner still unreviewed on the other 1,023!), so a 1,025th join succeeds!
  const state = w.store.read(), fleet = state.fleets.find((f) => f.id !== old.fleetId)!;
  w.db.transaction(() => w.notices.enqueue(w.db, {
    fleetId: fleet.id, generation: fleet.generation + 1, owner: w.owner, label: "AfterGoneAdmin", at: 100, initiatingSessionId: "original",
  }, { ...state, fleets: state.fleets.map((f) => f.id === fleet.id ? { ...f, generation: f.generation + 1 } : f) })).immediate();
  // Still at 1,024 unread now because owner has not reviewed the other 1,023 + new notice: a 1,026th join is still blocked!
  expect(() => w.db.transaction(() => w.notices.enqueue(w.db, {
    fleetId: fleet.id, generation: fleet.generation + 2, owner: w.owner, label: "BlockedAgain", at: 100, initiatingSessionId: "original",
  }, { ...state, fleets: state.fleets.map((f) => f.id === fleet.id ? { ...f, generation: f.generation + 2 } : f) })).immediate()).toThrow("backpressure");

  // Case B: owner becomes "disabled" on `first` (which also had an offline active fleet `old.fleetId`!).
  // Admin reviews `first`, then after the throttle interval owner becomes disabled -> `first` stops counting and prunes after 30 days without being held forever by owner's fleet.
  await w.notices.reviewSession(admin, first!.id);
  w.eligible.mockImplementation(async (person: PersonKey) => (
    person.objectId === w.owner.objectId || person.objectId === w.administrator.objectId
      ? { eligible: false as const, reason: person.objectId === w.owner.objectId ? "disabled" as const : "gone" as const }
      : { eligible: true as const, person: { key: person, login: "morgan", dn: "CN=Morgan,DC=example,DC=test", groups: [] } }
  ));
  w.advance(PAIRING_NOTICE_RECONCILE_INTERVAL_MS);
  await w.notices.reconcileRecipients();

  // At exactly 30 days from join (at=100), `first` is still retained in the DB.
  w.advance(thirtyDays - PAIRING_NOTICE_RECONCILE_INTERVAL_MS);
  await w.notices.reconcileRecipients();
  expect(w.db.prepare("SELECT id FROM hub_pairing_notices WHERE id=?").get(first!.id)).toEqual({ id: first!.id });

  // Past 30 days, `first` (both recipients retired/reviewed) is pruned even though `old.fleetId` never ACKed owner's review.
  w.advance(1);
  await w.notices.reconcileRecipients();
  expect(w.db.prepare("SELECT id FROM hub_pairing_notices WHERE id=?").get(first!.id)).toBeUndefined();
});

it("M-5640 (#5987): forSession never awaits directory lookups for other people, and reconcileRecipients/prepareCapacity throttle repeats with a lazy eligible recipient", async () => {
  const w = fixture();
  w.enable();
  await quick(w);
  const owner = session(w, w.owner, "other-browser");
  const [first] = await w.notices.forSession(owner);
  await w.notices.reviewSession(owner, first!.id);

  // Move past 30 days while administrator stays eligible in the directory and simply never reviews.
  w.advance(thirtyDays + 1);
  w.eligible.mockClear();

  // Two forSession reads in a row make ZERO directory lookups for other people.
  expect(await w.notices.forSession(owner)).toEqual([{ ...first, reviewed: true }]);
  expect(await w.notices.forSession(owner)).toEqual([{ ...first, reviewed: true }]);
  expect(w.eligible).not.toHaveBeenCalled();

  // prepareCapacity runs one lookup round for the lazy eligible recipient; a second immediate call makes NO second round.
  await w.notices.prepareCapacity();
  expect(w.eligible).toHaveBeenCalledTimes(1);
  await w.notices.prepareCapacity();
  await w.notices.reconcileRecipients();
  expect(w.eligible).toHaveBeenCalledTimes(1);

  // After the reconcile interval elapses and administrator becomes "gone", the next check retires them and prunes the expired notice.
  w.eligible.mockImplementation(async (person: PersonKey) => (
    person.objectId === w.administrator.objectId
      ? { eligible: false as const, reason: "gone" as const }
      : { eligible: true as const, person: { key: person, login: "morgan", dn: "CN=Morgan,DC=example,DC=test", groups: [] } }
  ));
  w.advance(PAIRING_NOTICE_RECONCILE_INTERVAL_MS);
  await w.notices.prepareCapacity();
  expect(w.eligible).toHaveBeenCalledTimes(2);
  expect(w.db.prepare("SELECT id FROM hub_pairing_notices WHERE id=?").get(first!.id)).toBeUndefined();
});

it("M-5640 (#5987): directory unavailability or thrown errors fail closed, while re-enabled users restore their unread target before 30 days", async () => {
  const w = fixture();
  w.enable();
  await quick(w);
  const owner = session(w, w.owner, "other-browser");
  const [first] = await w.notices.forSession(owner);
  await w.notices.reviewSession(owner, first!.id);

  // Administrator lookup returns "unavailable" -> must fail closed (never retire the recipient or prune past 30 days).
  w.eligible.mockImplementation(async (person: PersonKey) => (
    person.objectId === w.administrator.objectId
      ? { eligible: false as const, reason: "unavailable" as const }
      : { eligible: true as const, person: { key: person, login: "morgan", dn: "CN=Morgan,DC=example,DC=test", groups: [] } }
  ));
  w.advance(thirtyDays + 1);
  await w.notices.reconcileRecipients();
  expect(w.db.prepare("SELECT id FROM hub_pairing_notices WHERE id=?").get(first!.id)).toEqual({ id: first!.id });

  // Thrown error from directory (after interval) -> also fails closed.
  w.advance(PAIRING_NOTICE_RECONCILE_INTERVAL_MS);
  w.eligible.mockRejectedValueOnce(new Error("directory timeout"));
  await w.notices.reconcileRecipients();
  expect(w.db.prepare("SELECT id FROM hub_pairing_notices WHERE id=?").get(first!.id)).toEqual({ id: first!.id });

  // Disabled recipient who is later re-enabled within 30 days sees and can review their notice again.
  const w2 = fixture();
  w2.enable();
  await quick(w2);
  const owner2 = session(w2, w2.owner, "owner2");
  const admin2 = session(w2, w2.administrator, "admin2");
  const [n2] = await w2.notices.forSession(owner2);
  await w2.notices.reviewSession(owner2, n2!.id);
  w2.eligible.mockImplementation(async (person: PersonKey) => (
    person.objectId === w2.administrator.objectId
      ? { eligible: false as const, reason: "disabled" as const }
      : { eligible: true as const, person: { key: person, login: "morgan", dn: "CN=Morgan,DC=example,DC=test", groups: [] } }
  ));
  await w2.notices.reconcileRecipients();
  expect(w2.db.prepare("SELECT state FROM hub_pairing_notice_targets WHERE notice_id=? AND kind='person' AND target=?").get(n2!.id, `example/${w2.administrator.objectId}`)).toEqual({ state: "failed" });
  const list2 = await w2.notices.forSession(admin2);
  expect(list2).toEqual([n2]);
  expect(w2.db.prepare("SELECT state FROM hub_pairing_notice_targets WHERE notice_id=? AND kind='person' AND target=?").get(n2!.id, `example/${w2.administrator.objectId}`)).toEqual({ state: "queued" });
  expect(w2.audit.verifyChain()).toMatchObject({ ok: true });
});
