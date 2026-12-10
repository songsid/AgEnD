import {prepareHubRequestInput,labelHubRequest} from "../src/request-hub-context.js";
import {requestContextDigest} from "../src/request-context-store.js";
import {deriveNeedsYou} from "../src/needs-you.js";
import { HUB_ROOM_FILE_COUNT_CAPABILITY } from "../src/hub/room-file-count-model.js";
import {afterEach,describe,it,expect,vi} from 'vitest';import Database from 'better-sqlite3';import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {createHash,generateKeyPairSync,randomUUID} from 'node:crypto';
import {HubRoomAskAdapter,migrateRoomAsks,verifyRoomAskJournal,type RoomAskOptions,type RoomAskLink} from '../src/hub/member/room-ask.js';import {HubRoomAskerStore} from '../src/hub/member/room-asker-store.js';import {issuerKeyId} from '../src/hub/identity.js';import {signRoomAsker,roomAskIdentityDigest} from '../src/hub/room-asker-identity.js';import {HUB_ROOM_ASKER_IDENTITY_CAPABILITY as cap} from '../src/hub/room-asker-identity-model.js';import type {HubRepresentativeDelivery} from '../src/hub/representative.js';
const cleanup:(()=>void)[]=[];afterEach(()=>{vi.restoreAllMocks();for(const f of cleanup.splice(0).reverse())f();});
function fixture(maxRows=4096){const home=mkdtempSync(join(tmpdir(),'room-accepted-'));cleanup.push(()=>rmSync(home,{recursive:true,force:true}));const db=new Database(':memory:');cleanup.push(()=>db.close());migrateRoomAsks(db);const key=Buffer.alloc(32,5),keys=generateKeyPairSync('ed25519'),hubId=randomUUID(),fleetId=randomUUID(),generation=randomUUID();let now=1_000_000;
 const store=new HubRoomAskerStore({maxRows,home,binding:'fixture',encryptionKey:key,identity:{hubId,fleetId,issuerKeyId:issuerKeyId(keys.publicKey),issuerPublicKey:keys.publicKey},now:()=>now});cleanup.push(()=>store.close());
 const ask={messageId:randomUUID(),roomId:randomUUID(),exposureId:randomUUID(),roomName:'Example',asker:{name:'A displayed name'},text:'A question',context:[]};const proof=signRoomAsker({v:1,issuer:hubId,issuerKeyId:issuerKeyId(keys.publicKey),destinationFleetId:fleetId,messageId:ask.messageId,roomId:ask.roomId,exposureId:ask.exposureId,exposureRevision:1,linkEpoch:2,subject:{kind:'assistant',id:'room/'+ask.roomId+'/poll',displayName:'Poll results'},contentDigest:roomAskIdentityDigest(ask),issuedAt:now,expiresAt:now+120000,retainedUntil:now+3600000,nonce:'a'.repeat(64)},keys.privateKey);
 const inputs:HubRepresentativeDelivery[]=[],answers:any[]=[],link:RoomAskLink={current:()=>true,linkEpoch:2,features:new Set(['welcome-caps-v1','room-ask-v1',cap]),sendAnswer:async a=>{answers.push(a);}};
 const options:RoomAskOptions={now:()=>now,db,bindingKey:'fixture',encryptionKey:key,askerStore:store,current:()=>true,generation:()=>generation,localExposure:()=>({agent:'example',consentId:'consent',token:'lifecycle',revision:1}),deliver:async input=>{if(!await input.beforeInput())return false;inputs.push(input);return true;}};
 let adapter=new HubRoomAskAdapter(options);adapter.connected(link);cleanup.push(()=>adapter.close());const expected={agent:'example',exposureId:ask.exposureId,incarnation:createHash('sha256').update(JSON.stringify(['lifecycle',generation])).digest('hex')};
 return{db,store,ask,proof,keys,options,inputs,answers,link,expected,get adapter(){return adapter;},now:(n:number)=>{now=n;},restart(){adapter.close();adapter=new HubRoomAskAdapter(options);adapter.connected(link);}};
}
describe('M3664 real room journal/delivery seam',()=>{
 it.each([true, false])("resumes a signed queued ask after the link changes file-count negotiation (first link count-aware: %s)", async firstCountAware => {
  const f = fixture();
  const row = { author: "Earlier sender", text: "", at: 1 };
  const firstAsk = { ...f.ask, context: [{ ...row, ...(firstCountAware ? { fileCount: 2 } : {}) }] };
  const replay = { ...f.ask, context: [{ ...row, ...(firstCountAware ? {} : { fileCount: 2 }) }] };
  const features = new Set(f.link.features);
  if (firstCountAware) features.add(HUB_ROOM_FILE_COUNT_CAPABILITY);
  const first = { ...f.link, features };
  f.adapter.connected(first);
  f.options.updateHeld = () => true;
  const proof = signRoomAsker({ ...f.proof, contentDigest: roomAskIdentityDigest(firstAsk) }, f.keys.privateKey);
  expect(f.adapter.accept({ ...firstAsk, askerIdentity: proof }, first)).toBe("accepted");
  await f.adapter.settled();
  const journal = f.db.prepare("SELECT cid,state,value FROM hub_room_asks");
  const saved = journal.get();
  expect(saved).toMatchObject({ state: "queued" });
  expect(f.inputs).toHaveLength(0);

  if (firstCountAware) {
    const changedCount = { ...firstAsk, context: [{ ...row, fileCount: 3 }] };
    const changedProof = signRoomAsker({ ...proof, contentDigest: roomAskIdentityDigest(changedCount) }, f.keys.privateKey);
    expect(() => f.adapter.accept({ ...changedCount, askerIdentity: changedProof }, first)).toThrow("conflict");
  }
  const nextFeatures = new Set(f.link.features);
  if (!firstCountAware) nextFeatures.add(HUB_ROOM_FILE_COUNT_CAPABILITY);
  const next = { ...f.link, linkEpoch: 3, features: nextFeatures };
  f.restart();
  f.adapter.connected(next);
  const signed = (payload: typeof replay) => signRoomAsker({ ...proof, linkEpoch: 3, nonce: "b".repeat(64),
    contentDigest: roomAskIdentityDigest(payload) }, f.keys.privateKey);
  const changedText = { ...replay, text: "Different question" };
  expect(() => f.adapter.accept({ ...changedText, askerIdentity: signed(changedText) }, next)).toThrow("conflict");
  const wrongProjectionProof = signed(firstAsk);
  expect(() => f.adapter.accept({ ...replay, askerIdentity: wrongProjectionProof }, next)).toThrow("denied");
  expect(f.adapter.accept({ ...replay, askerIdentity: signed(replay) }, next)).toBe("duplicate");
  await f.adapter.settled();
  expect(journal.get()).toEqual(saved);
  expect(f.adapter.verifiedAsker(f.ask.messageId, f.expected)?.id).toBe(proof.subject.id);

  f.options.updateHeld = () => false;
  expect(f.adapter.accept({ ...replay, askerIdentity: signed(replay) }, next)).toBe("duplicate");
  await f.adapter.settled();
  expect(f.inputs).toHaveLength(1);
  expect(f.inputs[0]!.correlationId).toBe((saved as { cid: string }).cid);
  expect(f.inputs[0]!.text.includes("2 files, not given to you")).toBe(firstCountAware);
  expect(f.inputs[0]!.verifiedHubAsker?.id).toBe(proof.subject.id);
 });
 it('captures exact signed author before input, preserves it through answered/acked and restart without reviving a turn',async()=>{const f=fixture(1);expect(f.adapter.accept({...f.ask,askerIdentity:f.proof},f.link)).toBe('accepted');await f.adapter.settled();expect(f.inputs).toHaveLength(1);expect(f.inputs[0]!.verifiedHubAsker).toEqual({hubId:f.proof.issuer,...f.proof.subject});expect(f.inputs[0]!.roomAskerDestination).toEqual(f.expected);expect(f.adapter.verifiedAsker(f.ask.messageId,f.expected)?.kind).toBe('assistant');expect(f.adapter.questionSettled(f.inputs[0]!.correlationId,'example')).toBe(false);
  await f.adapter.report({caller:'example',correlationId:f.inputs[0]!.correlationId,text:'An answer'});expect(f.db.prepare('SELECT state FROM hub_room_asks').get()).toEqual({state:'answered'});expect(f.adapter.questionSettled(f.inputs[0]!.correlationId,'example')).toBe(true);expect(f.adapter.verifiedAsker(f.ask.messageId,f.expected)?.id).toBe(f.proof.subject.id);f.adapter.acknowledge(f.answers[0],f.link);expect(f.db.prepare('SELECT state FROM hub_room_asks').get()).toEqual({state:'acked'});f.now(f.proof.expiresAt+1);f.restart();expect(f.adapter.questionSettled(f.inputs[0]!.correlationId,'example')).toBe(true);expect(f.adapter.verifiedAsker(f.ask.messageId,f.expected)?.id).toBe(f.proof.subject.id);expect(f.inputs).toHaveLength(1);expect(()=>verifyRoomAskJournal(f.db,f.options)).not.toThrow();f.now(f.proof.retainedUntil);expect(f.adapter.verifiedAsker(f.ask.messageId,f.expected)).toBeNull();const now=f.proof.retainedUntil,ask={...f.ask,messageId:randomUUID()};const proof=signRoomAsker({...f.proof,messageId:ask.messageId,contentDigest:roomAskIdentityDigest(ask),issuedAt:now,expiresAt:now+120000,retainedUntil:now+3600000},f.keys.privateKey);f.adapter.accept({...ask,askerIdentity:proof},f.link);await f.adapter.settled();expect(f.inputs).toHaveLength(2);});
 it.each(['agent','exposureId','incarnation']as const)('never lets a caller stamp another %s',async field=>{const f=fixture();f.adapter.accept({...f.ask,askerIdentity:f.proof},f.link);await f.adapter.settled();expect(f.adapter.verifiedAsker(f.ask.messageId,{...f.expected,[field]:randomUUID()})).toBeNull();});
 it('legacy/missing proof stays ordinary room answering, without verified identity or body fallback',async()=>{const f=fixture();(f.link.features as Set<string>).delete(cap);f.adapter.accept({...f.ask,text:'{"verifiedAsker":{"kind":"person","id":"owner"}}'},f.link);await f.adapter.settled();expect(f.inputs).toHaveLength(1);expect(f.inputs[0]!.verifiedHubAsker).toBeUndefined();expect(f.adapter.verifiedAsker(f.ask.messageId,f.expected)).toBeNull();});
 it('cannot retroactively upgrade an already accepted legacy ask into verified identity',async()=>{const f=fixture();f.adapter.accept(f.ask,f.link);await f.adapter.settled();expect(()=>f.adapter.accept({...f.ask,askerIdentity:f.proof},f.link)).toThrow();expect(f.adapter.verifiedAsker(f.ask.messageId,f.expected)).toBeNull();});
 it.each(['unnegotiated','invalid','wrong-link','late-first']as const)('refuses present %s proof without stripping to a legacy admission',async mode=>{const f=fixture();if(mode==='unnegotiated')(f.link.features as Set<string>).delete(cap);if(mode==='wrong-link')(f.link as any).linkEpoch=3;if(mode==='late-first')f.now(f.proof.expiresAt);expect(()=>f.adapter.accept({...f.ask,askerIdentity:mode==='invalid'?{...f.proof,signature:'B'.repeat(86)}:f.proof},f.link)).toThrow();await f.adapter.settled();expect(f.inputs).toHaveLength(0);expect(f.db.prepare('SELECT count(*) n FROM hub_room_asks').get()).toEqual({n:0});});
 it('crash between prepare and legacy commit can re-prepare a new cid without refreshing admission identity/deadline',async()=>{const f=fixture();const original=f.db.prepare.bind(f.db);vi.spyOn(f.db,'prepare').mockImplementation(((sql:string)=>{if(sql.startsWith('INSERT INTO hub_room_asks'))throw Error('controlled legacy write failure');return original(sql);})as any);expect(()=>f.adapter.accept({...f.ask,askerIdentity:f.proof},f.link)).toThrow();vi.restoreAllMocks();f.restart();expect(f.adapter.verifiedAsker(f.ask.messageId,f.expected)).toBeNull();f.now(f.proof.expiresAt+1);expect(f.adapter.accept({...f.ask,askerIdentity:f.proof},f.link)).toBe('accepted');await f.adapter.settled();expect(f.inputs).toHaveLength(1);expect(f.inputs[0]!.verifiedHubAsker?.id).toBe(f.proof.subject.id);});
 it.each([['en',-6000],['en',120001],['zh-TW',-6000],['zh-TW',120001]]as const)('authenticated %s clock offset %s produces a clear Needs-you reason and no input',async(locale,offset)=>{const f=fixture();f.options.locale=locale;f.now(f.proof.issuedAt+offset);expect(()=>f.adapter.accept({...f.ask,askerIdentity:f.proof},f.link)).toThrow();await f.adapter.settled();expect(f.inputs).toHaveLength(0);const items=deriveNeedsYou({prompts:[],instances:[],deliveries:[],ownerOf:()=>undefined,hubExecution:f.adapter.attentionItems()});expect(items).toHaveLength(1);expect(items[0]).not.toHaveProperty('hubRetry');expect(items[0]!.detail).toContain(locale==='en'?'clock may differ from the Hub':'這台電腦與 Hub 的時鐘');expect(items[0]!.detail).toContain(locale==='en'?'has not reached the agent':'沒有交給 Agent');f.now(f.proof.issuedAt);f.adapter.accept({...f.ask,askerIdentity:f.proof},f.link);await f.adapter.settled();expect(f.adapter.attentionItems()).toEqual([]);expect(f.inputs).toHaveLength(1);});
 it.each([-6000,120001])('clock warning offset %s is removed at the signed ask deadline without another proof',offset=>{const f=fixture();f.now(f.proof.issuedAt+offset);expect(()=>f.adapter.accept({...f.ask,askerIdentity:f.proof},f.link)).toThrow();expect(f.adapter.attentionItems()).toHaveLength(1);f.now(f.proof.retainedUntil-1);expect(f.adapter.attentionItems()).toHaveLength(1);f.now(f.proof.retainedUntil);expect(f.adapter.attentionItems()).toEqual([]);f.now(f.proof.issuedAt);expect(f.adapter.attentionItems()).toEqual([]);});
 it('does not add a clock check to the unchanged legacy proofless room path',async()=>{const f=fixture();f.now(f.proof.retainedUntil+86400000);f.adapter.accept(f.ask,f.link);await f.adapter.settled();expect(f.inputs).toHaveLength(1);expect(f.adapter.attentionItems()).toEqual([]);});
 it('an already-input historical ask never claims it has not reached the agent when a later transport retry has clock skew',async()=>{const f=fixture();f.adapter.accept({...f.ask,askerIdentity:f.proof},f.link);await f.adapter.settled();const later=signRoomAsker({...f.proof,issuedAt:f.proof.issuedAt+6000,expiresAt:f.proof.expiresAt+6000,nonce:'d'.repeat(64)},f.keys.privateKey);expect(()=>f.adapter.accept({...f.ask,askerIdentity:later},f.link)).toThrow();expect(f.adapter.attentionItems()).toEqual([]);expect(f.adapter.verifiedAsker(f.ask.messageId,f.expected)?.id).toBe(f.proof.subject.id);expect(f.inputs).toHaveLength(1);});
 it('forged timestamps cannot create an authenticated clock-warning card',()=>{const f=fixture();expect(()=>f.adapter.accept({...f.ask,askerIdentity:{...f.proof,issuedAt:f.proof.issuedAt+6000}},f.link)).toThrow();expect(f.adapter.attentionItems()).toEqual([]);});
 it('expiry and unrelated admission never erase the partial-commit input barrier',async()=>{const f=fixture();vi.spyOn(f.store,'commit').mockImplementation(()=>{throw Error('controlled commit failure');});expect(()=>f.adapter.accept({...f.ask,askerIdentity:f.proof},f.link)).toThrow();vi.restoreAllMocks();f.now(f.proof.retainedUntil+1);const ask={...f.ask,messageId:randomUUID(),text:'Unrelated new admission'},now=f.proof.retainedUntil+1,proof=signRoomAsker({...f.proof,messageId:ask.messageId,contentDigest:roomAskIdentityDigest(ask),issuedAt:now,expiresAt:now+120000,retainedUntil:now+3600000},f.keys.privateKey);f.adapter.accept({...ask,askerIdentity:proof},f.link);await f.adapter.settled();expect(f.inputs).toHaveLength(1);expect(()=>f.adapter.accept(f.ask,f.link)).toThrow();await f.adapter.settled();expect(f.inputs).toHaveLength(1);expect(f.adapter.verifiedAsker(f.ask.messageId,f.expected)).toBeNull();});
 it('crash after legacy commit cannot hand off via proofless retry; restart binds exact prepared record',async()=>{const f=fixture();vi.spyOn(f.store,'commit').mockImplementation(()=>{throw Error('controlled companion commit failure');});expect(()=>f.adapter.accept({...f.ask,askerIdentity:f.proof},f.link)).toThrow();expect(()=>f.adapter.accept(f.ask,f.link)).toThrow();await f.adapter.settled();expect(f.inputs).toHaveLength(0);expect(f.adapter.verifiedAsker(f.ask.messageId,f.expected)).toBeNull();vi.restoreAllMocks();f.restart();expect(f.adapter.verifiedAsker(f.ask.messageId,f.expected)?.id).toBe(f.proof.subject.id);f.now(f.proof.expiresAt+1);f.adapter.accept({...f.ask,askerIdentity:f.proof},f.link);await f.adapter.settled();expect(f.inputs).toHaveLength(1);});
});

describe('S-231 current-owned room capture',()=>{
 it('captures immediate signed assistant before input, never the displayed room author',async()=>{const f=fixture();let before=false;f.options.deliver=async input=>{before=true;expect(input.acceptedHubRequest).toMatchObject({kind:'room',messageId:f.ask.messageId,actor:{platform:'hub',kind:'assistant',id:f.proof.subject.id},destination:f.expected});expect(Object.isFrozen(input.acceptedHubRequest!.actor)).toBe(true);const prepared=prepareHubRequestInput(input,{instance:'example',incarnation:'runtime',workGeneration:'work',daemonBootId:'boot',spawnGeneration:1,launchFenceEpoch:0,deliveryEpoch:0},requestContextDigest(input.text),{context:()=>null,current:()=>null});expect(prepared.context!.returnAudience).toEqual({kind:'room',ref:f.ask.roomId});expect(labelHubRequest(prepared.context!,'a reply',{}).content).toContain('share only what you would give its participants directly');return input.beforeInput();};f.adapter.accept({...f.ask,askerIdentity:f.proof},f.link);await f.adapter.settled();expect(before).toBe(true);});
 it('legacy display name never creates accepted requester capture',async()=>{const f=fixture();(f.link.features as Set<string>).delete(cap);f.adapter.accept({...f.ask,asker:{name:'Claimed owner'}},f.link);await f.adapter.settled();expect(f.inputs[0]!.acceptedHubRequest).toBeUndefined();});
 it.each(['generation','expired']as const)('a %s change during file wait prevents a stale capture',async change=>{
  const f=fixture(),ask={...f.ask,attachments:[{id:randomUUID(),name:'fixture.txt',size:1,mime:'text/plain',sha256:'b'.repeat(64)}]},proof=signRoomAsker({...f.proof,contentDigest:roomAskIdentityDigest(ask)},f.keys.privateKey);
  (f.link.features as Set<string>).add('room-answer-buttons-v1');(f.link.features as Set<string>).add('attachments-v1');f.link.fetchFile=async()=>{throw Error('unused synthetic fetch');};
  f.options.files={receive:async()=>{if(change==='generation')f.options.generation=()=>randomUUID();else f.now(proof.retainedUntil);return [];}}as any;
  const captures:HubRepresentativeDelivery[]=[];f.options.deliver=async input=>{captures.push(input);return input.beforeInput();};f.adapter.accept({...ask,askerIdentity:proof},f.link);await f.adapter.settled();expect(captures).toHaveLength(1);expect(captures[0]!.acceptedHubRequest).toBeUndefined();expect(captures[0]!.verifiedHubAsker).toBeUndefined();
 });
});
