/** M-3957: Administration → Manage on the actual sealed Hub factory/HTTPS/SQLite and shipped UI: the "Who can join" row of
 * an AD group with a long distinguished name, and the room assistant's Usage card. Inert directory; the two room-assistant
 * admin reads are routed fixtures (the pilot Hub's shape: assistant off, 0 answers; and one in use). No Fleet, real AD or CLI.
 *   CHROME=<chromium> PW_DIR=<dir with playwright-core> OUT=<dir> npx tsx scripts/manual/hub-admin-usage-row-m3957/capture.mts */
import { createRequire } from 'node:module';
import { createServer, Server } from 'node:net';
import { Server as TlsServer } from 'node:tls';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import yaml from 'js-yaml';
import { makeTestCerts, ADMIN } from '../../../tests/support/hub-init-fixtures.js';
import { createHubInitializer } from '../../../src/hub/init/initializer.js';
import { hubIdentityProvider } from '../../../src/hub/init/identity.js';
import { createHubServerFactory } from '../../../src/hub/compose/server.js';
import { S3B_HTTP_ENTRY } from '../../../src/hub/runtime.js';
const out=resolve(process.env.OUT || '.artifacts/m3957'); mkdirSync(out,{recursive:true});
const hash=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const receipt:any={source:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),scope:'Actual sealed production factory, HTTPS, SQLite and shipped UI; inert directory; room-assistant admin reads routed. No live AD, Fleet, CLI, model or deployment claim.',checks:[],pictures:[],geometry:[],servedAssets:[],errors:[],foreign:[]};
const check=(name:string,value:unknown)=>{receipt.checks.push({name,ok:!!value});if(!value)throw Error(name)};
const leases=new Map<number,{server:Server,claimed:boolean}>(),listen=Server.prototype.listen;
// Same bound-handle handoff as #3945: every selected port stays bound until its real TLS listener adopts it.
Server.prototype.listen=function(this:Server,...args:any[]){const lease=typeof args[0]==='number'&&args[1]==='127.0.0.1'?leases.get(args[0]):undefined;
 if(lease&&!lease.claimed&&this instanceof TlsServer){lease.claimed=true;return Reflect.apply(listen,this,[lease.server,args.filter(a=>typeof a==='function').pop()]);}return Reflect.apply(listen,this,args); } as typeof listen;
async function reserve(){const server=createServer();await new Promise<void>((yes,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',()=>{server.removeListener('error',no);yes()})});server.unref();const port=(server.address()as any).port;leases.set(port,{server,claimed:false});return port}
let browser:any,service:any,db:Database.Database|undefined,home:string|undefined,certs:ReturnType<typeof makeTestCerts>|undefined;
const assets=new Map<string,string>(),pending:Promise<void>[]=[];
try{
 const memberPort=await reserve(),webPort=await reserve(),origin=`https://hub.example.test:${webPort}`;
 home=mkdtempSync(join(out,'private-home-'));certs=makeTestCerts();
 const group=randomUUID(),other=randomUUID(),team=randomUUID(),dn='CN=Hub Members - Example Group With A Long Synthetic Name,OU=Example Unit A,OU=Example Unit B,DC=example,DC=test';
 const people=[ADMIN,...[['morgan','Morgan Example'],['riley','Riley Example']].map(([login,displayName])=>({key:{realm:'corp',objectId:randomUUID()},login,displayName,dn:`CN=${displayName},DC=example,DC=test`,groups:[]}))];
 const directory:any={realm:'corp',groupPolicy:'ad-direct-guid',async signIn(login:string,password:string){const person=people.find(p=>p.login===login);return person&&password===`test-${login}`?{ok:true,person}:{ok:false,reason:'invalid-credentials'}},
 async checkEligibility(key:any){const person=people.find(p=>p.key.realm===key.realm&&p.key.objectId===key.objectId);return person?{eligible:true,person}:{eligible:false,reason:'disabled'}},
 async resolvePolicyGroup(value:string){return value===dn?{ok:true,group:{key:{realm:'corp',objectId:group},dn}}:{ok:false,reason:'not-found'}},
 async readPolicyGroups(person:any){return {kind:'complete',person,groups:[person.objectId===ADMIN.key.objectId?group:other],observedAt:Date.now()}},
 async searchPolicyGroups(q:string){return {ok:true,groups:/hub/i.test(q)?[{objectId:group,cn:'Hub Members',dn}]:[],truncated:false}},
 async searchGrantPeople(q:string){return {ok:true,people:people.filter(p=>`${p.login} ${p.displayName}`.toLowerCase().includes(q.toLowerCase())).map(p=>({person:p.key,login:p.login,displayName:p.displayName})),truncated:false}},async close(){}};
 const plan:any={name:'Allowed-list trial Hub',webOrigin:origin,memberOrigin:`https://hub.example.test:${memberPort}`,webListen:{host:'127.0.0.1',port:webPort},memberListen:{host:'127.0.0.1',port:memberPort},webTls:{certFile:certs.cert,keyFile:certs.key},directory:{realm:'corp',url:'ldaps://directory.example.test:636',profile:'ad',baseDn:'DC=example,DC=test',bindDn:'CN=Reader,DC=example,DC=test'},bindPasswordRef:'file:hub/secrets/directory-bind',administrator:ADMIN.key,retention:{contentDays:7,eventDays:30},coexistence:'dedicated'};
 const init=createHubInitializer({home,identity:hubIdentityProvider(),probe:{pidAlive:()=>false}}),confirmation=await init.prepareConfirmation(plan,{bindPassword:'inert-test-bind'});await init.commit(plan,confirmation.reference);
 const cfg=(yaml.load(readFileSync(join(home,'fleet.yaml'),'utf8'))as any).hub;
 service=await createHubServerFactory({home,components:{http:S3B_HTTP_ENTRY},createDirectory:()=>directory,report:()=>{},log:()=>{}})(cfg,()=>true);await service.start();
 check('both actual TLS listeners adopted reserved sockets',[...leases.values()].every(l=>l.claimed));
 db=new Database(join(home,'hub/hub.sqlite'));db.pragma('foreign_keys=ON');
 const pw=createRequire(resolve(process.env.PW_DIR||'.','package.json'))('playwright-core');
 browser=await pw.chromium.launch({...(process.env.CHROME?{executablePath:process.env.CHROME}:{}),args:['--no-sandbox','--no-proxy-server','--host-resolver-rules=MAP hub.example.test 127.0.0.1']});receipt.browser=browser.version();
 const day=(n:number)=>new Date(Date.now()-n*86_400_000).toISOString().slice(0,10);
 const usage={unused:{days:[6,5,4,3,2,1,0].map(n=>({day:day(n),count:0})),quota:{band:'unknown'}},used:{days:[6,5,4,3,2,1,0].map((n,i)=>({day:day(n),count:[0,3,12,7,0,21,4][i]})),quota:{band:'near_limit'}}};
 const settings=(enabled:boolean)=>({enabled,backend:'claude-code',account:null,cap:3,idleMinutes:15,backends:[{id:'claude-code',name:'Claude',accounts:[{id:null,name:'Default',state:'signed-in'}]}],running:[]});
 const cases=[{device:'desktop',lang:'en',theme:'light'},{device:'desktop',lang:'zh-TW',theme:'dark'},{device:'phone',lang:'en',theme:'dark'},{device:'phone',lang:'zh-TW',theme:'light'}];
 const row=`[data-group="${group}"]`;
 for(const [i,c] of cases.entries()){
  const tag=`${c.device}-${c.lang}-${c.theme}`,phone=c.device==='phone',context=await browser.newContext({viewport:phone?{width:390,height:844}:{width:1280,height:1000},isMobile:phone,hasTouch:phone,locale:c.lang==='en'?'en-US':'zh-TW',colorScheme:c.theme,ignoreHTTPSErrors:true});
  try{
   await context.addInitScript({content:'window.__name=fn=>fn;'});
   // The sealed factory has no room assistant; the session read adds its feature so the shipped card mounts (reads routed below).
   await context.addInitScript({content:`(()=>{const f=window.fetch;window.fetch=async(...a)=>{const res=await f(...a);try{const u=new URL(typeof a[0]==='string'?a[0]:a[0].url,location.href);if(u.pathname==='/hub/v1/session'){const d=await res.clone().json();if(d&&d.signedIn){d.features=[...new Set([...(d.features||[]),'room-assistant-v1'])];return new Response(JSON.stringify(d),{status:res.status,headers:res.headers});}}}catch{}return res;};})();`});
   await context.addInitScript(({lang,theme}:any)=>{localStorage.setItem('agend_lang',lang);localStorage.setItem('agend_theme',theme);localStorage.setItem('agend_tour_done','1');},c);
   let variant:'unused'|'used'='unused';
   await context.route('**/*',async(r:any)=>{const url=new URL(r.request().url());if(url.origin!==origin){receipt.foreign.push(r.request().url());return r.abort()}
    if(url.pathname==='/hub/v1/admin/assistant'&&r.request().method()==='GET')return r.fulfill({json:{ok:true,...settings(variant==='used')}});
    if(url.pathname==='/hub/v1/admin/assistant/usage')return r.fulfill({json:{ok:true,...usage[variant]}});
    return r.continue()});
   const page=await context.newPage();page.on('pageerror',(e:any)=>receipt.errors.push(String(e)));page.on('response',(res:any)=>{const path=new URL(res.url()).pathname;if(path.startsWith('/assets/')||path.startsWith('/ui/js/'))pending.push(res.body().then((b:Buffer)=>assets.set(path,hash(b))).catch(()=>{}))});
   const shot=async(name:string,el:any)=>{const path=`${tag}-${name}.png`;await el.scrollIntoViewIfNeeded();await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(300);await el.screenshot({path:join(out,path)});receipt.pictures.push({path,sha256:hash(readFileSync(join(out,path)))})};
   await page.goto(origin+'/ui/hub/admin?view=manage');await page.fill('#hubLogin',ADMIN.login);await page.fill('#hubPassword',`test-${ADMIN.login}`);await page.locator('.hub-signin button[type=submit]').click();await page.locator('.hub-join-step2').waitFor();
   if(i===0){
    await page.locator('.hub-join-step2 .hub-subject-picker input[type=search]').fill('Hub');await page.locator('.hub-join-step2 .hub-group-hits button').first().click();await page.locator(`.hub-join-step2 ${row}`).waitFor();
    const put=page.waitForResponse((r:any)=>r.url().endsWith('/hub/v1/admin/group-policy')&&r.request().method()==='PUT');await page.locator('.hub-join-preview .btn-primary').click();check('policy saved',(await put).status()===200);await page.locator('.hub-join-preview').waitFor({state:'detached'});
   }
   const item=page.locator(`.hub-join-step2 ${row}`);await item.waitFor();
   check(tag+' row shows the DN',(await item.innerText()).includes('Long Synthetic Name'));
   const overlap=await item.evaluate((li:HTMLElement)=>{const dn=li.querySelector('.hub-group-dn')!.getBoundingClientRect(),rowBox=li.getBoundingClientRect();const ctl=[...li.querySelectorAll('label,button')].map(e=>e.getBoundingClientRect());
    return {dnInside:dn.right<=rowBox.right+0.5&&dn.left>=rowBox.left-0.5,hits:ctl.filter(b=>b.left<dn.right&&b.right>dn.left&&b.top<dn.bottom&&b.bottom>dn.top).length,dnScroll:(li.querySelector('.hub-group-dn') as HTMLElement).scrollWidth-(li.querySelector('.hub-group-dn') as HTMLElement).clientWidth}});
   receipt.geometry.push({tag,row:overlap});
   await shot('group-row',page.locator('.hub-join-step2'));
   check(tag+' page fits',await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   for(const v of ['unused','used'] as const){
    variant=v;await page.reload();const card=page.getByRole('region',{name:c.lang==='en'?/usage/i:/用量/});await card.waitFor();await card.locator('.err,[role=alert]').count();
    await page.waitForTimeout(400);const tableWidth=await card.evaluate((el:HTMLElement)=>el.querySelector('table')?.getBoundingClientRect().width??0);if(tableWidth)check(tag+' '+v+' day table is compact',tableWidth<=320);receipt.geometry.push({tag,variant:v,tableWidth,cardText:(await card.innerText()).slice(0,400),cardFits:await card.evaluate((el:HTMLElement)=>el.scrollWidth<=el.clientWidth+1)});
    await shot(`usage-${v}`,card);
   }
  }catch(e){try{const pg=context.pages()[0];if(pg){await pg.screenshot({path:join(out,`${tag}-FAIL.png`),fullPage:true});receipt.failText=(await pg.locator('body').innerText()).slice(0,1500)}}catch{}throw e}finally{await context.close()}
 }
 check('no browser errors',!receipt.errors.length);check('only owned Hub requests',!receipt.foreign.length);receipt.status='PASS';
}catch(error:any){receipt.status='FAIL';receipt.error=error.stack;throw error}
finally{
 await Promise.all(pending);receipt.servedAssets=[...assets].sort(([a],[b])=>a.localeCompare(b)).map(([path,sha256])=>({path,sha256}));writeFileSync(join(out,'receipt.json'),JSON.stringify(receipt,null,2)+'\n');
 await browser?.close();db?.close();await service?.close();Server.prototype.listen=listen;
 for(const lease of leases.values())await new Promise<void>(yes=>{if(!lease.server.listening)return yes();lease.server.close(()=>yes())});
 if(home)rmSync(home,{recursive:true,force:true});if(certs)rmSync(certs.dir,{recursive:true,force:true});
}
console.log(JSON.stringify({status:receipt.status,checks:receipt.checks.length,pictures:receipt.pictures.length}));
