// Dashboard state comparison. Run this same script in both trees. ONLY=cache,health selects a subset.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const out = process.env.OUT!, repo = process.env.REPO!;
// Paired trial: ONLY=phone-dark-zh-TW:cache,desk-light-en:stop-menu
const only = new Set((process.env.ONLY ?? "").split(",").map(s => s.trim()).filter(Boolean));
const version = readFileSync(join(repo, "src/ui/panel-settings.js"), "utf8").includes("confirmStopAgent") ? "after" : "before";
const home = mkdtempSync(join(out, "home-"));
for (const key of ["HOME", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME"]) {
  process.env[key] = join(home, key);
  mkdirSync(process.env[key]!);
}
const { bootFixture, matrix, caseName } = await import("../smoke-fixture/index.mts");
const fx = await bootFixture({port:Number(process.env.HP), host:true, classic:false, roster:[
  {name:"alpha",backend:"codex",status:"running"}, {name:"beta",backend:"codex",status:"stopped"}
]});
const now=Date.now(), stamp=new Date(now).toISOString();
const scanning={active:true,caughtUp:false,pendingBytes:0,pendingFiles:0};
const row={backends:["codex"],models:["demo"],profiles:["default"],flags:[],total:100,input:80,output:20,cacheRead:0,cacheWrite:0,requests:1,messages:1,amount:0,unpriced:[]};
const data:any={
 "/ui/tasks/board":{projects:[{id:1,name:"Demo",description:"",archived:false,sort:1,createdAt:stamp}],cards:[{id:"M-1",uuid:"u1",kind:"main",projectId:1,parentId:null,title:"Review draft",status:"review",assignee:"alpha",dispatcher:{kind:"person",name:"Ann"},confirmer:null,priority:"normal",size:null,needsReview:true,dependsOn:[],goal:"",scope:"",acceptance:[{text:"Check heading",done:false}],context:"",state:"",blockedReason:"",result:"",sort:1,createdBy:"Ann",version:3,createdAt:stamp,updatedAt:stamp,progress:{total:0,open:0,claimed:0,blocked:0,review:0,done:0},unmetDeps:[],commentCount:0,newCommentCount:0,lastComment:null}]},
 "/ui/cache":{window:"7d",pricesChecked:"2026-12-01",scanning,fleet:{expiryCost:0,saving:0,recommended:0,analysed:0,priced:true},instances:[{name:"Demo",backend:"codex",status:"no_data"}]},
 "/ui/usage-report":{group:"instance",pricesChecked:"2026-12-01",zone:"UTC",range:{kind:"7d",from:"2026-12-01",to:"2026-12-07"},scanning:{...scanning,active:false,caughtUp:true},daily:[],coverage:[],messagesDaily:[],notMeasured:[],shared:[],totals:{...row,total:200,requests:2,messages:2,priced:"partial",unpriced:["demo"]},rows:[{...row,key:"Example A"},{...row,key:"Example B",amount:null,unpriced:["demo"]}]},
 "/ui/host-health":{version:1,enabled:true,platform:"linux",state:"sampling",history:{state:"recording"},cpu:{sampledAt:now,status:"ok",value:{usedPercent:35,logicalCpus:4,loadAverage:[0.1,0.2,0.3]}},memory:{sampledAt:now,status:"ok",value:{totalBytes:16*1024**3,availableBytes:8*1024**3,pressure:"normal",swapTotalBytes:0,swapFreeBytes:0}},disks:{status:"unavailable",value:null}},
 "/ui/host-history":{ok:true,value:{series:[{id:"cpu.used",buckets:[0,15,35,null,null,20,25,10].map(n=>({average:n,min:n,max:n,count:n===null?0:1}))}]}}
};
const scenes = [
  ["stop-menu", "/settings/agents", ".s-agent-menu [role=menu]"],
  ["task", "/ui/fleet", ".cmd-ask-gap"],
  ["cache", "/ui/fleet/cache", ".ch-fleet"],
  ["usage", "/ui/fleet/usage", ".us-row .muted .us-none"],
  ["health", "/ui/fleet/host-health", ".host-chart svg"],
];
// Never select Stop on the earlier build, where it acts immediately.
if (version === "after") scenes.push(["stop-confirm", "/settings/agents", ".confirm-text"]);
const results: { scene: string; file?: string; status: "ok" | "absent" | "failed"; offset?: number | null; overflow?: boolean }[] = [];
try{
 // Serve only synthetic GETs on the fixture's own listener. Other routes stay on the real dashboard.
 const server = fx.fm.healthServer;
 const handlers = server.listeners("request");
 server.removeAllListeners("request");
 server.on("request", (req:any,res:any) => {
   const path = new URL(req.url,fx.base).pathname;
   if (req.method === "GET" && Object.hasOwn(data,path)) {
     res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"});
     res.end(JSON.stringify(data[path]));
     return;
   }
   for(const handle of handlers) handle.call(server,req,res);
 });
 for(const c of matrix(process.env.MATRIX || "desk-light-en,phone-light-en,phone-dark-zh-TW")){
  const selected = scenes.filter(([name]) => !only.size || only.has(name) || only.has(caseName(c) + ":" + name));
  if (!selected.length) continue;
  const {ctx, page} = await fx.page(c, {storage:{agend_tasks_project:""}});
  try {
    page.setDefaultTimeout(8500);
    await ctx.addInitScript("globalThis.__name = (f) => f;");
    for (const [name, path, sel] of selected) {
      const scene = caseName(c) + "-" + version + "-" + name;
      let file: string | undefined;
      try {
        const response = await page.goto(fx.base + path);
        if (response?.status() === 404) {
          results.push({scene, status:"absent"});
          continue;
        }
        if (!response?.ok()) throw new Error("Page unavailable");
        if (name.startsWith("stop-")) {
          const item = page.locator(".s-agent-row").filter({
            has: page.getByRole("button", {name:c.lang === "en" ? "Pause" : "暫停", exact:true})
          }).first();
          await item.locator(".s-agent-menu button").first().click();
          if (name === "stop-confirm") await item.locator(".s-agent-stop").click();
        }
        const el = page.locator(sel).first();
        await el.waitFor({state:"visible"});
        await el.evaluate((e:any) => e.scrollIntoView({block:"center", behavior:"instant"}));
        await page.evaluate(async () => { await document.fonts.ready; });
        await page.screenshot({path:join(out, scene + ".png"), animations:"disabled"});
        file = scene + ".png";
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
        const offset = name === "task" ? await el.evaluate((badge:any) => {
          const a = badge.getBoundingClientRect();
          const b = badge.parentElement.querySelector(".cmd-ask-check-open").getBoundingClientRect();
          return Math.abs(a.y + a.height/2 - b.y - b.height/2);
        }) : null;
        const failed = overflow || (version === "after" && offset !== null && offset > 1);
        results.push({scene, file, overflow, offset, status:failed ? "failed" : "ok"});
      } catch (error) {
        const missing = !file && error instanceof Error && error.name === "TimeoutError";
        results.push({scene, file, status:missing ? "absent" : "failed"});
      }
    }
  } finally { await ctx.close(); }
 }
} finally {
  try {
    const taken = results.filter(r => r.file).length;
    const absent = results.filter(r => r.status === "absent").length;
    const failed = results.filter(r => r.status === "failed").length;
    console.log(`taken=${taken} absent=${absent} failed=${failed}`);
    writeFileSync(join(out,"results.json"), JSON.stringify(results,null,2));
    if (!taken || absent || failed) process.exitCode = 1;
  } finally { await fx.close(); }
}
