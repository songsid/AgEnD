import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let p:AppPage,ui:any,i18n:any,requests:any[]=[],answer:(request:any)=>any;
beforeAll(async()=>{p=page({url:"http://127.0.0.1:19281/settings/accounts"});i18n=await import("/assets/app-i18n.js");ui=await import("/ui/js/claude-setup-token.js");(globalThis as any).fetch=async(url:any,init:any={})=>{const r={url,body:init.body?JSON.parse(init.body):null};requests.push(r);const body=await answer(r);return {ok:!body.error,json:async()=>body};};});
afterAll(()=>{p.restore();delete (globalThis as any).fetch;});
beforeEach(async()=>{await p.unmount();requests=[];answer=()=>({login:{id:"a".repeat(32),revision:2,phase:"code",mine:true,canAct:true,url:"https://claude.ai/oauth/authorize?fixture=1"}});i18n.setLang("en",{store:false});});
const button=(label:string)=>p.root.querySelectorAll("button").find((b:any)=>b.textContent.trim()===label);
it.each(["en","zh-TW"])("%s renders the private flow with paste retained and no secret or terminal access",async language=>{
 i18n.setLang(language,{store:false});const saved:any[]=[],busy:any[]=[];
 await p.mount(h(ui.ClaudeTokenFetch,{profile:"sample",read:{ok:true,local:true,credential:{revision:1},consumers:{users:[]}},onBusy:(v:any)=>busy.push(v),onSaved:(v:any)=>saved.push(v)}));await settle(4);
 fire(button(language==="en"?"Get a token for me":"幫我取得權杖"),"click");await settle(8);
 expect(requests[0]).toMatchObject({url:"/ui/claude-credentials/setup-token",body:{operation:"start",profile:"sample",revision:1}});
 expect(p.root.textContent).toContain(language==="en"?"Or paste a setup-token below":"或在下方貼上 setup-token");
 const link=p.root.querySelector("a");expect(link.getAttribute("target")).toBe("_blank");expect(link.getAttribute("href")).toContain("https://claude.ai/");
 // M-4057: the field says the code from Claude's page goes here, not in the setup-token box.
 const hint=p.root.querySelector("#claudeSetupTokenCodeHint");expect(p.root.querySelector("#claudeSetupTokenCode").getAttribute("aria-describedby")).toBe("claudeSetupTokenCodeHint");
 expect(hint.textContent).toBe(language==="en"?"After you sign in, Claude’s page shows a code to paste into Claude Code. Paste it here. It is not a setup-token, so it does not go in the box below.":"登入後，Claude 網頁會顯示一組要貼到 Claude Code 的驗證碼。請貼在這裡的「授權碼」；它不是 setup-token，不要貼到下方的欄位。");
 const input=p.root.querySelector("input");input.value="fixture-code";
 answer=()=>({login:{id:"a".repeat(32),revision:3,phase:"done",mine:true},credential:{revision:2,kind:"setup-token"},pending:[]});
 fire(button(language==="en"?"Submit authorization code":"送出授權碼"),"click");await settle(8);
 expect(requests[1].body).toMatchObject({operation:"input",revision:2,action:{kind:"code",value:"fixture-code"}});expect(input.value).toBe("");expect(saved).toHaveLength(1);expect(busy.at(-1)).toBe(false);
 expect(p.root.textContent).not.toContain("fixture-code");expect(p.root.textContent).not.toContain("sk-ant-");
});
it("unmount cancels only the owned start and local-unverified state cannot start",async()=>{
 await p.mount(h(ui.ClaudeTokenFetch,{read:{ok:true,local:false}}));await settle(4);expect(button("Get a token for me").disabled).toBe(true);expect(requests).toEqual([]);
 await p.unmount();await p.mount(h(ui.ClaudeTokenFetch,{read:{ok:true,local:true,credential:{revision:0}}}));
 answer=()=>({started:"a".repeat(32),login:{id:"a".repeat(32),revision:1,phase:"authorization",mine:true,url:"https://claude.ai/oauth/authorize?fixture=1"}});
 fire(button("Get a token for me"),"click");await settle(6);await p.unmount();await settle(4);expect(requests.at(-1).body).toEqual({operation:"cancel",id:"a".repeat(32)});
});

it.each([["first","second"],[undefined,"default"]])("reused profile %s → %s retires a delayed owned start and saves only the current profile",async(first,second)=>{
 const C=await import("/ui/js/claude-credentials.js");let release!:(value:any)=>void;
 const delayed=new Promise(resolve=>{release=resolve;}),oldId="a".repeat(32),newId="b".repeat(32);
 answer=r=>{
  if(!r.body)return {credential:{revision:new URL(r.url,"http://fixture").searchParams.get("profile")===second?7:5},consumers:{users:[]}};
  if(r.body.operation==="start")return r.body.profile===(first||null)?delayed:{started:newId,login:{id:newId,revision:1,phase:"code",mine:true,canAct:true,url:"https://claude.ai/oauth/authorize?fixture=1"}};
  if(r.body.operation==="input")return {login:{id:newId,revision:2,phase:"done",mine:true},credential:{revision:8,kind:"setup-token"},pending:[]};
  return {login:{id:r.body.id,revision:2,phase:"failed",reason:"cancelled",mine:true}};
 };
 await p.mount(h(C.ClaudeCredentialsDialog,{profile:first,initial:"oauth"}));await settle(8);
 fire(button("Get a token for me"),"click");await settle(4);
 await p.mount(h(C.ClaudeCredentialsDialog,{profile:second,initial:"oauth"}));await settle(8);
 release({started:oldId,login:{id:oldId,revision:2,phase:"done",mine:true},credential:{revision:999,kind:"setup-token"},pending:[]});await settle(12);
 expect(p.root.textContent).not.toContain("Saved · not verified");
 expect(requests.filter(r=>r.body?.operation==="cancel").map(r=>r.body.id)).toEqual([oldId]);
 fire(button("Get a token for me"),"click");await settle(8);
 expect(requests.filter(r=>r.body?.operation==="start").map(r=>r.body)).toEqual([{operation:"start",profile:first||null,revision:5},{operation:"start",profile:second,revision:7}]);
 const input=p.root.querySelector("#claudeSetupTokenCode");input.value="current-code";fire(button("Submit authorization code"),"click");await settle(8);
 expect(p.root.textContent).toContain("Saved · not verified");
 expect(requests.filter(r=>r.body?.operation==="input").map(r=>r.body.id)).toEqual([newId]);
 expect(requests.filter(r=>r.body?.operation==="cancel").map(r=>r.body.id)).toEqual([oldId]);
});

it.each(["en", "zh-TW"])("%s unsupported step ends the waiting state with a concrete paste fallback", async language => {
 i18n.setLang(language, { store: false }); const busy: boolean[] = [], saved: any[] = [];
 answer = () => ({ started: "a".repeat(32), login: { id: "a".repeat(32), revision: 2, phase: "failed", reason: "unsupported_prompt", mine: true } });
 await p.mount(h(ui.ClaudeTokenFetch, { read: { ok: true, local: true, credential: { revision: 0 } }, onBusy: (v: boolean) => busy.push(v), onSaved: (v: any) => saved.push(v) }));
 fire(button(language === "en" ? "Get a token for me" : "幫我取得權杖"), "click"); await settle(8);
 expect(p.root.querySelector('[role="alert"]').textContent).toContain(language === "en" ? "Run claude setup-token on your own computer" : "請在自己的電腦執行 claude setup-token");
 expect(p.root.textContent).not.toContain(language === "en" ? "Waiting for Claude’s sign-in page" : "正在等候 Claude 登入頁面");
 expect(button(language === "en" ? "Get a token for me" : "幫我取得權杖").disabled).toBe(false);
 expect(busy.at(-1)).toBe(false); expect(saved).toEqual([]);
});

it("two stalled reads stop polling, release the dialog and never repeat a sign-in action", async () => {
 const id = "a".repeat(32), busy: boolean[] = [];
 answer = ({ body }) => body.operation === "read" ? new Promise(() => {}) :
  { started: id, login: { id, phase: "authorization", url: "https://claude.ai/oauth/authorize?fixture=1" } };
 await p.mount(h(ui.ClaudeTokenFetch, { read: { ok: true, setupTokenOnly: true }, onBusy: (v: boolean) => busy.push(v) }));
 vi.useFakeTimers();
 try {
  fire(button("Get a token for me"), "click");
  await vi.advanceTimersByTimeAsync(32000);
  expect(requests.map(r => r.body.operation)).toEqual(["start", "read", "read"]);
  expect(p.root.querySelector('[role="alert"]').textContent).toContain("could not be confirmed saved");
  expect(busy.at(-1)).toBe(false);
  expect(button("Get a token for me").disabled).toBe(false);
 } finally {
  vi.useRealTimers();
  await p.unmount();
 }
});
