/** M-3975 PR 2: "Paste a list" on the actual sealed Hub factory/HTTPS/SQLite and shipped UI. People search is turned on
 * (a real refresh of the inert directory's synthetic people), then a list is pasted into a new team's members: the review
 * (exact ticked, partials unticked, two Dana Lee to pick from, not found), then the draft after Add (nothing saved yet).
 * Also the new-room dialog and "Let colleagues join" with the same box, and the box while People search is off.
 * Inert directory with synthetic names only; no Fleet, real AD or CLI. Desktop and phone, light and dark, en and zh-TW.
 *   CHROME=<chromium> PW_DIR=<dir with playwright-core> OUT=<dir> npx tsx scripts/manual/hub-people-paste-m3975/capture.mts */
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
const out=resolve(process.env.OUT || '.artifacts/m3975-paste'); mkdirSync(out,{recursive:true});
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
 const named=[['wxming','UX7-王小明','Example Unit 7'],['wdtong','UX8-王大同','Example Unit 8'],['lchen','UX7-林晨','Example Unit 7'],['awang','Alex Wang','Example Sales'],['mexample','Morgan Example','Example Ops'],['dlee','Dana Lee','Example Design'],['dlee2','Dana Lee','Example Support']];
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
 const LIST=`wxming, 王大同\nAlex; Dana Lee\ndlee2@example.test 、nobody-here\nUX7-林晨`;
 for(const [i,c] of cases.entries()){
  const tag=`${c.device}-${c.lang}-${c.theme}`,phone=c.device==='phone',context=await browser.newContext({viewport:phone?{width:390,height:3400}:{width:1280,height:2600},isMobile:phone,hasTouch:phone,locale:'en-US',timezoneId:'Asia/Taipei',ignoreHTTPSErrors:true,colorScheme:c.theme});
  try{
   await context.addInitScript({content:'window.__name=fn=>fn;'});
   await context.addInitScript(({lang,theme}:any)=>{localStorage.setItem('agend_lang',lang);localStorage.setItem('agend_theme',theme);localStorage.setItem('agend_tour_done','1');},c);
   await context.route('**/*',async(r:any)=>{const url=new URL(r.request().url());if(url.origin!==origin){receipt.foreign.push(r.request().url());return r.abort()}return r.continue()});
   const page=await context.newPage();page.on('pageerror',(e:any)=>receipt.errors.push(String(e)));page.on('response',(res:any)=>{const path=new URL(res.url()).pathname;if(path.startsWith('/assets/')||path.startsWith('/ui/js/'))pending.push(res.body().then((b:Buffer)=>assets.set(path,hash(b))).catch(()=>{}))});
   const shot=async(name:string,el:any)=>{const path=`${tag}-${name}.png`;await el.scrollIntoViewIfNeeded();await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(300);await el.screenshot({path:join(out,path)});receipt.pictures.push({path,sha256:hash(readFileSync(join(out,path)))})};
   const fits=async(name:string,el:any)=>{const g=await el.evaluate((n:HTMLElement)=>({fits:n.scrollWidth<=n.clientWidth+1,page:document.documentElement.scrollWidth<=innerWidth+1}));receipt.geometry.push({tag,name,...g});check(`${tag} ${name} fits`,g.fits&&g.page)};
   await page.goto(origin+'/ui/hub/admin?view=manage');await page.fill('#hubLogin',ADMIN.login);await page.fill('#hubPassword',`test-${ADMIN.login}`);await page.locator('.hub-signin button[type=submit]').click();
   const card=page.locator('.hub-people-index');await card.waitFor();const toggle=card.locator('input.hub-people-index-toggle');
   if(i===0||i===2){
    // People search still off: the entry says so and opens no box (Lumen, #4652); en and zh-TW.
    if(await toggle.isChecked()){await toggle.click();await card.locator('button.hub-people-index-refresh').waitFor({state:'detached'});}
    await page.goto(origin+'/ui/hub/admin?view=teams');await page.locator('.hub-team-button',{hasText:c.lang==='en'?'New team':'新增團隊'}).first().click();
    await page.locator('.hub-team-head .hub-team-button',{hasText:c.lang==='en'?'Add member':'加入成員'}).click();
    const picker=page.locator('.hub-team-picker');await picker.locator('.hub-paste-open').click();await picker.locator('textarea.hub-paste-text').fill('wxming');await picker.locator('.hub-paste-find').click();
    const offLine=picker.locator('.hub-paste-off');await offLine.waitFor();const offText=await offLine.innerText();
    check(`${tag} off says so at the entry`,c.lang==='en'?offText.includes('needs People search')&&offText.includes('administrator'):offText.includes('需要開啟「人員搜尋」')&&offText.includes('管理員'));
    check(`${tag} off opens no box`,!(await picker.locator('textarea.hub-paste-text').count())&&await picker.locator('.hub-paste-open').isDisabled());
    await shot('paste-off',picker);
    // The switch goes on later in this case; a fresh page shows the box again.
    await page.goto(origin+'/ui/hub/admin?view=manage');await card.waitFor();
   }
   if(!(await toggle.isChecked())){await toggle.click();await card.getByText(c.lang==='en'?/Last refreshed .* · 8 people/:/上次更新：.* · 8 人/).waitFor();}
   // The user's case: a new team, its members from a pasted list.
   await page.goto(origin+'/ui/hub/admin?view=teams');await page.locator('.hub-team-button',{hasText:c.lang==='en'?'New team':'新增團隊'}).first().click();
   await page.locator('.hub-team-head .hub-team-button',{hasText:c.lang==='en'?'Add member':'加入成員'}).click();
   const picker=page.locator('.hub-team-picker');await picker.locator('.hub-paste-open').click();
   await picker.locator('textarea.hub-paste-text').fill(LIST);await picker.locator('textarea.hub-paste-text').evaluate((t:HTMLTextAreaElement)=>{t.scrollTop=0;t.setSelectionRange(0,0);});
   check(`${tag} the whole sample shows in the box`,await picker.locator('textarea.hub-paste-text').evaluate((t:HTMLTextAreaElement)=>t.scrollHeight<=t.clientHeight+1));await fits('team-paste-box',picker);await shot('team-paste-box',picker);
   await picker.locator('.hub-paste-find').click();await picker.locator('.hub-paste-add').waitFor();
   const count=await picker.locator('.hub-paste-count').innerText();receipt.counts=receipt.counts??{};receipt.counts[tag]=count;
   check(`${tag} the review counts`,c.lang==='en'?count==='3 ready · 3 to choose · 1 not found':count==='可新增 3 人 · 待選擇 3 筆 · 找不到 1 筆');
   const xs=await picker.evaluate((el:HTMLElement)=>({pick:el.querySelector('.hub-paste-pick-head .chip-btn')?.getBoundingClientRect().right,row:el.querySelector('.hub-paste-none > .chip-btn')?.getBoundingClientRect().right}));
   receipt.geometry.push({tag,name:'remove-buttons',...xs});check(`${tag} every × lines up at the right`,!!xs.pick&&!!xs.row&&Math.abs(xs.pick-xs.row)<=2);
   // The leader's capture check: an unticked radio's outline is at least 3:1 against what is behind it.
   const ratio=await picker.locator('.hub-paste-pick input[type=radio]').first().evaluate((el:HTMLElement)=>{
    const rgb=(c:string)=>(c.match(/[\d.]+/g)||[]).slice(0,4).map(Number);
    const lum=(c:number[])=>{const f=(v:number)=>{v/=255;return v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4};return 0.2126*f(c[0]!)+0.7152*f(c[1]!)+0.0722*f(c[2]!)};
    let bg:number[]|null=null;for(let n:HTMLElement|null=el.parentElement;n&&!bg;n=n.parentElement){const c=rgb(getComputedStyle(n).backgroundColor);if(c.length>=3&&(c[3]===undefined||c[3]>0.5))bg=c;}
    const a=lum(rgb(getComputedStyle(el).borderTopColor)),b=lum(bg??[255,255,255]);return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);});
   receipt.geometry.push({tag,name:'radio-contrast',ratio:Math.round(ratio*100)/100});check(`${tag} an unticked radio is at least 3:1`,ratio>=3);
   await fits('team-paste-review',picker);await shot('team-paste-review',picker);
   await picker.locator('.hub-paste-possible input[type=checkbox]').first().check();await picker.locator('.hub-paste-choose input[type=radio]').first().check();
   check(`${tag} the add button reads as joining the team`,(await picker.locator('.hub-paste-add').innerText())===(c.lang==='en'?'Add 5 people':'加入 5 人'));
   await picker.locator('.hub-paste-add').click();
   const editor=page.locator('.hub-team-editor');await page.locator('.hub-team-table').waitFor();await page.waitForTimeout(300);
   const table=await page.locator('.hub-team-table').innerText();check(`${tag} the picked people joined the draft, nothing saved yet`,['UX7-王小明','UX8-王大同','Dana Lee','UX7-林晨'].every(n=>table.includes(n))&&!table.includes('Alex Wang'));
   const done=await picker.locator('.hub-paste-done').innerText();receipt.done=receipt.done??{};receipt.done[tag]=done;
   check(`${tag} one line says who was and wasn't added, and to save`,c.lang==='en'?done==='Not added: Alex, nobody-here (back in the box). Added 5. Press Save to finish.':done==='沒有加入：Alex、nobody-here（已放回輸入框）。已加入 5 人。按「儲存」後才會生效。');
   check(`${tag} the not-added are back in the box`,(await picker.locator('textarea.hub-paste-text').inputValue())==='Alex\nnobody-here');
   check(`${tag} the after-add frame reaches the Save row`,await editor.evaluate((el:HTMLElement)=>{const b=[...el.querySelectorAll('button')].find(x=>/^(Save|儲存)$/.test(x.textContent!.trim()));if(!b)return false;const r=b.getBoundingClientRect(),e=el.getBoundingClientRect();return r.bottom<=e.bottom&&r.bottom<=innerHeight;}));
   await fits('team-after-add',editor);await shot('team-after-add',editor);
   // The same list again: the people now in the draft are greyed with the team's word (Lumen, #4652).
   await picker.locator('textarea.hub-paste-text').fill('wxming\nAlex');await picker.locator('.hub-paste-find').click();await picker.locator('.hub-paste-already').waitFor();
   check(`${tag} already in this team`,(await picker.locator('.hub-paste-already').innerText()).includes(c.lang==='en'?'Already in this team':'已在這個團隊'));
   check(`${tag} the count says already in this team, not added`,(await picker.locator('.hub-paste-count').innerText()).includes(c.lang==='en'?'Already in this team: 1':'已在這個團隊：1 人'));
   await fits('team-paste-already',picker);await shot('team-paste-already',picker);
   if(c.device==='desktop'&&c.theme==='light'){
    // The same box in "Let colleagues join" (the allowed list) and in a new room.
    await page.goto(origin+'/ui/hub/admin?view=manage');const step=page.locator('.hub-join-step2');await step.waitFor();
    await step.locator('.hub-subject-picker select').selectOption('person');await step.locator('.hub-paste-open').click();
    await step.locator('textarea.hub-paste-text').fill('wxming, Alex');await step.locator('.hub-paste-find').click();await step.locator('.hub-paste-add').waitFor();
    await fits('allowed-list-review',step);await shot('allowed-list-review',step.locator('xpath=ancestor::section[1]'));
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
