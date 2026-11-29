/** Scratch real Hub listener and synthetic directory; never a live Hub/directory/account. */
import { createRequire } from 'node:module';
import { createServer } from 'node:https';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { s3bRig } from '../../../tests/helpers/hub-s3b-rig.js';
import { provisionHubIdentity } from '../../../src/hub/tls.js';
const OUT=process.env.OUT!, REPO=process.env.REPO!, BASE=process.env.BASE!, PW=process.env.PW_DIR!;
const home=mkdtempSync(join(tmpdir(),'agend-email-capture-'));mkdirSync(OUT,{recursive:true});
const digest=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
const inputs=['panel-hub.js','hub-strings.js'];
const baseline=Object.fromEntries(inputs.map(n=>[n,execFileSync('git',['-C',REPO,'show',`${BASE}:src/ui/${n}`],{encoding:'utf8'})]));
const source=Object.fromEntries(inputs.map(n=>[n,{base:digest(baseline[n]!),candidate:digest(readFileSync(join(REPO,'src/ui',n)))}]));
await provisionHubIdentity({home,memberOrigin:'https://127.0.0.1:1'});
let rig:Awaited<ReturnType<typeof s3bRig>>|undefined,browser:any;
const server=createServer({key:readFileSync(join(home,'hub/keys/tls-key.pem')),cert:readFileSync(join(home,'hub/keys/tls-cert.pem'))},(req,res)=>{if(!rig?.http.handle(req,res)){res.writeHead(404);res.end();}});
const beta30=process.env.BETA30==='1';
const stages=beta30||process.env.STAGE==='after'?['after']:['before','after'];
const previous=stages.length===1&&!beta30?JSON.parse(readFileSync(join(OUT,'capture-inputs.json'),'utf8')):null;
const views:any[]=previous?.views.filter((v:any)=>v.stage==='before'||(process.env.KEY_STATES==='refused'&&v.stage==='signed-in'))??[];
try{
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const origin=`https://127.0.0.1:${(server.address() as any).port}`;
 rig=await s3bRig({webOrigin:origin});rig.addPerson('alex@example.test','Alex');rig.httpDeps.config={...rig.config,loginWithEmail:true};await rig.restartHttp();
 const pw=createRequire(PW+'/')('playwright-core');browser=await pw.chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox']});
 for(const stage of stages)for(const device of ['desk','phone'])for(const lang of ['en','zh-TW'])for(const theme of ['light','dark']){
  if(beta30 && (lang!=='zh-TW'||theme!==(device==='desk'?'light':'dark')))continue;
  const context=await browser.newContext({viewport:{width:device==='desk'?1366:390,height:device==='desk'?900:844},deviceScaleFactor:1,ignoreHTTPSErrors:true,isMobile:device==='phone',hasTouch:device==='phone',colorScheme:theme});
  await context.addInitScript(({lang,theme}:any)=>{localStorage.setItem('agend_lang',lang);localStorage.setItem('agend_theme',theme);localStorage.setItem('agend_tour_done','1');},{lang,theme});
  const page=await context.newPage(),errors:string[]=[],delivered:any[]=[];page.on('pageerror',(e:any)=>errors.push(String(e)));
  if(stage==='before')await page.route('**/*',async(route:any)=>{
   const u=new URL(route.request().url()),n=u.pathname.split('/').pop()!;
   if(inputs.includes(n)){const body=baseline[n];delivered.push({file:n,sha256:digest(body)});await route.fulfill({status:200,contentType:'text/javascript',body});}
   else if(u.pathname==='/ui/hub'){const response=await route.fetch();const body=(await response.text()).replace('data-hub-login="email-or-account"','data-hub-login="no-at"');await route.fulfill({response,body});}
   else await route.continue();
  });
  await page.goto(origin+'/ui/hub');await page.waitForSelector('#hubLogin');await page.locator('#hubLogin').fill('alex@example.test');await page.waitForTimeout(150);
  const hint=await page.locator('.hub-signin-form').innerText();
  if(stage==='after'&&!hint.includes(lang==='en'?'Sign in with your company email or AD account name.':'可以用公司 email 或 AD 帳號登入。'))throw Error('missing candidate hint');
  if(stage==='before'&&inputs.some(n=>delivered.filter(x=>x.file===n).length!==1))throw Error('baseline interception count');
  const spacing=await page.evaluate(()=>{
   const hint=document.querySelector('.hub-signin-form .note')!,input=document.querySelector('#hubLogin')!,label=document.querySelector('label[for=hubPassword]')!;
   return {above:hint.getBoundingClientRect().top-input.getBoundingClientRect().bottom,below:label.getBoundingClientRect().top-hint.getBoundingClientRect().bottom};
  });
  if(process.env.CHECK_HINT_SPACING==='1'&&(Math.abs(spacing.above-14)>1||Math.abs(spacing.below-14)>1))throw Error('hint spacing '+JSON.stringify(spacing));
  const file=`${stage}-${device}-${theme}-${lang}.png`;await page.screenshot({path:join(OUT,file),fullPage:true});
  views.push({file,stage,device,lang,theme,delivered,errors,spacing,autocomplete:await page.locator('#hubLogin').getAttribute('autocomplete'),overflow:await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)});
  if(errors.length||views.at(-1).overflow)throw Error('view error/overflow');
  if(['1','refused'].includes(process.env.KEY_STATES??'') && stage==='after' && (beta30 ? device==='desk' : ((device==='desk'&&theme==='light'&&lang==='en')||(device==='phone'&&theme==='dark'&&lang==='zh-TW')))){
   // Synthetic failure then success on the actual Hub HTTP/session/SQLite path. No live directory or browser credential store.
   await page.locator('#hubPassword').fill('fixture-wrong');
   await page.locator('.hub-signin-form button[type=submit]').click();
   await page.waitForFunction(()=>document.querySelector('#hubPassword')?.value==='');
   const failure=await page.locator('.hub-signin [role=alert]').innerText();
   if(!failure.includes(lang==='en'?"That account and password didn't work.":'帳號或密碼不正確。'))throw Error('missing generic refusal');
   const button=page.locator('.hub-signin-go');
   const hoverState=await button.evaluate((el:any)=>({disabled:el.disabled,hover:el.matches(':hover'),focused:document.activeElement===el,opacity:getComputedStyle(el).opacity}));
   if(hoverState.disabled)throw Error('refusal left sign-in disabled');
   await page.mouse.move(0,0);await page.waitForTimeout(20);
   const restingState=await button.evaluate((el:any)=>({disabled:el.disabled,hover:el.matches(':hover'),opacity:getComputedStyle(el).opacity}));
   if(restingState.disabled||restingState.opacity!=='1')throw Error('refusal resting state '+JSON.stringify(restingState));
   const failedFile=`refused-${device}-${theme}-${lang}.png`;
   await page.screenshot({path:join(OUT,failedFile),fullPage:true});
   views.push({file:failedFile,stage:'refused',device,lang,theme,errors:[...errors],overflow:await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),passwordCleared:true,hoverState,restingState});
   if(process.env.KEY_STATES==='refused'){await context.close();continue;}
   await page.locator('#hubPassword').fill('pw-'+'alex@example.test');
   await page.locator('.hub-signin-form button[type=submit]').click();
   await page.waitForFunction(()=>!document.querySelector('.hub-signin-form'));
   await page.waitForSelector('.hub-home');
   const successFile=`signed-in-${device}-${theme}-${lang}.png`;
   await page.screenshot({path:join(OUT,successFile),fullPage:true});
   views.push({file:successFile,stage:'signed-in',device,lang,theme,errors:[...errors],overflow:await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),signInFormRemoved:true});
   if(errors.length||views.slice(-2).some(v=>v.overflow))throw Error('key state error/overflow');
  }
  await context.close();
 }
 writeFileSync(join(OUT,'capture-inputs.json'),JSON.stringify({base:BASE,source,styles:{hintCssSha256:digest(readFileSync(join(REPO,'src/ui/shared/hub-signin.css')))},views},null,2));
}finally{await browser?.close();await rig?.close();await new Promise<void>(r=>server.close(()=>r()));rmSync(home,{recursive:true,force:true});}
