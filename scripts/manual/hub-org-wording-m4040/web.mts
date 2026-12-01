/** M-4040 real-app captures: the user's wording 組織帳號 / 成員 (organization account / members) on the main Hub screens —
 * 1 Hub sign-in, 2 Administration → Manage: Let members join, 3 Fleet Settings → Hub. The Hub is the actual sealed production
 * factory over HTTPS with an inert directory (setup from hub-admin-usage-row-m3957); the Fleet is the owned web fixture.
 * No live AD, Hub, Fleet CLI, model or account. Desk and phone, light and dark, en and zh-TW (4 cases).
 *   REPO=$PWD PW_DIR=<dir with playwright-core> OUT=<dir> npx tsx scripts/manual/hub-org-wording-m4040/web.mts   (run from the checkout) */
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
const out=resolve(process.env.OUT!); mkdirSync(out,{recursive:true});
const hash=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const receipt:any={sourceHead:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),dirty:execFileSync('git',['status','--porcelain','--','src'],{encoding:'utf8'}).split('\n').filter(Boolean),scope:'Actual sealed production Hub factory, HTTPS, SQLite and shipped UI with an inert directory; the owned Fleet web fixture for Settings → Hub. No live AD, Hub, Fleet CLI, model or account.',checks:[],pictures:[],servedAssets:[],errors:[],foreign:[]};
const check=(name:string,value:unknown,detail?:unknown)=>{receipt.checks.push({name,ok:!!value,...(value?{}:{detail})});console.log((value?'PASS ':'FAIL ')+name+(value?'':' '+JSON.stringify(detail)));};
const leases=new Map<number,{server:Server,claimed:boolean}>(),listen=Server.prototype.listen;
// Same bound-handle handoff as #3945: every selected port stays bound until its real TLS listener adopts it.
Server.prototype.listen=function(this:Server,...args:any[]){const lease=typeof args[0]==='number'&&args[1]==='127.0.0.1'?leases.get(args[0]):undefined;
 if(lease&&!lease.claimed&&this instanceof TlsServer){lease.claimed=true;return Reflect.apply(listen,this,[lease.server,args.filter(a=>typeof a==='function').pop()]);}return Reflect.apply(listen,this,args); } as typeof listen;
async function reserve(){const server=createServer();await new Promise<void>((yes,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',()=>{server.removeListener('error',no);yes()})});server.unref();const port=(server.address()as any).port;leases.set(port,{server,claimed:false});return port}
let fx:any,browser:any,service:any,db:Database.Database|undefined,home:string|undefined,certs:ReturnType<typeof makeTestCerts>|undefined;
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
 const plan:any={name:'Example Hub',webOrigin:origin,memberOrigin:`https://hub.example.test:${memberPort}`,webListen:{host:'127.0.0.1',port:webPort},memberListen:{host:'127.0.0.1',port:memberPort},webTls:{certFile:certs.cert,keyFile:certs.key},directory:{realm:'corp',url:'ldaps://directory.example.test:636',profile:'ad',baseDn:'DC=example,DC=test',bindDn:'CN=Reader,DC=example,DC=test'},bindPasswordRef:'file:hub/secrets/directory-bind',administrator:ADMIN.key,retention:{contentDays:7,eventDays:30},coexistence:'dedicated'};
 const init=createHubInitializer({home,identity:hubIdentityProvider(),probe:{pidAlive:()=>false}}),confirmation=await init.prepareConfirmation(plan,{bindPassword:'inert-test-bind'});await init.commit(plan,confirmation.reference);
 const cfg=(yaml.load(readFileSync(join(home,'fleet.yaml'),'utf8'))as any).hub;
 service=await createHubServerFactory({home,components:{http:S3B_HTTP_ENTRY},createDirectory:()=>directory,report:()=>{},log:()=>{}})(cfg,()=>true);await service.start();
 check('both actual TLS listeners adopted reserved sockets',[...leases.values()].every(l=>l.claimed));
 db=new Database(join(home,'hub/hub.sqlite'));db.pragma('foreign_keys=ON');

 const pw=createRequire(resolve(process.env.PW_DIR||'.','package.json'))('playwright-core');
 browser=await pw.chromium.launch({...(process.env.CHROME?{executablePath:process.env.CHROME}:{}),args:['--no-sandbox','--no-proxy-server','--host-resolver-rules=MAP hub.example.test 127.0.0.1']});receipt.browser=browser.version();receipt.errors=[];
 const { bootFixture } = await import(resolve('scripts/manual/smoke-fixture/index.mts'));
 fx=await bootFixture({port:0,instances:1,classic:false});const fm=fx.fm;
 for(const m of ['startInstance','startInstanceUnattended','restartInstance','restartFleet','stopInstance'])fm[m]=async()=>{throw Error('No native lifecycle')};
 fm.hubEffectsReady=true;await fm.applyHubSwitches();
 const OLD:any={en:/company account|company sign-in|company link|company directory|colleague/i,'zh-TW':/公司帳號|公司登入|公司連結|公司目錄|同仁/};
 const cases=[{device:'desk',lang:'en',theme:'light'},{device:'desk',lang:'zh-TW',theme:'dark'},{device:'phone',lang:'en',theme:'dark'},{device:'phone',lang:'zh-TW',theme:'light'}];
 for(const c of cases){
  const tag=`${c.device}-${c.lang}-${c.theme}`,zh=c.lang==='zh-TW',phone=c.device==='phone',view=phone?{width:390,height:844}:{width:1280,height:900};
  const context=await browser.newContext({viewport:view,isMobile:phone,hasTouch:phone,locale:zh?'zh-TW':'en-US',colorScheme:c.theme,ignoreHTTPSErrors:true});
  try{
   await context.addInitScript({content:'window.__name=fn=>fn;'});
   await context.addInitScript(({lang,theme}:any)=>{localStorage.setItem('agend_lang',lang);localStorage.setItem('agend_theme',theme);localStorage.setItem('agend_tour_done','1');},c);
   const page=await context.newPage();page.on('pageerror',(e:any)=>receipt.errors.push(tag+': '+String(e)));
   const shot=async(name:string,el?:any)=>{const path=`m4040-${tag}-${name}.png`;await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(400);if(el){await el.scrollIntoViewIfNeeded();await el.screenshot({path:join(out,path)});}else await page.screenshot({path:join(out,path)});receipt.pictures.push({path,sha256:hash(readFileSync(join(out,path)))})};
   // 1 Hub sign-in.
   await page.goto(origin+'/ui/hub/admin?view=manage');await page.locator('#hubLogin').waitFor();
   const signIn=await page.locator('body').innerText();
   check(tag+' 1: sign-in uses '+(zh?'組織帳號':'organization account'),signIn.includes(zh?'請使用組織帳號登入':'Use your organization account'),signIn.slice(0,300));
   check(tag+' 1: no old words',!OLD[c.lang].test(signIn),signIn.match(OLD[c.lang]));
   await shot('1-hub-sign-in');
   // 2 Administration → Manage: Let members join.
   await page.fill('#hubLogin',ADMIN.login);await page.fill('#hubPassword',`test-${ADMIN.login}`);await page.locator('.hub-signin button[type=submit]').click();
   const card=page.locator('[data-entry="let-colleagues-join"]');await card.waitFor({timeout:20000});await page.waitForTimeout(500);
   const cardText=await card.innerText();
   check(tag+' 2: the card is '+(zh?'讓成員加入':'Let members join'),cardText.includes(zh?'讓成員加入':'Let members join')&&cardText.includes(zh?'組織帳號':'organization account'),cardText.slice(0,400));
   check(tag+' 2: no old words',!OLD[c.lang].test(cardText),cardText.match(OLD[c.lang]));
   await shot('2-hub-let-members-join',card);
   check(tag+' 2: page fits',await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  }finally{await context.close()}
  // 3 Fleet Settings → Hub (the owned Fleet fixture).
  const mc:any={device:c.device,theme:c.theme,lang:c.lang};
  const {page:fp,ctx}=await fx.page(mc,{path:'/settings/hub'});fp.on('pageerror',(e:any)=>receipt.errors.push(tag+' fleet: '+String(e)));
  try{
   await fp.goto(fx.base+'/settings/hub');await fp.locator('#hubCompanyAddress').waitFor({timeout:30000});
   await fp.locator('#hub-connection').evaluate((el:any)=>el.scrollIntoView({block:'start'}));await fp.waitForTimeout(500);
   const box=await fp.locator('#hub-connection').innerText();
   check(tag+' 3: Settings → Hub offers '+(zh?'以組織帳號登入':'Sign in with organization account'),box.includes(zh?'以組織帳號登入':'Sign in with organization account'),box.slice(0,300));
   check(tag+' 3: no old words',!OLD[c.lang].test(box),box.match(OLD[c.lang]));
   const path=`m4040-${tag}-3-fleet-settings-hub.png`;await fp.evaluate(()=>document.fonts.ready);await fp.screenshot({path:join(out,path)});receipt.pictures.push({path,sha256:hash(readFileSync(join(out,path)))});
   check(tag+' 3: page fits',await fp.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  }finally{await ctx.close()}
 }
 check('no browser errors',!receipt.errors.length,receipt.errors);
}catch(error:any){receipt.error=error.stack;check('ran to the end',false,error.message)}
finally{
 const failed=receipt.checks.filter((x:any)=>!x.ok).length;receipt.summary=`${receipt.checks.length-failed}/${receipt.checks.length}`;receipt.status=failed?'FAIL':'PASS';
 receipt.sources=['src/ui/hub-strings.js','src/ui/hub-join-steps.js','src/ui/hub-company-join-strings.js','src/ui/hub-join-one-strings.js','scripts/manual/hub-org-wording-m4040/web.mts'].map(file=>({file,sha256:hash(readFileSync(file))}));
 writeFileSync(join(out,'receipt.json'),JSON.stringify(receipt,null,2)+'\n');
 await fx?.close?.();await browser?.close();db?.close();await service?.close();Server.prototype.listen=listen;
 for(const lease of leases.values())await new Promise<void>(yes=>{if(!lease.server.listening)return yes();lease.server.close(()=>yes())});
 if(home)rmSync(home,{recursive:true,force:true});if(certs)rmSync(certs.dir,{recursive:true,force:true});
 console.log('checks '+receipt.summary);process.exitCode=failed?1:0;
}
