import {afterEach,expect,it} from "vitest";
import {setLocale} from "../src/locale.js";
import {prepareSettingsEffect} from "../src/settings-effect.js";
import type {RequestContextControlView} from "../src/request-context-control-api.js";
afterEach(()=>setLocale("en"));
it.each(["en","zh-TW"] as const)("the native/shared Stop confirmation discloses Go back loss in %s",locale=>{
 setLocale(locale);
 const view:RequestContextControlView={revision:1,enabled:false,everActivated:true,attempted:true,phase:"draining",canChange:true,
  blockers:[{id:"work:fixture",kind:"work",labels:["Demo worker"],action:"stop-work"}],
  goBack:{attemptIds:["20261126T010203Z-0a1b2c3d"],availableUntil:"2026-12-03T00:00:00Z",timeZone:"UTC"}};
 const input={revision:1,action:"resolve",blockerId:"work:fixture",resolution:"stop-work"},context={config:null,classic:{},requestContextControl:()=>view};
 const diff=prepareSettingsEffect("POST","/api/settings/request-context",input,context).diff!;
 const text=locale==="en"?"After you stop this work, this update can no longer be rolled back with Go back.":"結束這項工作後，這次更新就不能再退回。";
 expect(diff.summary).toContain(text);expect(JSON.stringify(diff)).toContain("requestContextControl.stopGoBack");
 delete view.goBack;
 expect(prepareSettingsEffect("POST","/api/settings/request-context",input,context).diff!.summary).not.toContain(text);
});
it.each(["en","zh-TW"] as const)("legacy acknowledgement explicitly keeps the result unknown in %s",locale=>{
 setLocale(locale);
 const view:RequestContextControlView={revision:1,enabled:false,everActivated:false,attempted:true,phase:"blocked",canChange:true,
 blockers:[{id:"legacy-uncertain:fixture",kind:"legacy",labels:["Atlas → Beacon"],action:"acknowledge"}]};
 const diff=prepareSettingsEffect("POST","/api/settings/request-context",{revision:1,action:"resolve",blockerId:"legacy-uncertain:fixture",resolution:"acknowledge"},{config:null,classic:{},requestContextControl:()=>view}).diff!;
 expect(diff.summary).toContain(locale==="en"?"AgEnD couldn't confirm this message was received. This only records that you've seen it; nothing is resent.":"AgEnD 無法確認這則訊息是否已收到。這只會記下你看過了，不會重送。");
});
it.each(["en","zh-TW"] as const)("M-3963: a grouped acknowledgement names how many messages it covers in %s",locale=>{
 setLocale(locale);
 const all={id:"legacy-uncertain-all:"+"a".repeat(64),kind:"legacy" as const,labels:[],count:6,action:"acknowledge" as const};
 const pair={id:"legacy-uncertain:0123456789abcdef:"+"b".repeat(64),kind:"legacy" as const,labels:["Atlas → Beacon"],count:3,latestAt:"2026-11-20T08:30:00.000Z",action:"acknowledge" as const};
 const view:RequestContextControlView={revision:1,enabled:false,everActivated:false,attempted:false,phase:"blocked",canChange:true,blockers:[all,pair]};
 const summary=(id:string)=>prepareSettingsEffect("POST","/api/settings/request-context",{revision:1,action:"resolve",blockerId:id,resolution:"acknowledge"},{config:null,classic:{},requestContextControl:()=>view}).diff!.summary;
 expect(summary(all.id)).toContain(locale==="en"?"Acknowledge all 6 messages?":"全部確認已看過（6 則）？");
 expect(summary(pair.id)).toContain(locale==="en"?"Acknowledge these 3 messages?":"確認已看過這 3 則訊息？");
 expect(summary(pair.id)).toContain(locale==="en"?"AgEnD couldn't confirm these messages were received. This only records that you've seen them; nothing is resent.":"AgEnD 無法確認這些訊息是否已收到。這只會記下你看過了，不會重送。");
});
