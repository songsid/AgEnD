/** M-3975: Administration → People search on the actual sealed Hub factory/HTTPS/SQLite and shipped UI: the card off, then
 * turned on (a real refresh of the inert directory's synthetic people, read through readIndexPeople), then a people search
 * in "Let colleagues join" answering a surname alone from the index. Inert directory with synthetic names only; no Fleet,
 * real AD or CLI. Desktop and phone, light and dark, en and zh-TW.
 *   CHROME=<chromium> PW_DIR=<dir with playwright-core> OUT=<dir> npx tsx scripts/manual/hub-people-index-m3975/capture.mts */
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
const out=resolve(process.env.OUT || '.artifacts/m3975'); mkdirSync(out,{recursive:true});
const hash=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const receipt:any={source:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),scope:'Actual sealed production factory, HTTPS, SQLite and shipped UI; inert directory with synthetic people (its readIndexPeople feeds the real index). No live AD, Fleet, CLI, model or deployment claim.',checks:[],pictures:[],geometry:[],servedAssets:[],errors:[],foreign:[]};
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
 const group=randomUUID(),dn='CN=Hub Members,OU=Example Unit,DC=example,DC=test';
 // Synthetic people. Display names start with a made-up unit prefix, as in the user's directory: the surname alone used to find nobody.
 const named=[['wxming','UX7-王小明','Example Unit 7'],['wdtong','UX8-王大同','Example Unit 8'],['lchen','UX7-林晨','Example Unit 7'],['awang','Alex Wang','Example Sales'],['mexample','Morgan Example','Example Ops']];
 const people=[ADMIN,...named.map(([login,displayName])=>({key:{realm:'corp',objectId:randomUUID()},login,displayName,dn:`CN=${login},DC=example,DC=test`,groups:[]}))];
 const dept=new Map(named.map(([login,,d])=>[login,d]));
 const directory:any={realm:'corp',groupPolicy:'ad-direct-guid',async signIn(login:string,password:string){const person=people.find(p=>p.login===login);return person&&password===`test-${login}`?{ok:true,person}:{ok:false,reason:'invalid'}},
 async checkEligibility(key:any){const person=people.find(p=>p.key.realm===key.realm&&p.key.objectId===key.objectId);return person?{eligible:true,person}:{eligible:false,reason:'disabled'}},
 async resolvePolicyGroup(value:string){return value===dn?{ok:true,group:{key:{realm:'corp',objectId:group},dn}}:{ok:false,reason:'not-found'}},
 async readPolicyGroups(person:any){return {kind:'complete',person,groups:[group],observedAt:Date.now()}},
 async searchPolicyGroups(q:string){return {ok:true,groups:/hub/i.test(q)?[{objectId:group,cn:'Hub Members',dn}]:[],truncated:false}},
 // The live directory's prefix search (what search does while the index is off).
 async searchGrantPeople(q:string){const t=q.toLowerCase();return {ok:true,people:people.filter(p=>p.login.toLowerCase().startsWith(t)||p.displayName.toLowerCase().startsWith(t)).map(p=>({person:p.key,login:p.login,displayName:p.displayName})),truncated:false}},
 async readIndexPeople(){receipt.indexReads=(receipt.indexReads??0)+1;return {ok:true,missingGroups:0,people:people.map(p=>({objectId:p.key.objectId,login:p.login,displayName:p.displayName,email:`${p.login}@example.test`,...(dept.get(p.login)?{department:dept.get(p.login)}:{})}))}},
 async close(){}};
 const plan:any={name:'People search trial Hub',webOrigin:origin,memberOrigin:`https://hub.example.test:${memberPort}`,webListen:{host:'127.0.0.1',port:webPort},memberListen:{host:'127.0.0.1',port:memberPort},webTls:{certFile:certs.cert,keyFile:certs.key},directory:{realm:'corp',url:'ldaps://directory.example.test:636',profile:'ad',baseDn:'DC=example,DC=test',bindDn:'CN=Reader,DC=example,DC=test'},bindPasswordRef:'file:hub/secrets/directory-bind',administrator:ADMIN.key,retention:{contentDays:7,eventDays:30},coexistence:'dedicated'};
 const init=createHubInitializer({home,identity:hubIdentityProvider(),probe:{pidAlive:()=>false}}),confirmation=await init.prepareConfirmation(plan,{bindPassword:'inert-test-bind'});await init.commit(plan,confirmation.reference);
 const cfg=(yaml.load(readFileSync(join(home,'fleet.yaml'),'utf8'))as any).hub;
 service=await createHubServerFactory({home,components:{http:S3B_HTTP_ENTRY},createDirectory:()=>directory,report:()=>{},log:()=>{}})(cfg,()=>true);await service.start();
 check('both actual TLS listeners adopted reserved sockets',[...leases.values()].every(l=>l.claimed));
 db=new Database(join(home,'hub/hub.sqlite'));db.pragma('foreign_keys=ON');
 const pw=createRequire(resolve(process.env.PW_DIR||'.','package.json'))('playwright-core');
 browser=await pw.chromium.launch({...(process.env.CHROME?{executablePath:process.env.CHROME}:{}),args:['--no-sandbox','--no-proxy-server','--host-resolver-rules=MAP hub.example.test 127.0.0.1']});receipt.browser=browser.version();
 const cases:any[]=[];for(const device of ['desktop','phone'])for(const lang of ['en','zh-TW'])for(const theme of ['light','dark'])cases.push({device,lang,theme});
 for(const [i,c] of cases.entries()){
  const tag=`${c.device}-${c.lang}-${c.theme}`,phone=c.device==='phone',context=await browser.newContext({viewport:phone?{width:390,height:844}:{width:1280,height:1000},isMobile:phone,hasTouch:phone,locale:'en-US',timezoneId:'Asia/Taipei',ignoreHTTPSErrors:true,colorScheme:c.theme});
  try{
   await context.addInitScript({content:'window.__name=fn=>fn;'});
   await context.addInitScript(({lang,theme}:any)=>{localStorage.setItem('agend_lang',lang);localStorage.setItem('agend_theme',theme);localStorage.setItem('agend_tour_done','1');},c);
   await context.route('**/*',async(r:any)=>{const url=new URL(r.request().url());if(url.origin!==origin){receipt.foreign.push(r.request().url());return r.abort()}return r.continue()});
   const page=await context.newPage();page.on('pageerror',(e:any)=>receipt.errors.push(String(e)));page.on('response',(res:any)=>{const path=new URL(res.url()).pathname;if(path.startsWith('/assets/')||path.startsWith('/ui/js/'))pending.push(res.body().then((b:Buffer)=>assets.set(path,hash(b))).catch(()=>{}))});
   const shot=async(name:string,el:any)=>{const path=`${tag}-${name}.png`;await el.scrollIntoViewIfNeeded();await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(300);await el.screenshot({path:join(out,path)});receipt.pictures.push({path,sha256:hash(readFileSync(join(out,path)))})};
   await page.goto(origin+'/ui/hub/admin?view=manage');await page.fill('#hubLogin',ADMIN.login);await page.fill('#hubPassword',`test-${ADMIN.login}`);await page.locator('.hub-signin button[type=submit]').click();
   const card=page.locator('.hub-people-index');await card.waitFor();
   // Each case starts from Off: the previous case's switch is turned back off through the real API.
   const toggle=card.locator('input.hub-people-index-toggle');
   if(await toggle.isChecked()){await toggle.click();await card.locator('button.hub-people-index-refresh').waitFor({state:'detached'});}
   const fits=async(name:string)=>{const g=await card.evaluate((el:HTMLElement)=>({fits:el.scrollWidth<=el.clientWidth+1,page:document.documentElement.scrollWidth<=innerWidth+1}));receipt.geometry.push({tag,name,...g});check(`${tag} ${name} fits`,g.fits&&g.page)};
   check(tag+' off by default (or turned off)',!(await toggle.isChecked()));
   await fits('off');await shot('off',card);
   await toggle.click();await card.getByText(c.lang==='en'?/Last refreshed .* · 6 people/:/上次更新：.* · 6 人/).waitFor();
   await fits('on');await shot('on',card);
   check(tag+' Refresh now present',await card.locator('button.hub-people-index-refresh').isVisible());
   // A surname alone, answered from the index: the shipped "Let colleagues join" person search.
   if(i===0){
    const picker=page.locator('.hub-join-step2 .hub-subject-picker');
    if(await picker.count()){await picker.locator('select').selectOption('person').catch(()=>{});const input=picker.locator('input[type=search]');await input.fill('王');
     await page.waitForTimeout(800);const hits=await picker.innerText();receipt.surname=hits.slice(0,400);check('a surname alone finds both 王',hits.includes('UX7-王小明')&&hits.includes('UX8-王大同'));await shot('surname-search',picker);}
   }
  }catch(e){try{const pg=context.pages()[0];if(pg){await pg.screenshot({path:join(out,`${tag}-FAIL.png`),fullPage:true});receipt.failText=(await pg.locator('body').innerText()).slice(0,1500)}}catch{}throw e}finally{await context.close()}
 }
 check('the index was read through readIndexPeople',(receipt.indexReads??0)>=1);
 check('no browser errors',!receipt.errors.length);check('only owned Hub requests',!receipt.foreign.length);receipt.status='PASS';
}catch(error:any){receipt.status='FAIL';receipt.error=error.stack;throw error}
finally{
 await Promise.all(pending);receipt.servedAssets=[...assets].sort(([a],[b])=>a.localeCompare(b)).map(([path,sha256])=>({path,sha256}));writeFileSync(join(out,'receipt.json'),JSON.stringify(receipt,null,2)+'\n');
 await browser?.close();db?.close();await service?.close();Server.prototype.listen=listen;
 for(const lease of leases.values())await new Promise<void>(yes=>{if(!lease.server.listening)return yes();lease.server.close(()=>yes())});
 if(home)rmSync(home,{recursive:true,force:true});if(certs)rmSync(certs.dir,{recursive:true,force:true});
}
console.log(JSON.stringify({status:receipt.status,checks:receipt.checks.length,pictures:receipt.pictures.length}));
