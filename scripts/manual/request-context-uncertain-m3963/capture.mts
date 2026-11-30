/**
 * M-3963 captures: Settings → Access & security with about 60 earlier unconfirmed results, shaped like a long-running
 * Fleet (own-agent schedules, a self-send, AgEnD's own notices, steers, sends, a broadcast). Synthetic agent names.
 *
 * The status is the REAL server's: a scratch outbox is seeded and read through the real request-context controller
 * (FleetManager.requestContextBlockers), then served to the real web UI by the inert web fixture. Lifecycle and change
 * ports refuse; nothing is started (no CLI, tmux, provider or installer). Run it against a checkout of the base commit
 * for the before frames (STATES=settings).
 *   REPO=<checkout> OUT=<dir> PW_DIR=<dir with playwright-core> [CHROME=<path>] [MATRIX=full|quick] [STATES=settings,ack-all,needs]
 *   npx tsx scripts/manual/request-context-uncertain-m3963/capture.mts
 */
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {bootFixture,matrix,caseName,shotPath} from "../smoke-fixture/index.mts";
const REPO=process.env.REPO!,OUT=process.env.OUT!,name="request-context-uncertain-m3963";
if(!REPO||!OUT)throw Error("REPO and OUT required");
// locked: as 2.4.0 serves it (this version can't turn it on). The other states show the same status once it can.
const STATES=new Set((process.env.STATES??"locked,settings,ack-all,needs").split(","));
const receipt:any={sourceHead:execFileSync("git",["-C",REPO,"rev-parse","HEAD"],{encoding:"utf8"}).trim(),
 scope:"Real server status from a seeded scratch outbox (59 synthetic earlier uncertain deliveries), rendered by the real web UI; lifecycle and changes refused.",checks:[],pictures:[]};
const check=(label:string,ok:boolean)=>{receipt.checks.push({label,ok});if(!ok)throw Error(label);};
// Prism #4638: the frames must come from the recorded commit, not a working tree around it. Refuse uncommitted source
// (evidence output aside), and record each served or imported file's hash so a reader can match the bytes.
const dirty=execFileSync("git",["-C",REPO,"status","--porcelain","--","src","scripts"],{encoding:"utf8"}).trim();
receipt.sourceClean=dirty==="";
if(!receipt.sourceClean&&process.env.ALLOW_DIRTY!=="1")throw Error(`uncommitted source under ${REPO}; commit first:\n${dirty}`);
// Entries, not a {path: hash} map: a hash keyed by a path containing "api" reads as a generic API key to gitleaks.
receipt.sourceFiles=["src/ui/request-context-control.js","src/ui/shared/app.css","src/fleet-manager.ts","src/delivery-outbox.ts","src/request-context-control-api.ts","src/settings-effect.ts","src/locale.ts"]
 .map(file=>{try{return {file,sha256:createHash("sha256").update(readFileSync(join(REPO,file))).digest("hex")};}catch{return {file,sha256:null};}});
const NAMES:Record<string,string>={atlas:"Atlas Lead Agent",beacon:"Beacon",juniper:"Juniper",delta:"Delta",ember:"Ember"};
// The fixture sets its scratch AGEND_HOME before the product is imported; the product is imported only after it.
const fx=await bootFixture({port:0,classic:false,host:true,roster:[{name:"general",displayName:"General",backend:"mock"},...Object.entries(NAMES).map(([name,displayName])=>({name,displayName,backend:"claude-code"}))]});

async function realView(){
 const {FleetManager}=await import(REPO+"/src/fleet-manager.ts");
 const {RequestContextReferenceMap}=await import(REPO+"/src/request-context-fence.ts");
 const {RequestContextPendingWork}=await import(REPO+"/src/request-context-pending-work.ts");
 const {SettingsExecution}=await import(REPO+"/src/settings-transaction.ts");
 const {acquireFleetLock,setProcessFleetLock,releaseProcessFleetLock}=await import(REPO+"/src/fleet-lock.ts");
 const home=mkdtempSync(join(tmpdir(),"m3963-outbox-")),quiet=()=>{};
 setProcessFleetLock(acquireFleetLock(home));
 const m:any=Object.assign(Object.create(FleetManager.prototype),{dataDir:home,configPath:join(home,"fleet.yaml"),managerBootId:"capture-manager",
  fleetConfig:{instances:Object.fromEntries(Object.entries(NAMES).map(([id,display_name])=>[id,{display_name}])),defaults:{}},
  // One agent still working (the user's screenshot showed its line cut off at the right edge).
  // Two agents still held (the user's screenshot showed this line cut off at the right edge): one replying, one stopped.
  lifecycle:{daemons:new Map([["atlas",{requestContextLaunchObservation:()=>({observation:{processStatus:"running",executionState:"busy"},pendingCalls:0,responseWaiters:0,queuedInputs:0,transcriptOpen:true,starting:false,stopping:false})}],
   ["ember",{requestContextLaunchObservation:()=>({observation:{processStatus:"stopped",executionState:"idle"},pendingCalls:0,responseWaiters:0,queuedInputs:0,transcriptOpen:false,starting:false,stopping:false})}]])},requestContextPendingWork:new RequestContextPendingWork(),requestContextFleetCalls:new RequestContextReferenceMap((row:any)=>row.root,(_row:any,id:string)=>id),instanceIpcClients:new Map(),
  requestContextRetirementProofs:new Map(),requestContextRootRetired:()=>false,requestContextCutoverErrors:[],settingsRuntimeRevision:0,
  logger:{info:quiet,warn:quiet,error:quiet,debug:quiet},emitSseEvent:quiet,needsYou:{poke:quiet},scheduleDeliveryOutboxPump:quiet,
  initializeWorkingRecovery:quiet,sweepContactAuthorizationOutcomes:quiet,createWakeCoordinator:()=>({start(){},kick(){}}),
  requestContextActivationLease:()=>({current:()=>true,release:quiet}),postFleetSecurityNotice:quiet,
  adapters:new Map(),worlds:new Map(),contactDefaultApprovers:()=>[],getDeliveryEpoch:()=>0});
 try{
  m.ensureDeliveryOutbox();const box=m.deliveryOutbox,db=box.db;let n=0;
  const seed=(source:string,target:string,count:number,kind:string,schedule=false,prefix="")=>{for(let i=0;i<count;i++){
   const op=`capture-${++n}`,row=box.admit({operationId:op,sourceKey:schedule?`schedule:${op}`:prefix+op,sourceInstance:source,sourceDaemonBootId:"old-boot",targetInstance:target,kind,payload:{content:"Synthetic earlier message"}}).delivery;
   db.prepare("UPDATE deliveries SET state='uncertain',finished_at=? WHERE delivery_id=?").run(new Date(Date.UTC(2026,8,29,6)+n*86400_000).toISOString(),row.deliveryId);}};
  seed("atlas","atlas",8,"raw_paste",true);seed("beacon","beacon",7,"raw_paste",true);seed("juniper","juniper",6,"raw_paste",true);seed("delta","delta",1,"fleet_inbound");
    // AgEnD's own delivery-outcome notice (skips) and a task-board notice quoting another agent (holds, Fable #4638).
  seed("agend-system","atlas",1,"delivery_outcome_notice",false,"failure-notice:");seed("agend-system","beacon",1,"system_notice",false,"task-board:");
  seed("atlas","beacon",5,"steer");seed("beacon","juniper",4,"steer");seed("juniper","atlas",3,"steer");seed("delta","atlas",2,"steer");
  seed("atlas","juniper",4,"fleet_inbound");seed("beacon","atlas",3,"fleet_inbound");seed("juniper","delta",2,"fleet_inbound");seed("ember","atlas",2,"fleet_inbound");seed("delta","beacon",2,"fleet_inbound");
  seed("atlas","ember",3,"broadcast");seed("atlas","beacon",3,"raw_paste",true);seed("beacon","delta",2,"raw_paste",true);
  receipt.seeded=n;
  const execution=new SettingsExecution({current:()=>true,snapshot:()=>"stable"});
  try{return m.requestContextControl.read({binding:"capture-owner",verified:true,person:{platform:"host",adapterId:"host",userId:"operator",label:"Operator"},execution,current:()=>true});}
  finally{execution.close();}
 }finally{clearTimeout(m.requestContextDrainTimer);clearInterval(m.requestContextCollectionTimer);clearInterval(m.replyObligationTimer);m.deliveryOutbox?.close();releaseProcessFleetLock();rmSync(home,{recursive:true,force:true});}
}
const view=await realView();
const uncertain=view.blockers.filter((b:any)=>/^legacy-uncertain/.test(b.id));
receipt.view={phase:view.phase,blockers:view.blockers.length,uncertainLines:uncertain.length,counts:uncertain.map((b:any)=>b.count??1)};
console.log(JSON.stringify(receipt.view));

const actions:string[]=[];
for(const method of ["startInstance","stopInstance","restartInstance","reconcile","prepareRequestContextFirstOnAssembly","stopRequestContextWork"])
 fx.fm[method]=()=>{actions.push(method);throw Error("Lifecycle port refused in web capture");};
let served:any=view;
fx.fm.requestContextControl={principal:(req:any,url:any)=>fx.fm.requestContextControlPrincipal(req,url),snapshot:()=>structuredClone(served),read:()=>structuredClone(served),recheck:()=>structuredClone(served),permitContinuation:()=>true,
 change:()=>{actions.push("control-change");throw Error("Changes refused in web capture");}};
const pictures:string[]=[];
// The settings page scrolls inside its own pane, which clips an element capture at the viewport: grow the viewport to
// the element's full height first, so the frame shows the whole card (its last lines and buttons included).
const take=async(page:any,locator:any,c:any,state:string)=>{
 const height=await locator.evaluate((el:any)=>Math.ceil(el.getBoundingClientRect().height));
 await page.setViewportSize({width:c.device==="phone"?390:1366,height:Math.max(c.device==="phone"?844:900,height+400)});
 await locator.scrollIntoViewIfNeeded();const path=shotPath(name,c,state);await locator.screenshot({path});pictures.push(path);
 await page.setViewportSize({width:c.device==="phone"?390:1366,height:c.device==="phone"?844:900});
};
try{
 for(const c of matrix()){
  const tag=caseName(c),{ctx,page}=await fx.page(c,{host:true,path:"/settings/access"}),errors:string[]=[];
  page.on("pageerror",(e:any)=>errors.push(String(e)));
  try{
   if(STATES.has("locked")){
    served=view;await page.reload();const locked=page.locator("#request-context");
    await locked.getByText(c.lang==="en"?"can't be turned on in this version yet":"這一版還不能開啟",{exact:false}).waitFor();
    check(`${tag}: locked lists no prerequisites`,process.env.BASE==="1"||view.enableUnavailable!==true||await locked.locator(".request-context-blocked").count()===0&&await locked.getByRole("button").count()===0);
    await take(page,locked,c,"locked");
   }
   served={...view,enableUnavailable:false};await page.reload();const card=page.locator("#request-context");
   await card.getByRole("button",{name:c.lang==="en"?"Acknowledge":"確認已看過",exact:true}).first().waitFor();
   await card.scrollIntoViewIfNeeded();
   // The user's screenshot had a line cut off at the right edge: every text line and button stays inside the card.
   const overflow=await card.evaluate((root:any)=>{const edge=root.getBoundingClientRect().right+0.5;
    return [...root.querySelectorAll("p,li,span,button,a")].filter((el:any)=>el.getBoundingClientRect().right>edge||el.scrollWidth>el.clientWidth+1&&getComputedStyle(el).overflow!=="visible").map((el:any)=>el.textContent.trim().slice(0,60));});
   receipt.overflow=(receipt.overflow??{});receipt.overflow[tag]=overflow;
   // Every common window width, not just the two capture sizes.
   for(const width of [320,360,414,600,768,900,1024,1180,1280,1440,1600,1920]){
    await page.setViewportSize({width,height:900});await page.waitForTimeout(50);
    const cut=await card.evaluate((root:any)=>{const box=root.getBoundingClientRect(),vw=document.documentElement.clientWidth;
     return [...root.querySelectorAll("p,li,span,button,a")].filter((el:any)=>{const r=el.getBoundingClientRect();return r.width>0&&(r.right>box.right+0.5||r.right>vw+0.5);}).map((el:any)=>el.textContent.trim().slice(0,60));});
    if(cut.length)receipt.overflow[`${tag}@${width}`]=cut;
   }
   await page.setViewportSize({width:c.device==="phone"?390:1366,height:c.device==="phone"?844:900});
   if(process.env.EXPECT_OVERFLOW!=="1")check(`${tag}: nothing runs past the card's right edge at any width`,Object.keys(receipt.overflow).every(k=>!k.startsWith(tag)||!receipt.overflow[k].length));
   if(process.env.EXPECT_OVERFLOW!=="1")check(`${tag}: nothing runs past the card's right edge`,overflow.length===0);
   if(STATES.has("settings"))await take(page,card,c,"settings");
   if(STATES.has("ack-all")){
    const all=card.getByRole("button",{name:c.lang==="en"?/^Acknowledge all \(\d+\)$/:/^全部確認已看過（\d+ 則）$/});
    check(`${tag}: one Acknowledge all`,await all.count()===1);
    await all.click();const dialog=page.getByRole("dialog");await dialog.waitFor();
    check(`${tag}: the confirm keeps the result unknown`,(await dialog.innerText()).includes(c.lang==="en"?"AgEnD couldn't confirm these messages were received.":"AgEnD 無法確認這些訊息是否已收到。"));
    await take(page,dialog,c,"ack-all-confirm");await page.keyboard.press("Escape");await dialog.waitFor({state:"hidden"});
   }
   if(STATES.has("needs")){
    served={...view,enableUnavailable:false,attempted:true};
    await page.goto(fx.base+"/ui/needs");const need=page.locator(".request-context-need").first();await need.waitFor();await take(page,need,c,"needs");
   }
   check(`${tag}: no page errors`,errors.length===0);
  }finally{await ctx.close();}
 }
 check("No lifecycle or change port called",actions.length===0);
}finally{
 receipt.pictures=pictures.map(path=>({file:path.split("/").at(-1),sha256:createHash("sha256").update(readFileSync(path)).digest("hex")}));
 mkdirSync(join(OUT,name),{recursive:true});writeFileSync(join(OUT,name,"receipt.json"),JSON.stringify(receipt,null,2)+"\n");await fx.close();
}
