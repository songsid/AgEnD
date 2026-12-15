import { describe, expect, it, vi, afterEach } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import Database from "better-sqlite3";
import { latestOpenCodeLimit, openCodeLimit, openCodePaneLimit } from "../src/opencode2-quota.js";
import { readPauseReason, writePausedMarker } from "../src/pause-marker.js";
import { page, settle, h } from "./helpers/app-harness.js";

// OpenCode 2.5.1 provider error and terminal wrapping, with no session or account data.
const error = { type:"provider.quota", status:402, message:"You've reached your monthly Google AI Ultra allowance in third-party apps. Switch to a Gemini API key (https://aistudio.google.com/apikey) or wait for it to reset. Learn more: https://ai.dev/connect" };
const pane = "Error: " + error.message.replace("(https:", "(\n     https:") + `
  ┃
  ┃
  ┃  Build · Gemini 4 Neon Google AI Ultra plan
  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀
  ~/sample:master  30.3K (3%)  ctrl+p commands`;
let root: string | undefined;
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();if(root)rmSync(root,{recursive:true,force:true});root=undefined});
function fixture(){
  root=mkdtempSync(join(tmpdir(),"oc2-limit-"));
  vi.stubEnv("XDG_DATA_HOME",root);
  mkdirSync(join(root,"opencode"));
  const file=join(root,"opencode","opencode.db");
  const db=new Database(file);
  db.exec("CREATE TABLE session_message (session_id TEXT, seq INTEGER PRIMARY KEY, type TEXT,time_created INTEGER,data TEXT)");
  const put=db.prepare("INSERT INTO session_message VALUES(?,NULL,?,?,?)");
  return {db, put:(id:string,type:string,at:number,data:object)=>put.run(id,type,at,JSON.stringify(data))};
}
async function monitor(launch = "opencode2"){
   const {Daemon}=await import("../src/daemon.js"),{InstanceLifecycle}=await import("../src/instance-lifecycle.js");
   const {OpenCode2Backend}=await import("../src/backend/opencode2.js");
   const logger=(await import("pino")).default({level:"silent"});
   const backend=new OpenCode2Backend(root!);vi.spyOn(backend,"getSessionId").mockReturnValue("a");
   const cfg={working_directory:root,backend:"opencode2",hang_detector:{enabled:false,timeout_minutes:10,idle_debounce_ms:10},context_guardian:{grace_period_ms:600000,max_age_hours:0},restart_policy:{max_retries:0,backoff:"linear",reset_after:0,health_check_interval_ms:1000}};
   const d:any=new Daemon("sample",cfg as any,root!,false,backend,undefined,logger as any);
   const ctx:any={logger,fleetConfig:{instances:{sample:cfg},defaults:{}},getInstanceDir:()=>root,notifyInstanceTopic:vi.fn(),clearCancelButton:vi.fn(),webhookEmit:vi.fn(),stopStatuslineWatcher:vi.fn(),startStatuslineWatcher:vi.fn(),isPlannedRestart:()=>false};
   const life:any=new InstanceLifecycle(ctx);
   life.daemons.set("sample",d);
   life.attachIncidentHandlers("sample",d,{backend:launch,profile:null});
   d.lastSpawnAt=1;
   const sample=(state:string)=>d.applyInstanceStateSnapshot({state,observedAt:Date.now(),stateChangedAt:Date.now(),unchangedForMs:0},pane);
   return {d,ctx,life,sample};
}
describe("OpenCode 2 terminal limits",()=>{
 it("reads only the newest failed idle record for the live session and spawn",()=>{
  const {db,put}=fixture();
  try{
   put("a","assistant",2,{error});
   expect(latestOpenCodeLimit("a",1)).toBeNull();
   put("a","idle",3,{outcome:"failed",error});
   put("b","idle",4,{outcome:"failed",error:{type:"provider.http",status:429}});
   expect(latestOpenCodeLimit("a",1)).toBe("opencode2_ultra");
   expect(latestOpenCodeLimit("a",4)).toBeNull();
   expect(latestOpenCodeLimit("b",1)).toBe("opencode2_rate");
   put("a","user",5,{error,outcome:"failed"});
   expect(latestOpenCodeLimit("a",1)).toBeNull();
   put("a","idle",6,{outcome:"success",error});
   expect(latestOpenCodeLimit("a",1)).toBeNull();
  }finally{db.close()}
 });
 it("distinguishes generic limits and ignores unrelated provider failures",()=>{
  for(const message of ["Rate limit exceeded","Too many requests","HTTP 429"]){
   expect(openCodeLimit({type:"provider.error",message})).toBe("opencode2_rate");
   expect(openCodePaneLimit(pane.replace(/Error:[\s\S]+?connect/,"Error: "+message))).toBe("opencode2_rate");
  }
  expect(openCodeLimit({...error,status:429})).toBe("opencode2_rate");
  expect(openCodeLimit({...error,message:"quota"})).toBe("opencode2_rate");
  expect(openCodeLimit({type:"provider.auth",status:401})).toBeNull();
  expect(openCodeLimit({type:"user",status:429})).toBeNull();
 });
 it("recognizes the wrapped monthly error but ignores busy, quoted and historical rows",()=>{
  expect(openCodePaneLimit(pane)).toBe("opencode2_ultra");
  expect(openCodePaneLimit(pane.replace("Switch to a Gemini API key","Switch to\na Gemini\nAPI key"))).toBeNull();
  for(const text of ["> "+pane,pane.replace("ctrl+p","esc interrupt  ctrl+p"),pane.replace("connect","connect\nLater answer"),pane.replace("┃","┃ draft")])expect(openCodePaneLimit(text)).toBeNull();
 });
 it("keeps a newer successful turn authoritative over a stale pane error",async()=>{
  const {db,put}=fixture();
  try {
   const {d,sample}=await monitor();
   const incident=vi.fn();d.on("pty_error",incident);
   put("a","idle",2,{outcome:"failed",error});
   put("a","idle",3,{outcome:"success"});
   sample("working");sample("idle");
   expect(incident).not.toHaveBeenCalled();
  }finally{db.close()}
 });
 it("requires a working edge for pane fallback when the store is unreadable",async()=>{
  fixture().db.close();
  vi.stubEnv("XDG_DATA_HOME",join(root!,"missing"));
  const {d,sample}=await monitor();
  const incident=vi.fn();d.on("pty_error",incident);
  d.instanceState="idle";
  expect(latestOpenCodeLimit("a",1)).toBeUndefined();
  sample("idle");
  expect(incident).not.toHaveBeenCalled();
  sample("working");sample("idle");
  expect(incident).toHaveBeenCalledWith(expect.objectContaining({openCodeLimit:"opencode2_ultra"}));
 });
 it("emits only once across two working-to-idle edges before the pause completes",async()=>{
  const {db,put}=fixture();
  try {
   const {d,sample}=await monitor();
   const incident=vi.fn();d.on("pty_error",incident);
   // Keep the daemon active, so neither isPaused nor the idle throttle can suppress the repeat.
   d.pause=vi.fn(async()=>{});d.requestPauseWhenIdle=vi.fn();
   put("a","idle",2,{outcome:"failed",error});
   sample("working");sample("idle");
   sample("working");sample("idle");
   expect(incident).toHaveBeenCalledTimes(1);
   expect(d.pause).toHaveBeenCalledTimes(1);
  }finally{db.close()}
 });
 it("ignores a replaced daemon and keeps other launches on their normal quota policy",async()=>{
  fixture().db.close();
  const event={name:"sample",type:"quota",action:"pause",openCodeLimit:"opencode2_ultra",message:"limit"};
  const stale=await monitor();
  const replacement={pause:vi.fn(),isPaused:false};
  stale.life.daemons.set("sample",replacement);
  stale.d.emit("pty_error",event);
  expect(replacement.pause).not.toHaveBeenCalled();
  const other=await monitor("opencode");
  other.d.pause=vi.fn(async()=>{other.d.pauseWakeState="paused"});
  other.d.emit("pty_error",event);
  expect(other.d.pause).toHaveBeenCalledWith("quota");
 });
 it("passes through the real daemon and lifecycle once and retains the reason for restart",async()=>{
  const {db,put}=fixture();
  try {
   const {d,ctx,life,sample}=await monitor();
   d.pause=vi.fn(async(reason:any)=>{writePausedMarker(root!,Date.now(),reason);d.pauseWakeState="paused"});
   put("a","idle",2,{outcome:"failed",error});
   sample("working");expect(d.pause).not.toHaveBeenCalled();sample("idle");sample("idle");
   await vi.waitFor(()=>expect(d.pause).toHaveBeenCalledTimes(1));
   expect(readPauseReason(root!)).toBe("opencode2_ultra");
   await expect(d.wake()).rejects.toThrow();
   life.daemons.delete("sample");
   // Marker-only restart isolates the lifecycle check from the daemon's own guard.
   const {WakeCoordinator}=await import("../src/wake-coordinator.js");
   const {t}=await import("../src/locale.js");
   const coordinator=new WakeCoordinator({
    mode:()=>"wake_only",isPaused:(name:string)=>life.isPaused(name),notAcceptingReason:()=>null,
   } as any);
   ctx.startPersistedPausedInstance=vi.fn(async()=>{life.daemons.set("sample",{isPaused:false})});
   for(const reason of ["message","schedule","coordinator"]){
    await expect(life.wake("sample",100,undefined,{reason})).rejects.toThrow(t("opencode2.wake_limit"));
    expect(readPauseReason(root!)).toBe("opencode2_ultra");
    expect(coordinator.blocksClaim("sample")).toBe(true);
   }
   expect(ctx.startPersistedPausedInstance).not.toHaveBeenCalled();
   await life.wake("sample",100,undefined,{reason:"operator"});
   expect(ctx.startPersistedPausedInstance).toHaveBeenCalledOnce();
   expect(readPauseReason(root!)).toBeNull();
   expect(coordinator.blocksClaim("sample")).toBe(false);
  }finally{db.close()}
 });
});

it("shows a persisted limit on the status row, Needs you and the Google usage card, then clears on wake", async()=>{
 const { FleetManager } = await import("../src/fleet-manager.js");
 const { deriveNeedsYou } = await import("../src/needs-you.js");
 const { clearPausedMarker } = await import("../src/pause-marker.js");
 root=mkdtempSync(join(tmpdir(),"oc2-panel-"));
 const fm:any=new FleetManager(root);
 fm.fleetConfig={instances:{sample:{backend:"opencode2"}},defaults:{}};
 const dir=fm.getInstanceDir("sample");
 writePausedMarker(dir,Date.now(),"opencode2_ultra");
 const needs=()=>deriveNeedsYou({prompts:[],deliveries:[],tasks:[],backendSignIns:[],instances:fm.needsYouInstances(),ownerOf:()=>"tg"} as any);
 expect(needs()).toContainEqual(expect.objectContaining({reason:"usage_limit",detail:"Google AI Ultra"}));
 const p=page({url:"http://localhost/ui/needs"});
 try{
  vi.stubGlobal("fetch",async()=>({ok:true,status:200,json:async()=>({})}));
  const i18n=await import("/assets/app-i18n.js"),app=await import("/assets/app-store.js");
  const nav=await import("/assets/instance-nav.js");
  const ui=await import("/assets/usage-dialog.js");
  const N=await import("/ui/js/panel-needs.js");
  const it={name:"sample",status:"paused",...fm.instancePresentation("sample")};
  const rows=fm.withOpenCodeAllowance([]);
  expect(rows).toHaveLength(1);
  app.appStore.set({ready:true,needsLoaded:true,proposals:[],instances:[it],needs:needs()});
  for(const [lang,status,cap] of [["en","Paused · usage limit","monthly allowance used up"],["zh-TW","已暫停 · 額度用完","每月額度已用完"]]){
   i18n.setLang(lang,{store:false});
   expect(nav.dotLabel(nav.dotState(it,null,true))).toBe(status);
   expect(nav.instanceTooltip(it)).toContain(status);
   await p.mount(h(N.NeedsPanel,{route:{panel:"needs"},navKey:"needs:|1|"+lang}));await settle(6);
   expect(p.root.textContent).toContain("Google AI Ultra");await p.unmount();
   await p.mount(h(ui.CompactRow,{p:rows[0],onExpand:()=>{}}));await settle(4);
   expect(p.root.textContent).toContain(cap);await p.unmount();
  }
  writePausedMarker(dir,Date.now(),"opencode2_rate");
  expect(fm.withOpenCodeAllowance([])).toHaveLength(0);
  clearPausedMarker(dir);
  expect(needs().some(item=>item.reason==="usage_limit")).toBe(false);
  expect(fm.instancePresentation("sample").quota_paused).toBeUndefined();
 }finally{p.restore()}
});
