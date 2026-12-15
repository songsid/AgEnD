import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let p:AppPage,C:any,i18n:any,requestLog:Array<{url:string;method:string;body:any}>=[],failure:string|null=null,revision=0;
beforeAll(async()=>{p=page({url:"http://127.0.0.1:19281/settings/accounts"});C=await import("/ui/js/claude-credentials.js");i18n=await import("/assets/app-i18n.js");});
afterAll(()=>{p.restore();delete (globalThis as any).fetch;});
beforeEach(async()=>{
 await p.unmount();i18n.setLang("en",{store:false});requestLog=[];failure=null;revision=0;
 (globalThis as any).fetch=async(url:string,options:any={})=>{
  const method=options.method||"GET",body=options.body?JSON.parse(options.body):null;requestLog.push({url:String(url),method,body});
  if(failure)return {ok:false,status:403,json:async()=>({error:failure})};
  return {ok:true,status:200,json:async()=>({credential:method==="GET"?null:{id:"11111111-1111-4111-8111-111111111111",revision:++revision,kind:body.kind,updatedAt:"2026-08-12T10:30:00Z",state:"saved-unverified",source:"managed"}})};
 };
});
async function mount(initial="subscription",onClose=()=>{}){await p.mount(h(C.ClaudeCredentialsDialog,{profile:"spare",initial,onClose}));await settle(12);}
const text=()=>p.root.textContent;
const button=(label:string)=>[...p.root.querySelectorAll("button")].find((el:any)=>el.textContent===label);
it("EN/zh methods have localized new-tab help and keep source acquisition outside the dashboard",async()=>{
 for(const language of ["en","zh-TW"]){await p.unmount();i18n.setLang(language,{store:false});await mount();
  expect(p.root.querySelectorAll('input[type="radio"]')).toHaveLength(3);
  const links=[...p.root.querySelectorAll('a.credential-help')] as any[];expect(links).toHaveLength(3);
  for(const link of links){expect(link.getAttribute("target")).toBe("_blank");expect(link.getAttribute("rel")).toContain("noopener");expect(link.getAttribute("href")).toContain(language==="zh-TW"?"/zh-tw/docs/claude-credentials/#":"/docs/claude-credentials/#");}
  expect(text()).not.toContain("Design preview");expect(text()).not.toContain("設計預覽");expect(requestLog.every(r=>r.method==="GET")).toBe(true);
 }
});
it("save sends a synthetic secret once to the bound local API, then clears the field and reports unverified",async()=>{
 await mount("api");const input=p.root.querySelector('input[type="password"]') as any;expect(button("Save credential").disabled).toBe(true);input.value="synthetic-"+"x".repeat(48);fire(input,"input");await settle(4);expect(button("Save credential").disabled).toBe(false);
 fire(button("Save credential"),"click");await settle(16);
 const writes=requestLog.filter(r=>r.method==="PUT");expect(writes).toHaveLength(1);expect(writes[0]).toMatchObject({url:"/ui/claude-credentials",body:{profile:"spare",revision:0,kind:"api-key"}});
 expect(input.value).toBe("");expect(text()).toContain("Saved · not verified");expect(text()).not.toContain(writes[0].body.value);
});
it.each(["en", "zh-TW"])("shows one saved status and one completion action for each method in %s", async language => {
 i18n.setLang(language, {store:false});
 for (const method of ["oauth", "api"]) {
  await p.unmount();
  let closed = false;
  await mount(method, () => { closed = true; });
  const input = p.root.querySelector("#claudeCredentialSecret") as any;
  input.value = "synthetic-credential-for-tests";
  fire(input, "input");
  await settle(4);
  fire(button(language === "en" ? "Save credential" : "儲存憑證"), "click");
  await settle(12);
  expect(p.root.querySelectorAll('[role="status"]')).toHaveLength(1);
  expect(text()).toContain(language === "en" ? "first successful model request" : "第一次成功的模型請求");
  expect(text().includes("2026")).toBe(method === "oauth");
  expect(text().includes(language === "en" ? "one year from creation" : "。setup-token 通常自建立之日起有效一年")).toBe(method === "oauth");
  expect(p.root.querySelector("#claudeCredentialSecret")).toBeFalsy();
  fire(button(language === "en" ? "Done" : "完成"), "click");
  expect(closed).toBe(true);
 }
});
it.each(["before", "after"])("keeps the next account editable when a PUT finishes %s the profile switch", async timing => {
 let finish!: () => void;
 const saved = new Promise<void>(resolve => { finish = resolve; });
 const writes: string[] = [];
 globalThis.fetch = (async (_url, init) => {
  if (init?.method !== "PUT") return Response.json({credential:null});
  writes.push(JSON.parse(String(init.body)).profile);
  await saved;
  return Response.json({credential:{kind:"api-key", revision:1}, pending:["first-agent"]});
 }) as typeof fetch;
 await mount("api");
 const input = p.root.querySelector("#claudeCredentialSecret") as any;
 input.value = "synthetic-credential-for-tests";
 fire(input, "input");
 await settle(4);
 fire(button("Save credential"), "click");
 await settle(4);
 expect(writes).toEqual(["spare"]);
 if (timing === "before") {
  finish();
  await settle(12);
  expect(text()).toContain("first-agent");
  expect(button("Done")).toBeTruthy();
 }
 await p.mount(h(C.ClaudeCredentialsDialog,{profile:"second",initial:"oauth"}));
 await settle(12);
 if (timing === "after") {
  finish();
  await settle(12);
 }
 expect(text()).toContain("second");
 expect(button("Get a token for me")).toBeTruthy();
 expect(text()).not.toContain("first-agent");
 expect(button("Done")).toBeFalsy();
 const next = p.root.querySelector("#claudeCredentialSecret") as any;
 expect(next.value).toBe("");
 next.value = "another-synthetic-credential";
 fire(next, "input");
 await settle(4);
 expect(button("Save credential").disabled).toBe(false);
});
it("method switch, close and unmount clear a typed value without sending it",async()=>{
 let closed=0;await mount("oauth",()=>closed++);let input=p.root.querySelector('input[type="password"]') as any;input.value="synthetic-"+"x".repeat(48);
 fire([...p.root.querySelectorAll("input")].find((el:any)=>el.value==="api"),"change");await settle(8);expect(input.value).toBe("");
 input=p.root.querySelector('input[type="password"]') as any;input.value="synthetic-"+"x".repeat(48);fire(button("Cancel"),"click");expect(input.value).toBe("");expect(closed).toBe(1);
 await p.unmount();await mount("api");input=p.root.querySelector('input[type="password"]') as any;input.value="synthetic-"+"x".repeat(48);await p.unmount();expect(input.value).toBe("");expect(requestLog.every(r=>r.method==="GET")).toBe(true);
});
it("local authority refusal is actionable and performs no write",async()=>{
 failure="credential_local_verified_required";await mount("api");expect(text()).toContain("local dashboard");expect(text()).toContain("verify");expect(requestLog.every(r=>r.method==="GET")).toBe(true);
});
it("managed rows suppress a prior identity, subscription meters and keep-alive even with stale metadata",async()=>{
 const A=await import("/ui/js/accounts-view.js"),S=await import("/ui/js/backend-signin.js");
 const row={scope:{kind:"host"},backend:"claude-code",profile:"spare",state:"usable",signIn:true,credential:{source:"managed",kind:"setup-token",revision:1},identity:{maskedEmail:"old@example.com",plan:"max"},usageGroups:[{windows:[{kind:"weekly",percent:42}]}],keepAlive:{enabled:true},usedBy:{agents:[],classic:[],fleetDefault:false}};
 const view={clis:[{backend:"claude-code",profiles:true,installed:true,agents:[],rows:[row]}]};(globalThis as any).fetch=async(url:string)=>({ok:true,status:200,json:async()=>String(url).startsWith("/ui/accounts")?view:{selected:[],pending:[],login:null,targets:[]}});
 A.accountsStore.set({loaded:true,failed:false,view});S.signInStore.set({loaded:true,targets:[],login:null});
 await p.mount(h(A.AccountsView,{instances:{}}));await settle(8);expect(text()).toContain("Subscription token");expect(text()).toContain("Saved · not verified");expect(text()).not.toContain("old@example.com");expect(text()).not.toContain("42%");expect(text()).not.toContain("Keep sign-in alive");
});

it("a local Subscription selection binds its source before continuing the original sign-in flow",async()=>{
 let continued=0;await p.mount(h(C.ClaudeCredentialsDialog,{profile:"spare",continueSubscription:()=>continued++,onClose:()=>{}}));await settle(10);
 fire(button("Continue to sign in"),"click");await settle(4);expect(continued).toBe(1);expect(requestLog.filter(r=>r.method==="POST")).toEqual([{url:"/ui/claude-credentials",method:"POST",body:{profile:"spare",revision:0,source:"subscription",confirm:true}}]);
 expect(C.credentialError("credential_session-changed")).toContain("verify");
});

it.each([true, false])("offers a replacement for an expired named account with its current revision (helper only %s)", async setupTokenOnly => {
 const credential = { source: "managed", kind: "setup-token", revision: 7, state: "needs-replacement" };
 const row = { scope: { kind: "host" }, profile: "spare", state: "not_signed_in", reconnect: true, credential };
 (globalThis as any).fetch = async (url:string, options:any = {}) => {
   const method = options.method || "GET";
   requestLog.push({ url, method, body: options.body ? JSON.parse(options.body) : null });
   const data = url === "/ui/accounts" ? { clis: [{ backend: "claude-code", rows: [row] }] }
     : method === "GET" ? { credential, setupTokenOnly } : { login: { phase: "failed" } };
   return { ok: true, status: 200, json: async () => data };
 };
 await mount("oauth");
 const get = button("Get a token for me");
 expect(get.disabled).toBe(false);
 expect(!!p.root.querySelector("#claudeCredentialSecret")).toBe(!setupTokenOnly);
 fire(get, "click"); await settle(8);
 expect(requestLog.filter(r => r.method === "POST")).toEqual([{
   url: "/ui/claude-credentials/setup-token", method: "POST", body: { operation: "start", profile: "spare", revision: 7 }
 }]);
});

it.each([
 ["remote", "Open the dashboard on the computer running AgEnD to get a token.", "請在執行 AgEnD 的電腦上開啟儀表板，才能取得權杖。"],
 ["verify", "Authorize this browser, then try again to get a token.", "請先授權這個瀏覽器，再取得權杖。"],
 ["unavailable", "AgEnD couldn’t read this account. Try again.", "AgEnD 無法讀取這個帳號。請再試一次。"],
])("explains a disabled setup-token action for %s with no start", async (mode, en, zh) => {
 const row = { scope: { kind: "host" }, profile: "spare", state: "not_signed_in", reconnect: true };
 (globalThis as any).fetch = async (url:string, options:any = {}) => {
   requestLog.push({ url, method: options.method || "GET", body: null });
   if (url === "/ui/accounts") return { ok: true, json: async () => ({ clis: [{ backend: "claude-code", rows: [row] }] }) };
   return { ok: false, status: mode === "unavailable" ? 503 : 403, json: async () => ({
     error: mode === "unavailable" ? "credential_unavailable" : "credential_local_verified_required",
     verificationRequired: mode === "verify",
   }) };
 };
 for (const lang of ["en", "zh-TW"]) {
   i18n.setLang(lang, { store: false });
   await mount("oauth");
   const get = button(lang === "en" ? "Get a token for me" : "幫我取得權杖");
   expect(get.disabled).toBe(true);
   expect(p.root.querySelector("#" + get.getAttribute("aria-describedby"))?.textContent).toBe(lang === "en" ? en : zh);
   fire(get, "click"); await settle(4);
   expect(requestLog.every(r => r.method === "GET")).toBe(true);
   await p.unmount();
 }
});
