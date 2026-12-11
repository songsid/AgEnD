// M-4370: a share with a sharing policy answers only with report_result (its turn refuses a react), so neither the room
// question nor the owed-answer warning advises a react there. Without a policy the react advice stays.
import {afterEach,expect,it} from "vitest";
import Database from "better-sqlite3";
import {randomBytes,randomUUID} from "node:crypto";
import {HubRoomAskAdapter,migrateRoomAsks,type RoomAskOptions,type RoomAskLink} from "../src/hub/member/room-ask.js";
const dbs:Database.Database[]=[];
afterEach(()=>{for(const db of dbs.splice(0))db.close();});
async function world(answerOnly:(()=>boolean)|undefined,locale:"en"|"zh-TW"="en"){
 const db=new Database(":memory:");dbs.push(db);migrateRoomAsks(db);
 const generation=randomUUID(),exposureId=randomUUID(),inputs:any[]=[];
 const ask={messageId:randomUUID(),roomId:randomUUID(),exposureId,roomName:"Weekly",asker:{name:"Reader"},text:"Thanks!",context:[]};
 const link:RoomAskLink={current:()=>true,features:new Set(["welcome-caps-v1","room-ask-v1","room-answer-buttons-v1","room-answer-status-v1","room-react-ack-v1"]),sendAnswer:async()=>{},sendReact:async()=>({messageId:ask.messageId,ok:true,acknowledged:true})};
 const options:RoomAskOptions={db,bindingKey:"owned-m4370",encryptionKey:randomBytes(32),locale,current:()=>true,generation:()=>generation,
  ...(answerOnly?{sharingAnswerOnly:(id:string)=>{expect(id).toBe(exposureId);return answerOnly();}}:{}),
  localExposure:id=>id===exposureId?{agent:"Notes",consentId:"owned",revision:1,token:"owned"}:null,
  deliver:async x=>{if(!await x.beforeInput())return false;inputs.push(x);return true;}};
 const adapter=new HubRoomAskAdapter(options);adapter.connected(link);adapter.accept(ask,link);await adapter.settled();
 adapter.inputHandoff(inputs[0].correlationId,"Notes",generation);
 return {adapter,prompt:inputs[0].text as string,cid:inputs[0].correlationId as string};
}
const REFUSED={en:"Under this agent's sharing policy, send an acknowledgement or thanks with report_result too. A react is refused.","zh-TW":"依照這個 Agent 的分享原則，確認或道謝也要用 report_result 送出，react 會被拒絕。"};
it.each(["en","zh-TW"] as const)("with a sharing policy: no react advice, and the warning says report_result (%s)",async locale=>{
 const w=await world(()=>true,locale);
 expect(w.prompt).not.toContain(`react with message_id="${w.cid}"`);expect(w.prompt).not.toContain(`用 react，message_id="${w.cid}"`);expect(w.prompt).toContain("report_result");
 const warning=w.adapter.replyWarning("Notes")!;
 expect(warning).toContain(REFUSED[locale]);expect(warning).not.toContain(`message_id="${w.cid}"`);
 w.adapter.close();
});
it("a failed policy read counts as a policy",async()=>{
 const w=await world(()=>{throw Error("db");});
 expect(w.prompt).not.toContain(`message_id="${w.cid}" (e.g.`);expect(w.adapter.replyWarning("Notes")).toContain(REFUSED.en);
 w.adapter.close();
});
it.each([["no policy",()=>false],["no reader (older wiring)",undefined]] as const)("%s: the react advice stays",async(_,answerOnly)=>{
 const w=await world(answerOnly as any);
 expect(w.prompt).toContain(`use react with message_id="${w.cid}"`);
 const warning=w.adapter.replyWarning("Notes")!;
 expect(warning).toContain(`react with message_id="${w.cid}" instead`);expect(warning).not.toContain(REFUSED.en);
 w.adapter.close();
});
// The Fleet's reader, on the real table: legacy share (no policy) → advice stays; a saved policy, a missing row or no
// local share → answer-only.
import {migrateSharingPolicies,sharingAnswerOnly} from "../src/hub/member/sharing-policy.js";
it("sharingAnswerOnly reads the share's policy",()=>{
 const db=new Database(":memory:");dbs.push(db);
 db.exec("CREATE TABLE hub_exposures(id TEXT PRIMARY KEY, committed TEXT)");migrateSharingPolicies(db);
 const legacy=randomUUID(),saved=randomUUID(),fresh=randomUUID();
 db.prepare("INSERT INTO hub_sharing_policies(exposure_id,legacy,notice,policy) VALUES (?,1,1,NULL),(?,0,0,?),(?,0,0,NULL)").run(legacy,saved,
  JSON.stringify({level:2,text:"Answer from the notes.",version:1,savedBy:{platform:"web",id:"owner"},savedAt:1}),fresh);
 expect(sharingAnswerOnly(db,legacy,"c")).toBe(false);
 expect(sharingAnswerOnly(db,saved,"c")).toBe(true);
 expect(sharingAnswerOnly(db,fresh,"c")).toBe(false);   // no policy yet: its asks are held, never delivered
 expect(sharingAnswerOnly(db,legacy,undefined)).toBe(true);
 expect(()=>sharingAnswerOnly(db,randomUUID(),"c")).toThrow();   // the adapter counts a failed read as a policy
});
