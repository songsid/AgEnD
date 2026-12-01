/** Bounded fixture-only render: one Chromium, serial before/after, no Fleet/provider inputs. */
import {createServer} from 'node:https';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir,loadavg} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
const busyCase=true;const WAIT:any={en:"Waiting: Notes' owner is choosing what it may share. This happens once.",'zh-TW':'等待中：Notes 的擁有者正在選擇它可以分享什麼，只需要一次。'};
const repo=process.cwd(),out=process.env.OUT!;if(!out)throw Error('OUT required');mkdirSync(out,{recursive:true});
const checkResource=()=>{if(loadavg()[0]>8)throw Error('Host load >8');const kb=Number(/^MemAvailable:\s+(\d+)/m.exec(readFileSync('/proc/meminfo','utf8'))?.[1]);if(kb<8*1024*1024)throw Error('Available RAM <8GiB');};checkResource();
const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const paths=['src/ui/hub-chat-store.js','src/ui/hub-chat-strings.js','src/ui/panel-hub.js','src/ui/hub-room-thread.js','src/ui/hub-room-strings.js'];
const binding=paths.map(path=>({path,sha256:sha(readFileSync(join(repo,path)))}));
const baseRef=process.env.BASE_REF??'ea55be232f2d6118b1da9481dd50ae2878764d8d';
const base=new Map(paths.map(path=>[path.split('/').at(-1)!,execFileSync('git',['show',baseRef+':'+path],{cwd:repo,encoding:'utf8'})]));
const report:any={scenario:busyCase?'busy-waiting':'standard',baseline:execFileSync('git',['rev-parse',baseRef],{cwd:repo,encoding:'utf8'}).trim(),binding,cases:[],scope:'Synthetic browser-only messages over production Hub HTML/assets and owned loopback HTTPS. Fake directory; no live Hub/Fleet/vendor/model. Source variants differ only in the five UI modules listed in binding.',checks:[]};
const check=(name:string,pass:boolean)=>{report.checks.push({name,pass});if(!pass)throw Error(name);};
const home=mkdtempSync(join(tmpdir(),'m3938-ui-'));process.env.AGEND_HOME=home;
let browser:any,rig:any,context:any,stopped=false;const server=createServer();
const guard=setInterval(()=>{try{checkResource();}catch{stopped=true;void browser?.close();}},500);
try{
 const {listenLoopback}=await import(repo+'/scripts/manual/smoke-fixture/listen-loopback.mts');
 const {s3bRig}=await import(repo+'/tests/helpers/hub-s3b-rig.ts');const {provisionHubIdentity}=await import(repo+'/src/hub/tls.ts');
 const port=await listenLoopback(server),origin=`https://127.0.0.1:${port}`;await provisionHubIdentity({home,memberOrigin:origin});
 server.setSecureContext({key:readFileSync(join(home,'hub/keys/tls-key.pem')),cert:readFileSync(join(home,'hub/keys/tls-cert.pem'))});
 rig=await s3bRig({webOrigin:origin});server.on('request',(req,res)=>{if(!rig.http.handle(req,res)){res.writeHead(404);res.end('not found');}});
 const owner=rig.addPerson('owner','Example owner');rig.addPerson('viewer','Viewer');const link=rig.link(randomUUID(),owner);
 const exposure={id:randomUUID(),fleetId:link.fleetId,owner,displayName:'Notes',revision:1,state:'published',dataViewId:'fixture',allowedTools:['read_sheet'],policyDigest:'b'.repeat(64)};
 await rig.http.receive(rig.frame('exposure.snapshot',{revision:1,exposures:[exposure]},link),link);
 const o=await rig.signIn('owner'),a=await rig.signIn('viewer');const g=await rig.call(o,'POST','/hub/v1/grants',{exposureId:exposure.id,exposureRevision:1,login:'viewer',days:7});check('fixture-grant',g.status===200);
 const opened=await rig.call(a,'POST','/hub/v1/rooms',{exposureId:exposure.id,grantId:g.json.grant.id});check('fixture-room',opened.status===200);const room=opened.json.room;
 const detail=(await rig.call(a,'GET',`/hub/v1/rooms/${room.id}`)).json;const roomsList=(await rig.call(a,'GET','/hub/v1/rooms?v=2')).json;const session=(await rig.call(a,'GET','/hub/v1/session')).json;
 const at=Date.parse('2026-11-29T10:00:00Z');const entries=[
 {messageId:randomUUID(),sequence:1,askedAt:at,question:'Summarize the example sheet.',receipt:{stage:'delivered',at}},
 {messageId:randomUUID(),sequence:2,askedAt:at+60000,question:'Also include November.',receipt:{stage:'failed',at:at+90000,reasonCode:'finished-without-answer'}},
 {messageId:randomUUID(),sequence:3,askedAt:at+120000,question:'Confirm the totals.',answer:'The example total is 42.',receipt:{stage:'answered',at:at+140000}}];
 if(busyCase){entries[0].receipt.stage='queued';for(const r of [detail.room,...(roomsList.rooms||[])])if(r?.id===room.id)r.agent={...(r.agent||{}),name:'Notes',presence:'working',reported:true};}
 const me=detail.me?.id,agent=detail.members?.find((m:any)=>m.kind==='agent');check('fixture-modern-members',!!me&&!!agent);
 const modernMessages=entries.flatMap((e:any)=>{const q={id:e.messageId,roomId:room.id,at:e.askedAt,author:{kind:'person',id:me,name:'Viewer'},text:e.question,mentions:[agent.id],ask:{total:1,answered:e.answer?1:0,working:e.receipt.stage==='delivered'?1:0,later:0,...(e.receipt.stage==='failed'?{failed:1,reason:e.receipt.reasonCode}:{})}};
 return [q,{id:e.messageId+'-answer',roomId:room.id,at:e.receipt.at,author:{kind:'agent',id:agent.id,name:'Notes',owner:{name:'Example owner'}},text:e.answer??'',mentions:[],answerTo:e.messageId,stage:e.answer?'answered':e.receipt.stage==='failed'?'not-answered':e.receipt.stage==='queued'?'queued':'working',...(busyCase?{ahead:0}:{}),...(e.receipt.reasonCode?{reasonCode:e.receipt.reasonCode}:{})}];});
 const pw=createRequire(join(process.env.PW_DIR!,'package.json'))('playwright-core');browser=await pw.chromium.launch({headless:true,executablePath:process.env.CHROME,args:['--no-sandbox','--renderer-process-limit=1']});
 for(const view of (busyCase||process.env.DEBUG_CASE?['modern']:['modern','legacy']))for(const version of (busyCase||process.env.DEBUG_CASE?['after']:['before','after']))for(const width of (process.env.DEBUG_CASE?[1366]:[1366,390]))for(const theme of (process.env.DEBUG_CASE?['light']:['light','dark']))for(const lang of (process.env.DEBUG_CASE?['en']:['en','zh-TW'])){
  if(!['1366-light-zh-TW','1366-dark-en','390-light-en','390-dark-zh-TW'].includes(`${width}-${theme}-${lang}`))continue;checkResource();const key=`${busyCase?'busy-':''}${view}-${version}-${width}-${theme}-${lang}`;const failures:string[]=[],foreign:string[]=[],writes:string[]=[],requests:string[]=[];report.debug={key,failures,foreign,writes,requests};
  context=await browser.newContext({viewport:{width,height:width===390?844:900},colorScheme:theme,locale:lang==='en'?'en-US':'zh-TW',isMobile:width===390,hasTouch:width===390,deviceScaleFactor:1,ignoreHTTPSErrors:true});
  const pair=a.cookie.split(';')[0],eq=pair.indexOf('=');await context.addCookies([{name:pair.slice(0,eq),value:pair.slice(eq+1),url:origin,secure:true,httpOnly:true,sameSite:'Strict'}]);
  await context.addInitScript(({theme,lang}:any)=>{localStorage.setItem('agend_theme',theme);localStorage.setItem('agend_lang',lang);localStorage.setItem('agend_tour_done','1');},{theme,lang});
  await context.route('**/*',async(route:any)=>{const request=route.request(),u=new URL(request.url());if(u.pathname.startsWith('/hub/'))requests.push(u.pathname+u.search);if(u.origin!==origin){foreign.push(u.origin);return route.abort();}if(!['GET','HEAD'].includes(request.method())){if(u.pathname==='/hub/v1/me/prefs'||u.pathname===`/hub/v1/rooms/${room.id}/read`)return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ok:true})});writes.push(u.pathname);return route.abort();}
   const json=(body:any)=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});
   if(u.pathname==='/hub/v1/session')return json(view==='modern'?session:{...session,features:session.features.filter((f:string)=>f!=='rooms-v1')});
   if(u.pathname==='/hub/v1/me/prefs')return json({favorites:[],initialized:true,revision:0});
   if(u.pathname==='/hub/v1/rooms')return json(view==='modern'?roomsList:{rooms:[{...room,exposureId:exposure.id,exposureName:'Notes',ownerName:'Example owner',features:[],lastAt:at,waiting:true}]});
   if(u.pathname===`/hub/v1/rooms/${room.id}`)return json(detail);
   if(version==='before'&&base.has(u.pathname.split('/').at(-1)!))return route.fulfill({status:200,contentType:'text/javascript',body:base.get(u.pathname.split('/').at(-1)!)});
   if(u.pathname===`/hub/v1/rooms/${room.id}/messages`)return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(view==='modern'?{messages:modernMessages,more:false}:{entries,room:{...room,exposureName:'Notes',ownerName:'Example owner',features:[]}})});
   return route.continue();});
  const page=await context.newPage();page.on('pageerror',(e:Error)=>failures.push(e.message));await page.goto(origin+`/ui/hub?room=${room.id}`,{waitUntil:'networkidle'});
  await page.getByText('The example total is 42.',{exact:true}).waitFor();await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(350);
  const state=await page.evaluate(()=>({text:document.body.innerText,overflow:document.documentElement.scrollWidth>innerWidth}));
  check(key+':no-overflow',!state.overflow);check(key+':no-errors-or-foreign-or-writes',!failures.length&&!foreign.length&&!writes.length);
  if(version==='after'&&!busyCase){check(key+':delivered-copy',state.text.includes(lang==='en'?'Notes will see this when it finishes its current work':'Notes 忙完目前的工作就會看到這則'));check(key+':neutral-no-reply-copy',state.text.includes(lang==='en'?'Notes finished without replying to this. You can ask again.':'Notes 處理完了，但沒有回覆這則。可以再問一次。'));}
  if(busyCase)check(key+':busy-waiting-copy',state.text.includes(lang==='en'?'Waiting: Notes is busy with other work':'等待中：Notes 正在處理其他工作'));
  const layout=await page.evaluate(()=>{const thread=document.querySelector('.thread'),dock=document.querySelector('.dock-col');return {thread:thread?{paddingLeft:getComputedStyle(thread).paddingLeft,paddingRight:getComputedStyle(thread).paddingRight}:null,dock:dock?{paddingLeft:getComputedStyle(dock).paddingLeft,paddingRight:getComputedStyle(dock).paddingRight}:null};});
  const filename=key+'.png';await page.screenshot({path:join(out,filename),fullPage:true});report.cases.push({key,view,version,width,theme,lang,filename,sha256:sha(readFileSync(join(out,filename))),failures,foreign,writes,overflow:state.overflow,layout});{const old=lang==='en'?'Waiting: Notes is busy with other work':'等待中：Notes 正在處理其他工作';const n=await page.evaluate(({old,neu}:any)=>{let n=0;const w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);while(w.nextNode()){const t=w.currentNode as Text;if(t.data.includes(old)){t.data=t.data.replace(old,neu);n++;}}return n;},{old,neu:WAIT[lang]});check(key+':swapped',n>0);await page.waitForTimeout(150);await page.screenshot({path:join(out,'new-'+key+'.png'),fullPage:true});}await context.close();context=undefined;
 }
 check('source-byte-identical',binding.every(x=>sha(readFileSync(join(repo,x.path)))===x.sha256));check('resource-bound',!stopped);
}catch(error){report.error=String(error);if(context){const page=context.pages()[0];if(page){report.debug={...report.debug,url:page.url(),body:await page.locator('body').innerText().catch(()=>''),html:(await page.content().catch(()=>'' )).slice(-10000)};await page.screenshot({path:join(out,'failure.png'),fullPage:true}).catch(()=>{});}}process.exitCode=1;}
finally{clearInterval(guard);await context?.close().catch(()=>{});await browser?.close().catch(()=>{});server.closeAllConnections();if(server.listening)await new Promise<void>(resolve=>server.close(()=>resolve()));await rig?.close();rmSync(home,{recursive:true,force:true});report.cleanedUp=true;writeFileSync(join(out,'report.json'),JSON.stringify(report,null,2));}
