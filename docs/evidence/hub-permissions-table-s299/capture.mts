/** S-299 captures: Permissions → Who can do what (legacy, on, paused) and step 2's count on the actual sealed Hub factory/HTTPS/SQLite and shipped UI, as the administrator. Inert directory, no Fleet, AD, CLI or account. */
import { createRequire } from 'node:module';
import { createServer, Server } from 'node:net';
import { Server as TlsServer } from 'node:tls';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
const REPO=resolve(process.env.REPO!);
const Database=(await import(REPO+'/node_modules/better-sqlite3/lib/index.js')).default;
const yaml=(await import(REPO+'/node_modules/js-yaml/dist/js-yaml.mjs')).default;
const { makeTestCerts, ADMIN } = await import(REPO+'/tests/support/hub-init-fixtures.ts');
const { createHubInitializer } = await import(REPO+'/src/hub/init/initializer.ts');
const { hubIdentityProvider } = await import(REPO+'/src/hub/init/identity.ts');
const { createHubServerFactory } = await import(REPO+'/src/hub/compose/server.ts');
const { S3B_HTTP_ENTRY } = await import(REPO+'/src/hub/runtime.ts');
const { parseRolePolicy } = await import(REPO+'/src/hub/roles/model.ts');
const out=resolve(process.env.OUT!); mkdirSync(out,{recursive:true});
const hash=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
const receipt:any={source:execFileSync('git',['-C',REPO,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),scope:'Actual sealed Hub factory, HTTPS, SQLite and shipped UI; inert directory; roles written to the Hub DB as the Roles page would. No live AD, Fleet, CLI or account.',checks:[],pictures:[],notes:[],errors:[],foreign:[],calls:{}};
const check=(name:string,value:unknown)=>{receipt.checks.push({name,ok:!!value});if(!value)throw Error(name)};
const leases=new Map<number,{server:Server,claimed:boolean}>(),listen=Server.prototype.listen;
Server.prototype.listen=function(this:Server,...args:any[]){const lease=typeof args[0]==='number'&&args[1]==='127.0.0.1'?leases.get(args[0]):undefined;
 if(lease&&!lease.claimed&&this instanceof TlsServer){lease.claimed=true;return Reflect.apply(listen,this,[lease.server,args.filter(a=>typeof a==='function').pop()]);}return Reflect.apply(listen,this,args); } as typeof listen;
async function reserve(){const s=createServer();await new Promise<void>((y,n)=>{s.once('error',n);s.listen(0,'127.0.0.1',()=>{s.removeListener('error',n);y()})});s.unref();const port=(s.address()as any).port;leases.set(port,{server:s,claimed:false});return port}
let browser:any,service:any,db:any,home:string|undefined,certs:any;
try{
 const memberPort=await reserve(),webPort=await reserve(),origin=`https://hub.example.test:${webPort}`;
 home=mkdtempSync(join(out,'private-home-'));certs=makeTestCerts();
 const mk=(login:string,displayName:string)=>({key:{realm:'corp',objectId:randomUUID()},login,displayName,dn:`CN=${displayName},DC=example,DC=test`,groups:[]});
 const GROUP={key:{realm:'corp',objectId:randomUUID()},dn:'CN=Design-Team,OU=Groups,DC=example,DC=test'};
 const joiner=mk('morgan','Morgan Example'),member=mk('riley','Riley Example'),people=[ADMIN,joiner,member];
 const directory:any={realm:'corp',groupPolicy:'ad-direct-guid',async signIn(login:string,password:string){const p=people.find(x=>x.login===login);return p&&password===`test-${login}`?{ok:true,person:p}:{ok:false,reason:'invalid-credentials'}},
  async checkEligibility(key:any){const p=people.find(x=>x.key.objectId===key.objectId);return p?{eligible:true,person:p}:{eligible:false,reason:'disabled'}},
  async resolvePolicyGroup(dn:string){return dn.toLowerCase()===GROUP.dn.toLowerCase()?{ok:true,group:{key:GROUP.key,dn:GROUP.dn}}:{ok:false,reason:'not-found'}},async readPolicyGroups(person:any){return {kind:'complete',person,groups:person.objectId===member.key.objectId?[GROUP.key.objectId]:[],observedAt:Date.now()}},
  async searchPolicyGroups(){return {ok:true,groups:[],truncated:false}},async searchGrantPeople(){return {ok:true,people:[],truncated:false}},async close(){}};
 const plan:any={name:'Permissions Hub',webOrigin:origin,memberOrigin:`https://hub.example.test:${memberPort}`,webListen:{host:'127.0.0.1',port:webPort},memberListen:{host:'127.0.0.1',port:memberPort},webTls:{certFile:certs.cert,keyFile:certs.key},directory:{realm:'corp',url:'ldaps://directory.example.test:636',profile:'ad',baseDn:'DC=example,DC=test',bindDn:'CN=Reader,DC=example,DC=test'},bindPasswordRef:'file:hub/secrets/directory-bind',administrator:ADMIN.key,retention:{contentDays:7,eventDays:30},coexistence:'dedicated'};
 const init=createHubInitializer({home,identity:hubIdentityProvider(),probe:{pidAlive:()=>false}}),conf=await init.prepareConfirmation(plan,{bindPassword:'inert-test-bind'});await init.commit(plan,conf.reference);
 const cfg=(yaml.load(readFileSync(join(home,'fleet.yaml'),'utf8'))as any).hub;
 service=await createHubServerFactory({home,components:{http:S3B_HTTP_ENTRY},createDirectory:()=>directory,report:()=>{},log:()=>{}})(cfg,()=>true);await service.start();
 check('both TLS listeners adopted reserved sockets',[...leases.values()].every(l=>l.claimed));
 db=new Database(join(home,'hub/hub.sqlite'));db.pragma('foreign_keys=ON');


 const pw=createRequire(REPO+'/package.json')('playwright-core');
 browser=await pw.chromium.launch({...(process.env.CHROME?{executablePath:process.env.CHROME}:{}),args:['--no-sandbox','--no-proxy-server','--host-resolver-rules=MAP hub.example.test 127.0.0.1']});receipt.browser=browser.version();
 const combos=[{device:'desk',lang:'en',theme:'light'},{device:'desk',lang:'zh-TW',theme:'light'},{device:'phone',lang:'en',theme:'dark'},{device:'phone',lang:'zh-TW',theme:'dark'}];
 const seed:any={};
 // Morgan and Riley sign in once, so the Hub knows them and the first-entry preview can name who loses what.
 for(const who of [joiner,member]){const ctx=await browser.newContext({ignoreHTTPSErrors:true});try{await ctx.addInitScript({content:'window.__name=fn=>fn;'});await ctx.route('**/*',async(q:any)=>{const u=new URL(q.request().url());if(u.origin!==origin){receipt.foreign.push(q.request().url());return q.abort()}return q.continue()});
  const pg=await ctx.newPage();await pg.goto(origin+'/ui/hub');await pg.fill('#hubLogin',who.login);await pg.fill('#hubPassword',`test-${who.login}`);await pg.locator('.hub-signin button[type=submit]').click();await pg.waitForTimeout(2500);
  receipt.notes.push({signedIn:who.login,url:pg.url()});}finally{await ctx.close()}}
 for(const state of ['legacy','on','paused']){
  for(const c of combos){
   const tag=`${state}-${c.device}-${c.theme}-${c.lang}`,phone=c.device==='phone',calls:string[]=[];receipt.calls[tag]=calls;
   const context=await browser.newContext({viewport:phone?{width:390,height:844}:{width:1280,height:900},isMobile:phone,hasTouch:phone,deviceScaleFactor:phone?2:1,locale:c.lang==='en'?'en-US':'zh-TW',colorScheme:c.theme,ignoreHTTPSErrors:true});
   try{
    await context.addInitScript({content:'window.__name=fn=>fn;'});
    await context.addInitScript(({lang,theme}:any)=>{localStorage.setItem('agend_lang',lang);localStorage.setItem('agend_theme',theme);localStorage.setItem('agend_tour_done','1');},c);
    await context.route('**/*',async(q:any)=>{const u=new URL(q.request().url());if(u.origin!==origin){receipt.foreign.push(q.request().url());return q.abort()}return q.continue()});
    const page=await context.newPage();page.on('pageerror',(e:any)=>receipt.errors.push(tag+': '+String(e)));
    page.on('response',(res:any)=>{const u=new URL(res.url());if(u.pathname.startsWith('/hub/v1/'))calls.push(`${res.request().method()} ${u.pathname} ${res.status()}`)});
    const settleUi=async()=>{await page.waitForLoadState('networkidle').catch(()=>{});await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(900);};
    const shot=async(name:string,el:any,full=false)=>{const path=`${tag}-${name}.png`;await settleUi();if(full){const vp=page.viewportSize();const extra=await page.evaluate(()=>{let best=0;for(const e of Array.from(document.querySelectorAll('*')) as any[]){const s=getComputedStyle(e);if(/(auto|scroll)/.test(s.overflowY)&&e.scrollHeight>e.clientHeight+1)best=Math.max(best,e.scrollHeight-e.clientHeight);}return best;});
      const h=Math.min(vp.height+extra+8,9000);await page.setViewportSize({width:vp.width,height:h});await page.waitForTimeout(700);
      receipt.notes.push({tag,frame:name,height:h});await page.screenshot({path:join(out,path)});await page.setViewportSize(vp);await page.waitForTimeout(300);}else{const vp=page.viewportSize();const extra=await page.evaluate(()=>{let best=0;for(const e of Array.from(document.querySelectorAll('*')) as any[]){const s=getComputedStyle(e);if(/(auto|scroll)/.test(s.overflowY)&&e.scrollHeight>e.clientHeight+1)best=Math.max(best,e.scrollHeight-e.clientHeight);}return best;});if(extra>0){await page.setViewportSize({width:vp.width,height:Math.min(vp.height+extra+8,9000)});await page.waitForTimeout(700);}await el.scrollIntoViewIfNeeded();await el.screenshot({path:join(out,path)});if(extra>0){await page.setViewportSize(vp);await page.waitForTimeout(300);}}receipt.pictures.push({path,sha256:hash(readFileSync(join(out,path)))})};
    const go=async(view:string,ready:string)=>{await page.goto(origin+'/ui/hub/admin?view='+view);await page.locator(ready).first().waitFor({timeout:20000});await settleUi();};
    await page.goto(origin+'/ui/hub/admin');await page.fill('#hubLogin',ADMIN.login);await page.fill('#hubPassword',`test-${ADMIN.login}`);await page.locator('.hub-signin button[type=submit]').click();
    await page.locator('.hub-admin-tabs').waitFor({timeout:20000});await settleUi();
    const session=await page.evaluate(async()=>(await fetch('/hub/v1/session',{credentials:'same-origin'})).json());
    const csrf=session.csrf;
    const api=async(method:string,path:string,body?:any)=>page.evaluate(async({method,path,body,csrf}:any)=>{const r=await fetch(path,{method,credentials:'same-origin',headers:{'content-type':'application/json','X-AgEnD-Hub-CSRF':csrf},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,body:await r.json().catch(()=>null)}},{method,path,body,csrf});
    const savePolicy=async(make:(p:any)=>any)=>{const cur=await api('GET','/hub/v1/admin/group-policy');const draft=make(cur.body.policy);const pv=await api('POST','/hub/v1/admin/group-policy/preview',{policy:draft});
      const sv=pv.body?.ok?await api('PUT','/hub/v1/admin/group-policy',{policy:draft,previewDigest:pv.body.previewDigest}):null;return {preview:pv.status,previewCode:pv.body?.code,save:sv?.status,saveCode:sv?.body?.code,state:sv?.body?.state};};
    if(state==='on'&&!seed.on){
     const team=await api('POST','/hub/v1/teams',{name:'Design',department:null,members:[]});seed.team={status:team.status,ok:team.body?.ok,code:team.body?.code};
     const teamId=team.body?.team?.id??team.body?.id;seed.teamId=teamId;
     seed.policy=await savePolicy(p=>({...p,state:'enabled',groups:[],people:[{person:member.key,name:member.displayName,allow:['ask_agents','pair_fleet'],maxFleets:1},{person:joiner.key,name:joiner.displayName,allow:['ask_agents','publish_agents'],maxFleets:0}],
       teams:teamId?[{teamId,name:'Design',allow:['ask_agents'],maxFleets:0}]:[]}));
     const rv=await api('GET','/hub/v1/roles');const pol=rv.body?.view?.policy??rv.body?.policy;
     if(pol){const next=JSON.parse(JSON.stringify(pol));next.rolesActive=true;next.assignments.push({id:`assignment:${randomUUID()}`,roleId:'builtin:member',subject:{kind:'person',person:member.key},scope:{kind:'hub'},startsAt:0,expiresAt:null,maxFleets:null,assignedBy:ADMIN.key,assignedAt:0});
      const pv=await api('POST','/hub/v1/roles/preview',{policy:next});const ap=pv.body?.ok?await api('POST','/hub/v1/roles/apply',{policy:next,previewDigest:pv.body.previewDigest}):null;seed.roles={get:rv.status,preview:pv.status,previewCode:pv.body?.code,apply:ap?.status,applyCode:ap?.body?.code};}
     else seed.roles={get:rv.status,code:rv.body?.code};
     const rc=await api('PUT','/hub/v1/admin/rooms/creators',{people:[member.key.realm+'/'+member.key.objectId],teams:teamId?[teamId]:[]});seed.creators={status:rc.status,code:rc.body?.code};
     receipt.notes.push({seed:'on',...seed});seed.on=true;
    }
    if(state==='paused'&&!seed.paused){seed.pausedSave=await savePolicy(p=>({...p,state:'suspended'}));receipt.notes.push({seed:'paused',result:seed.pausedSave});seed.paused=true;}
    const gp=await api('GET','/hub/v1/admin/group-policy');receipt.notes.push({tag,policyState:gp.body?.policy?.state,entries:(gp.body?.policy?.groups?.length??0)+(gp.body?.policy?.teams?.length??0)+(gp.body?.policy?.people?.length??0)});
    await go('permissions','[data-perm-summary]');
    await shot('table',page.locator('[data-perm-summary]'));
    receipt.notes.push({tag,rows:await page.locator('[data-perm-summary] tbody tr').evaluateAll((rs:any[])=>rs.map(r=>r.innerText.replace(/\s+/g,' ').trim()))});
    if(state==='on'){await shot('tab-roles',null,true);await go('allowed-list','.hub-groups-list');await shot('tab-allowed-list',null,true);}
    if(state==='legacy'){
     await go('allowed-list','.hub-groups-list');const input=page.locator('.hub-groups-list .hub-step-form input');await input.fill(GROUP.dn);await page.locator('.hub-groups-list .hub-step-form button[type=submit]').click();
     await page.locator('[data-pending="on"]').waitFor({timeout:15000});await page.locator('.hub-groups-preview .btn-primary').waitFor({timeout:20000});
     const pv=await page.locator('.hub-groups-preview').innerText();const pend=await page.locator('[data-pending="on"]').innerText();receipt.notes.push({tag,firstEntry:{pending:pend,preview:pv}});
     check(tag+': first entry pending on',/Turns on when you save|儲存後才會開啟/.test(pend));check(tag+': turn-on line',/people who match no entry|不符合任何項目/.test(pv));
     await shot('first-entry',null,true);await shot('first-entry-preview',page.locator('.hub-groups-preview'));
    }
    if(state!=='paused'){await go('people','li[data-step="2"]');await page.locator('li[data-step="2"] [data-step2-count]').waitFor({timeout:15000}).catch(()=>{});await shot('step2',page.locator('.hub-join-card'));}
   }catch(e){try{const pg=context.pages()[0];if(pg){await pg.screenshot({path:join(out,`${tag}-FAIL.png`),fullPage:true});receipt.failText=(await pg.locator('body').innerText()).slice(0,1500)}}catch{}throw e}finally{await context.close()}
  }
 }
 check('seeded on',seed.on&&seed.policy?.save===200);check('seeded paused',seed.paused&&seed.pausedSave?.save===200);
 check('no browser errors',!receipt.errors.length);check('only owned Hub requests',!receipt.foreign.length);receipt.status='PASS';
}catch(error:any){receipt.status='FAIL';receipt.error=error.stack;throw error}
finally{
 writeFileSync(join(out,'receipt.json'),JSON.stringify(receipt,null,2)+'\n');
 await browser?.close();db?.close();await service?.close();Server.prototype.listen=listen;
 for(const l of leases.values())await new Promise<void>(y=>{if(!l.server.listening)return y();l.server.close(()=>y())});
 if(home)rmSync(home,{recursive:true,force:true});if(certs)rmSync(certs.dir,{recursive:true,force:true});
}
console.log(JSON.stringify({status:receipt.status,checks:receipt.checks.length,pictures:receipt.pictures.length}));
