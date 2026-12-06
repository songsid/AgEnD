import {expect,it,vi} from "vitest";
import {randomUUID} from "node:crypto";
import {HubMemberAgentIntro} from "../src/hub/member/agent-intro.js";
import {defaultAgentIntro} from "../src/hub/agent-intro-model.js";
import type {HubMemberLink} from "../src/hub/client.js";
it("sends nothing to an old Hub, sends a shortened default within 50 visible characters, and binds the invoking agent",async()=>{
 const local={agent:"guide",id:randomUUID(),revision:1,description:"界".repeat(60)+"\nprivate instructions"};
 const exchange=vi.fn(async(frame:any)=>({type:"agent.intro-result",payload:{ok:true,intro:frame.payload.text,introBy:frame.payload.source,introAt:1,changed:true}}));
 const features=new Set<string>(),link={features,current:()=>true,exchange,linkEpoch:1} as unknown as HubMemberLink;
 const member=new HubMemberAgentIntro({current:()=>true,exposures:()=>[local]});member.connected(link);await member.defaults();expect(exchange).not.toHaveBeenCalled();
 expect(await member.set({agent:"guide",current:()=>true},"Hello",randomUUID())).toEqual({ok:false,code:"unsupported"});
 features.add("agent-intro-v1");member.connected(link);await member.defaults();expect(exchange).toHaveBeenCalledTimes(1);
 expect(exchange.mock.calls[0][0].payload).toEqual({exposureId:local.id,revision:1,text:"界".repeat(49)+"…",source:"default"});
 await member.defaults();expect(exchange).toHaveBeenCalledTimes(1);
 expect(await member.set({agent:"other",current:()=>true},"forged",randomUUID())).toEqual({ok:false,code:"denied"});
 expect((await member.set({agent:"guide",current:()=>true},"My own line",randomUUID())).ok).toBe(true);
 expect(exchange.mock.calls[1][0].payload).toMatchObject({exposureId:local.id,text:"My own line",source:"agent"});member.close();
 expect(defaultAgentIntro("👨‍👩‍👧‍👦".repeat(51))).toBe("👨‍👩‍👧‍👦".repeat(49)+"…");
});
it("shortens an English default at a word boundary", () => {
  const first = "I help with planning, meeting notes, and to-do";
  expect(defaultAgentIntro(first + " lists for the whole team.")).toBe(first + "…");
  expect(defaultAgentIntro("x".repeat(60))).toBe("x".repeat(49) + "…");
});
it("keeps useful text when the last whole word ends too early", () => {
  expect(defaultAgentIntro("a " + "x".repeat(60))).toBe("a " + "x".repeat(47) + "…");
  expect(defaultAgentIntro("Runs nightly_backup_and_restore_verification_for_all_production_databases"))
    .toBe("Runs nightly_backup_and_restore_verification_for_…");
});
it("cuts a Chinese sentence at the grapheme even inside an ICU word", () => {
  const first = "我也會整理會議記錄、安排每週行程，並協助團隊追蹤待辦事項與各項工作進度。也能彙整大家的提案，提醒即";
  expect(defaultAgentIntro(first + "將到期的任務。")).toBe(first + "…");
});
it("leaves a short first line and an exact-limit line intact", () => {
  expect(defaultAgentIntro("  Notes   and plans.\nPrivate instructions.")).toBe("Notes and plans.");
  expect(defaultAgentIntro("界".repeat(50))).toBe("界".repeat(50));
});
it("serializes the default burst and discards a result after its caller or exposure retires",async()=>{
 let active=0,max=0,current=true,live=true;const locals=[0,1,2].map(n=>({agent:`agent-${n}`,id:randomUUID(),revision:1,description:"Guide"}));let release:()=>void=()=>{};
 const gate=new Promise<void>(r=>{release=r;});
 const exchange=vi.fn(async(frame:any)=>{active++;max=Math.max(max,active);await gate;active--;return {type:"agent.intro-result",payload:{ok:true,intro:frame.payload.text,introBy:frame.payload.source,introAt:1,changed:true}};});
 const link={features:new Set(["agent-intro-v1"]),current:()=>live,exchange,linkEpoch:1} as unknown as HubMemberLink;
 const member=new HubMemberAgentIntro({current:()=>true,exposures:()=>locals});member.connected(link);const defaults=member.defaults();expect(exchange).toHaveBeenCalledTimes(1);release();await defaults;expect(exchange).toHaveBeenCalledTimes(3);expect(max).toBe(1);
 let reply:(v:any)=>void=()=>{};exchange.mockImplementationOnce(()=>new Promise(r=>{reply=r;}));
 const pending=member.set({agent:locals[0]!.agent,current:()=>current},"late",randomUUID());current=false;
 reply({type:"agent.intro-result",payload:{ok:true,intro:"late",introBy:"agent",introAt:2,changed:true}});expect(await pending).toEqual({ok:false,code:"stale"});live=false;member.close();
});
it("reports a lost RPC outcome as uncertain and never retries an agent edit as a new operation",async()=>{
 const local={agent:"guide",id:randomUUID(),revision:1,description:""},exchange=vi.fn(async(_frame:any)=>{throw Error("lost acknowledgement");});
 const link={features:new Set(["agent-intro-v1"]),current:()=>true,exchange,linkEpoch:1} as unknown as HubMemberLink;
 const member=new HubMemberAgentIntro({current:()=>true,exposures:()=>[local]});member.connected(link);await member.defaults();exchange.mockClear();
 const operationId=randomUUID();expect(await member.set({agent:"guide",current:()=>true},"Own line",operationId)).toEqual({ok:false,code:"uncertain"});
 expect(exchange).toHaveBeenCalledTimes(1);expect(exchange.mock.calls[0]?.[0]).toMatchObject({requestId:operationId,payload:{source:"agent"}});member.close();
});
