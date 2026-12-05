/** S-307 captures: Let members connect Fleets -> step 2 join codes, a live code plus two ended codes (revoked, expired), collapsed and expanded, on the actual sealed Hub factory/HTTPS/SQLite and shipped UI, as the administrator. Inert directory, no Fleet, AD, CLI or account. */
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
 const combos=[{device:'desk',lang:'en',theme:'light'},{device:'desk',lang:'zh-TW',theme:'light'},{device:'phone',lang:'en',theme:'dark'},{device:'phone',lang:'zh-TW',theme:'dark'}].filter(c=>(!process.env.LANGS||process.env.LANGS.split(',').includes(c.lang))&&(!process.env.DEVICES||process.env.DEVICES.split(',').includes(c.device)));
 const seed:any={};
 for(const c of combos){
  {
   const tag=`${c.device}-${c.theme}-${c.lang}`,phone=c.device==='phone',calls:string[]=[];receipt.calls[tag]=calls;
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
    if(!seed.done){
     const cj=await api('GET','/hub/v1/admin/company-join');seed.join=(await api('PUT','/hub/v1/admin/company-join',{enabled:true,expectedRevision:cj.body?.revision})).status;
     const mk=async(expires:string)=>(await api('POST','/hub/v1/admin/enrolment-codes',{expires,maxUses:30,perPersonFleets:1,scope:{kind:'directory'}})).body;
     const expired=await mk('1h'),revoked=await mk('today'),live=await mk('7d');seed.codes=[expired?.id,revoked?.id,live?.id].map(Boolean);
     seed.revoke=(await api('POST',`/hub/v1/admin/enrolment-codes/${revoked.id}/revoke`,{})).status;
     // Fixture: the 1-hour code was created two hours ago and expired an hour ago (the Hub then ends it and wipes its text on the next list).
     const now=Date.now();seed.expire=db.prepare('UPDATE hub_enrolment_codes SET created_at=?,expires_at=? WHERE id=?').run(now-2*3600000,now-3600000,expired.id).changes;
     receipt.fixture='The expired row is DB-seeded: one SQLite UPDATE set its created_at to 2 h ago and expires_at to 1 h ago. That is stored data, and the real server returns and ends it on its own (list() wipes its text and records endedAt). The live and revoked codes were made through the real admin API.';receipt.notes.push({seed});seed.done=true;
    }
    await go('people','.hub-join-card li[data-step="2"] [data-enrolment-codes]');
    const s2=page.locator('.hub-join-card li[data-step="2"]');
    await s2.locator('details.hub-codes-ended > summary').waitFor({timeout:20000});
    const summary=await s2.locator('details.hub-codes-ended > summary').innerText();
    check(tag+': heading with count',/Ended codes \(2\)|已結束的加入碼（2）/.test(summary));
    check(tag+': live code on top, outside the group',(await s2.locator('section[data-code-state=live]').count())===1&&(await s2.locator('details.hub-codes-ended section[data-code-state=live]').count())===0);
    check(tag+': collapsed by default',!(await s2.locator('details.hub-codes-ended').evaluate((d:any)=>d.open)));
    const gap=await page.evaluate(()=>{const b=document.querySelector('.hub-join-card li[data-step="2"] [data-enrolment-codes] > .n-actions button');const r=document.querySelector('.hub-join-card li[data-step="2"] .hub-code-rows');return b&&r?r.getBoundingClientRect().top-b.getBoundingClientRect().bottom:-1;});receipt.notes.push({tag,gapBelowCreate:gap});check(tag+': the list clears Create join code (>=8px)',gap>=8);
    await s2.scrollIntoViewIfNeeded();await shot('collapsed',s2);
    const tapH=await s2.locator('details.hub-codes-ended > summary').evaluate((e:any)=>e.getBoundingClientRect().height);receipt.notes.push({tag,summaryHeight:tapH});if(phone)check(tag+': Ended codes heading is a 44px touch target',tapH>=44);
    await s2.locator('details.hub-codes-ended > summary').click();await page.waitForTimeout(500);
    const ended=await s2.locator('details.hub-codes-ended section').evaluateAll((rs:any[])=>rs.map(r=>({state:r.dataset.codeState,text:r.innerText.replace(/\s+/g,' ').trim(),code:!!r.querySelector('code'),buttons:r.querySelectorAll('button').length})));
    receipt.notes.push({tag,ended});
    check(tag+': two ended rows, revoked and expired',ended.map((r:any)=>r.state).sort().join()==='expired,revoked');
    check(tag+': each ended row has Created and Ended',ended.every((r:any)=>/Created .+ · Ended |建立於 .+ · 結束於 /.test(r.text)));
    check(tag+': no Valid until, no code, no buttons on ended rows',ended.every((r:any)=>!/Valid until|有效到/.test(r.text)&&!r.code&&r.buttons===0));
    await shot('expanded',s2);
   }catch(e){try{const pg=context.pages()[0];if(pg){await pg.screenshot({path:join(out,`${tag}-FAIL.png`),fullPage:true});receipt.failText=(await pg.locator('body').innerText()).slice(0,1500)}}catch{}throw e}finally{await context.close()}
  }
 }
 check('seeded',seed.done&&seed.join===200&&seed.codes.every(Boolean)&&seed.revoke===200&&seed.expire===1);
 check('no browser errors',!receipt.errors.length);check('only owned Hub requests',!receipt.foreign.length);receipt.status='PASS';
}catch(error:any){receipt.status='FAIL';receipt.error=error.stack;throw error}
finally{
 writeFileSync(join(out,'receipt.json'),JSON.stringify(receipt,null,2)+'\n');
 await browser?.close();db?.close();await service?.close();Server.prototype.listen=listen;
 for(const l of leases.values())await new Promise<void>(y=>{if(!l.server.listening)return y();l.server.close(()=>y())});
 if(home)rmSync(home,{recursive:true,force:true});if(certs)rmSync(certs.dir,{recursive:true,force:true});
}
console.log(JSON.stringify({status:receipt.status,checks:receipt.checks.length,pictures:receipt.pictures.length}));
