/**
 * M-3965 captures: Settings → Access & security before the first On, with four agents still held: one replying, one
 * paused, one that stopped unexpectedly, and one idle whose last conversation's end has stayed unconfirmed for minutes.
 * Fable's call (A): the busy test is unchanged; the row names the way out through the existing lifecycle actions.
 * Prism on #4642: plus a ClassicBot room (in classicBot.yaml only) that stopped: Restart only, through /ui/restart; and an
 * open confirm whose offer a newer status withdraws (closed, nothing posted, a toast says why). Round 2: Drift stopped
 * but still holds work on a connected computer: no button, and its own line only says to wait for it (round 3). Synthetic agent names.
 *
 * The status is the REAL server's (FleetManager.requestContextBlockers through the real controller), served to the real
 * web UI by the inert web fixture. Lifecycle and change ports refuse; nothing is started, woken, stopped or restarted
 * (the confirms are opened and dismissed). Run it against a checkout of the base commit for the before frames
 * (BASE=1 STATES=settings).
 *   REPO=<checkout> OUT=<dir> PW_DIR=<dir with playwright-core> [CHROME=<path>] [MATRIX=full|quick] [STATES=locked,settings,restart-confirm,stop-confirm,room-confirm,withdrawn]
 *   npx tsx scripts/manual/request-context-agent-actions-m3965/capture.mts
 */
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {bootFixture,matrix,caseName,shotPath} from "../smoke-fixture/index.mts";
const REPO=process.env.REPO!,OUT=process.env.OUT!,name="request-context-agent-actions-m3965",BASE=process.env.BASE==="1";
if(!REPO||!OUT)throw Error("REPO and OUT required");
const STATES=new Set((process.env.STATES??"locked,settings,restart-confirm,stop-confirm,room-confirm,withdrawn").split(","));
const receipt:any={sourceHead:execFileSync("git",["-C",REPO,"rev-parse","HEAD"],{encoding:"utf8"}).trim(),
 scope:"Real server status (four held agents: replying, paused, stopped unexpectedly, unconfirmed end; and a stopped ClassicBot room) rendered by the real web UI; lifecycle and changes refused, confirms dismissed or withdrawn.",checks:[],pictures:[]};
const check=(label:string,ok:boolean)=>{receipt.checks.push({label,ok});if(!ok)throw Error(label);};
const dirty=execFileSync("git",["-C",REPO,"status","--porcelain","--","src","scripts"],{encoding:"utf8"}).trim();
receipt.sourceClean=dirty==="";
if(!receipt.sourceClean&&process.env.ALLOW_DIRTY!=="1")throw Error(`uncommitted source under ${REPO}; commit first:\n${dirty}`);
receipt.sourceFiles=["src/ui/request-context-control.js","src/ui/shared/app.css","src/fleet-manager.ts","src/daemon.ts","src/request-context-control-api.ts"]
 .map(file=>{try{return {file,sha256:createHash("sha256").update(readFileSync(join(REPO,file))).digest("hex")};}catch{return {file,sha256:null};}});
const NAMES:Record<string,string>={atlas:"Atlas Lead Agent",ember:"Ember",flint:"Flint",harbor:"Harbor",drift:"Drift"},ROOM={id:"cove",label:"Cove Room"};
const fx=await bootFixture({port:0,classic:false,host:true,roster:[{name:"general",displayName:"General",backend:"mock"},...Object.entries(NAMES).map(([name,displayName])=>({name,displayName,backend:"claude-code"}))]});

async function realView(){
 const {FleetManager}=await import(REPO+"/src/fleet-manager.ts");
 const {RequestContextReferenceMap}=await import(REPO+"/src/request-context-fence.ts");
 const {RequestContextPendingWork}=await import(REPO+"/src/request-context-pending-work.ts");
 const {SettingsExecution}=await import(REPO+"/src/settings-transaction.ts");
 const {acquireFleetLock,setProcessFleetLock,releaseProcessFleetLock}=await import(REPO+"/src/fleet-lock.ts");
 const {WindowsAgents}=await import(REPO+"/src/windows-agents.ts");
 // Drift's work on a connected computer, as the Windows owner records on disk would show it (read-only stub).
 const ownersOnDisk=WindowsAgents.requestContextOwnersOnDisk;
 WindowsAgents.requestContextOwnersOnDisk=()=>[{agentId:"w-drift",instance:"drift",requestId:"capture-r1",kind:"exec"}];
 const home=mkdtempSync(join(tmpdir(),"m3965-")),quiet=()=>{};
 setProcessFleetLock(acquireFleetLock(home));
 const held=(process:string,over:Record<string,unknown>={},observation:Record<string,unknown>={},quietMs:number|null=null)=>({
  requestContextLaunchObservation:()=>({observation:{processStatus:process,executionState:"idle",...observation},pendingCalls:0,responseWaiters:0,queuedInputs:0,transcriptOpen:false,starting:false,stopping:false,...over}),
  requestContextUnconfirmedEndQuietMs:()=>quietMs,getProcessStatus:()=>process});
 const m:any=Object.assign(Object.create(FleetManager.prototype),{dataDir:home,configPath:join(home,"fleet.yaml"),managerBootId:"capture-manager",
  fleetConfig:{instances:Object.fromEntries(Object.entries(NAMES).map(([id,display_name])=>[id,{display_name}])),defaults:{}},
  lifecycle:{daemons:new Map([
   ["atlas",held("running",{transcriptOpen:true},{executionState:"busy"})],   // replying: clears by itself, no button
   ["ember",held("stopped")],                                                 // paused (asleep)
   ["flint",held("crashed")],                                                 // stopped unexpectedly
   ["harbor",held("running",{transcriptOpen:true},{},10*60_000)],             // idle, end unconfirmed for ten minutes
   [ROOM.id,held("crashed")],                                                // a ClassicBot room (classicBot.yaml only) that stopped
   ["drift",held("crashed")]]),                                               // stopped, but its work on a connected computer goes on                                               // a ClassicBot room (classicBot.yaml only) that stopped
   isPaused:(id:string)=>id==="ember",wakeInFlight:()=>false},
  classicChannels:{getChannelIdByInstance:(id:string)=>id===ROOM.id?"channel-cove":undefined,getAll:()=>[{instanceName:ROOM.id,displayName:ROOM.label}],getBackendByInstance:()=>"claude-code"},
  instanceProcessStatus:new Map(),restartsInFlight:new Map(),stopsInFlight:new Map(),
  requestContextPendingWork:new RequestContextPendingWork(),requestContextFleetCalls:new RequestContextReferenceMap((row:any)=>row.root,(_row:any,id:string)=>id),instanceIpcClients:new Map(),
  requestContextRetirementProofs:new Map(),requestContextRootRetired:()=>false,requestContextCutoverErrors:[],settingsRuntimeRevision:0,
  logger:{info:quiet,warn:quiet,error:quiet,debug:quiet},emitSseEvent:quiet,needsYou:{poke:quiet},scheduleDeliveryOutboxPump:quiet,
  initializeWorkingRecovery:quiet,sweepContactAuthorizationOutcomes:quiet,createWakeCoordinator:()=>({start(){},kick(){},isWaking:()=>false}),
  requestContextActivationLease:()=>({current:()=>true,release:quiet}),postFleetSecurityNotice:quiet,
  adapters:new Map(),worlds:new Map(),contactDefaultApprovers:()=>[],getDeliveryEpoch:()=>0});
 try{
  m.ensureDeliveryOutbox();
  const execution=new SettingsExecution({current:()=>true,snapshot:()=>"stable"});
  try{return m.requestContextControl.read({binding:"capture-owner",verified:true,person:{platform:"host",adapterId:"host",userId:"operator",label:"Operator"},execution,current:()=>true});}
  finally{execution.close();}
 }finally{clearTimeout(m.requestContextDrainTimer);clearInterval(m.requestContextCollectionTimer);clearInterval(m.replyObligationTimer);m.deliveryOutbox?.close();releaseProcessFleetLock();rmSync(home,{recursive:true,force:true});WindowsAgents.requestContextOwnersOnDisk=ownersOnDisk;}
}
const view=await realView();
const busy=view.blockers.find((b:any)=>b.id==="busy");
receipt.view={phase:view.phase,canChange:view.canChange,busy:busy?.agents?.map((a:any)=>({id:a.id,reasons:a.reasons??[],actions:a.actions??[]}))};
console.log(JSON.stringify(receipt.view));
if(!BASE)check("the real server offers each held agent its way out",JSON.stringify(receipt.view.busy.map((a:any)=>[a.id,a.actions]))===JSON.stringify([["atlas",[]],["ember",["wake","stop"]],["flint",["start","stop"]],["harbor",["restart"]],["cove",["restart"]],["drift",[]]]));

const actions:string[]=[];
for(const method of ["startInstance","stopInstance","restartInstance","restartSingleInstance","wakeInstance","pauseInstance","reconcile","prepareRequestContextFirstOnAssembly"])
 fx.fm[method]=()=>{actions.push(method);throw Error("Lifecycle port refused in web capture");};
let served:any=view;
fx.fm.requestContextControl={principal:(req:any,url:any)=>fx.fm.requestContextControlPrincipal(req,url),snapshot:()=>structuredClone(served),read:()=>structuredClone(served),recheck:()=>structuredClone(served),permitContinuation:()=>true,
 change:()=>{actions.push("control-change");throw Error("Changes refused in web capture");}};
const pictures:string[]=[];
const take=async(page:any,locator:any,c:any,state:string)=>{
 const height=await locator.evaluate((el:any)=>Math.ceil(el.getBoundingClientRect().height));
 await page.setViewportSize({width:c.device==="phone"?390:1366,height:Math.max(c.device==="phone"?844:900,height+400)});
 await locator.scrollIntoViewIfNeeded();const path=shotPath(name,c,state);await locator.screenshot({path});pictures.push(path);
 await page.setViewportSize({width:c.device==="phone"?390:1366,height:c.device==="phone"?844:900});
};
const en=(c:any,a:string,b:string)=>c.lang==="en"?a:b;
try{
 for(const c of matrix()){
  const tag=caseName(c),{ctx,page}=await fx.page(c,{host:true,path:"/settings/access"}),errors:string[]=[],posted:string[]=[];
  page.on("pageerror",(e:any)=>errors.push(String(e)));
  page.on("request",(r:any)=>{if(r.method()==="POST"&&/\/(ui\/(start|stop|restart)|api\/settings\/instances)\//.test(r.url()))posted.push(r.url());});
  try{
   if(STATES.has("locked")){
    served=view;await page.reload();const locked=page.locator("#request-context");
    await locked.getByText(en(c,"can't be turned on in this version yet","這一版還不能開啟"),{exact:false}).waitFor();
    check(`${tag}: locked shows no list and no buttons`,BASE||view.enableUnavailable!==true||await locked.locator(".request-context-blocked").count()===0&&await locked.getByRole("button").count()===0);
    await take(page,locked,c,"locked");
   }
   served={...view,enableUnavailable:false};await page.reload();const card=page.locator("#request-context");
   await card.getByText("Atlas Lead Agent",{exact:false}).first().waitFor();await card.scrollIntoViewIfNeeded();
   if(!BASE){
    for(const label of [en(c,"Wake Ember","喚醒 Ember"),en(c,"Stop Ember","停止 Ember"),en(c,"Start Flint","啟動 Flint"),en(c,"Stop Flint","停止 Flint"),en(c,"Restart Harbor","重新啟動 Harbor"),en(c,"Restart Cove Room","重新啟動 Cove Room")])
     check(`${tag}: ${label}`,await card.getByRole("button",{name:label,exact:true}).count()===1);
    check(`${tag}: no Start, Stop or Wake for the room`,await card.getByRole("button",{name:/Cove/}).count()===1);
    check(`${tag}: the room's line`,await card.getByText(en(c,"Cove Room (a ClassicBot room) isn't running. Restart brings it back.","Cove Room（ClassicBot 房間）沒有在執行，按「重新啟動」就會恢復。"),{exact:true}).count()===1);
    check(`${tag}: no button for Drift; its own line says to wait for the connected computer`,await card.getByRole("button",{name:/Drift/}).count()===0&&
     (await card.innerText()).includes(en(c,"Work on a connected computer: Drift (not running). Wait for it to finish, then check again.","已連接的電腦上有工作：Drift（未在執行）。等工作結束後，再確認一次。")));
    check(`${tag}: no button for the agent that is replying`,await card.getByRole("button",{name:/Atlas/}).count()===0);
    const shown=await card.locator(".request-context-agent-list button").evaluateAll((els:any[])=>els.map(e=>e.textContent.trim()));
    check(`${tag}: the buttons show the verb only (user 12/2)`,JSON.stringify(shown)===JSON.stringify(c.lang==="en"?["Wake","Stop","Start","Stop","Restart","Restart"]:["喚醒","停止","啟動","停止","重新啟動","重新啟動"]));
   }
   const cut=await card.evaluate((root:any)=>{const box=root.getBoundingClientRect(),vw=document.documentElement.clientWidth;
    return [...root.querySelectorAll("p,li,span,button,a")].filter((el:any)=>{const r=el.getBoundingClientRect();return r.width>0&&(r.right>box.right+0.5||r.right>vw+0.5);}).map((el:any)=>el.textContent.trim().slice(0,60));});
   check(`${tag}: nothing runs past the card or window`,cut.length===0);
   if(STATES.has("settings"))await take(page,card,c,"settings");
   for(const [state,label,says] of [["restart-confirm",en(c,"Restart Harbor","重新啟動 Harbor"),en(c,"nothing is resent","不會重送任何訊息")],["stop-confirm",en(c,"Stop Flint","停止 Flint"),en(c,"no longer waits for it","不會再等它")],["room-confirm",en(c,"Restart Cove Room","重新啟動 Cove Room"),en(c,"its conversation is kept","對話紀錄會保留")]] as const){
    if(BASE||!STATES.has(state))continue;
    await card.getByRole("button",{name:label,exact:true}).click();const dialog=page.getByRole("dialog");await dialog.waitFor();
    check(`${tag}: ${state} says what it ends`,(await dialog.innerText()).includes(says));
    await take(page,dialog,c,state);await page.keyboard.press("Escape");await dialog.waitFor({state:"hidden"});
   }
   if(!BASE&&STATES.has("withdrawn")){
    // Prism on #4642: Harbor's end is confirmed while its Restart is open. The newer status arrives where the poll puts
    // it (the app store's request-context slot); the card closes the confirm, posts nothing, and says why.
    await card.getByRole("button",{name:en(c,"Restart Harbor","重新啟動 Harbor"),exact:true}).click();const dialog=page.getByRole("dialog");await dialog.waitFor();
    const newer={...view,enableUnavailable:false,revision:(view.revision??0)+1,blockers:view.blockers.map((b:any)=>b.id!=="busy"?b:{...b,
     labels:b.labels.filter((l:string)=>l!=="Harbor"),agents:b.agents.filter((a:any)=>a.id!=="harbor")})};
    await page.evaluate(async(v:any)=>{const {appStore}=await import("/assets/app-store.js" as any);appStore.set({requestContextCutover:v});},newer);
    await dialog.waitFor({state:"hidden"});
    const toast=page.locator(".toast").filter({hasText:en(c,"Nothing was done: Harbor's status changed, and this is no longer offered.","沒有執行：Harbor 的狀態已改變，這個動作已不再提供。")});
    await toast.waitFor();check(`${tag}: withdrawn closes the confirm and says why`,await card.getByRole("button",{name:/Harbor/}).count()===0);
    check(`${tag}: the reason is shown whole (not cut off)`,await toast.evaluate((el:any)=>el.scrollWidth<=el.clientWidth+1&&getComputedStyle(el).textOverflow!=="ellipsis"));
    // The whole window, so the toast shows where it really is (its corner), with the card's list scrolled into view.
    await card.locator(".request-context-agent-list").scrollIntoViewIfNeeded();
    await toast.evaluate((el:any)=>Promise.all(el.getAnimations().map((a:any)=>a.finished)));   // its fade-in done: the toast as it stays
    const path=shotPath(name,c,"withdrawn");await page.screenshot({path});pictures.push(path);
   }
   check(`${tag}: a dismissed confirm calls nothing`,posted.length===0);
   check(`${tag}: no page errors`,errors.length===0);
  }finally{await ctx.close();}
 }
 check("No lifecycle or change port called",actions.length===0);
}finally{
 receipt.pictures=pictures.map(path=>({file:path.split("/").at(-1),sha256:createHash("sha256").update(readFileSync(path)).digest("hex")}));
 mkdirSync(join(OUT,name),{recursive:true});writeFileSync(join(OUT,name,"receipt.json"),JSON.stringify(receipt,null,2)+"\n");await fx.close();
}
