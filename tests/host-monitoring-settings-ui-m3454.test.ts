import { beforeAll,afterAll,afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import {page,h,settle,type AppPage} from './helpers/app-harness.js';
import {fire} from './helpers/mini-dom.js';
import {FOOTPRINT_ROOTS,FOOTPRINT_ROWS} from '../src/host-monitoring-footprint-policy.js';
const realFetch=globalThis.fetch;
let p:AppPage,Component:any,i18n:any;const staged=new Map();let ctx:any;
beforeAll(async()=>{p=page({url:'http://localhost/settings/notifications'});i18n=await import('/assets/app-i18n.js');Component=(await import('/ui/js/settings-host-monitoring.js')).HostMonitoringSettings});
beforeEach(()=>{staged.clear();i18n.setLang('en',{store:false});ctx={fleet:{},schema:{host_monitoring:true,host_monitoring_page:true,host_monitoring_agents:true},drafts:new Map(),stage:(k:string,v:any)=>staged.set(k,v),unstage:(k:string)=>staged.delete(k)};globalThis.fetch=vi.fn(async()=>({ok:true,json:async()=>({platform:null})}))as any;globalThis.confirm=()=>true});
afterEach(async()=>{await p.unmount();delete (globalThis as any).confirm});afterAll(()=>{globalThis.fetch=realFetch;p.restore();});
const input=(id:string)=>p.root.querySelector('#'+id);
const toggle=async(id:string,value:boolean)=>{const el=input(id);el.checked=value;fire(el,'change');await settle(12)};
describe('shared Settings monitoring card',()=>{
 it.each(['en','zh-TW'])('names actual agent and whole-computer process caps and over-limit behavior (%s)',async locale=>{
  i18n.setLang(locale,{store:false});await p.mount(h(Component,{ctx}));const hint=p.root.querySelector('#hostMonitoringAgents-hint').textContent;expect(hint).toContain(String(FOOTPRINT_ROOTS));expect(hint).toContain(String(FOOTPRINT_ROWS));expect(hint).toContain(locale==='en'?'on the AgEnD computer':'全機');expect(hint).toContain(locale==='en'?'unavailable':'無法取得');
 });
 it('starts host monitoring on and agent sampling off without staging changes',async()=>{
  await p.mount(h(Component,{ctx}));expect(input('hostMonitoringEnabled').checked).toBe(true);expect(input('hostMonitoringAgents').checked).toBe(false);expect(input('hostMonitoringAgents').disabled).toBe(false);expect(staged.size).toBe(0);expect(p.root.textContent).toContain('Host monitoring is on by default. Turning it off stops sampling and removes the history.');
 });
 it.each([undefined,false,null,'true'])('renders no card or staged write without a real capability: %j',async capability=>{
  ctx.schema={host_monitoring:capability};await p.mount(h(Component,{ctx}));expect(input('hostMonitoringEnabled')).toBeNull();expect(p.root.textContent).not.toContain('Host monitoring');expect(staged.size).toBe(0);
 });
 it.each([undefined,false,null,'true'])('hides a live collector until its page is really available: %j',async pageCapability=>{
  ctx.schema.host_monitoring_page=pageCapability;await p.mount(h(Component,{ctx}));expect(input('hostMonitoringEnabled')).toBeNull();expect(staged.size).toBe(0);expect(globalThis.fetch).not.toHaveBeenCalled();
 });
 it('offers only cached drive letters and stages an explicit fallback without probing',async()=>{
  globalThis.fetch=vi.fn(async()=>({ok:true,json:async()=>({platform:'wsl',disks:{value:{availableDrives:['C','E','/bad','e']}}})}))as any;
  await p.mount(h(Component,{ctx}));await settle(12);const select=input('hostMonitoringDrive');expect([...select.querySelectorAll('option')].map((n:any)=>n.value)).toEqual(['','C','E']);
  select.value='E';fire(select,'change');await settle(12);expect(staged.get('host-monitoring').request.body).toEqual({enabled:true,agent_footprint:false,wsl_drive:'E'});
  expect(globalThis.fetch).toHaveBeenCalledWith('/ui/host-health');
 });
 it('stages two explicit booleans; cancels disabling before the draft changes',async()=>{
  ctx.fleet.monitoring={enabled:false};await p.mount(h(Component,{ctx}));expect(input('hostMonitoringEnabled').checked).toBe(false);await toggle('hostMonitoringEnabled',true);
  expect(staged.get('host-monitoring').request.body).toEqual({enabled:true,agent_footprint:false});
  globalThis.confirm=()=>false;await toggle('hostMonitoringEnabled',false);
  expect(staged.get('host-monitoring').request.body.enabled).toBe(true);expect(input('hostMonitoringEnabled').checked).toBe(true);
 });
 it('restores the saved-on checked display on Cancel, and switches off only on confirmation',async()=>{
  ctx.fleet.monitoring={enabled:true,agent_footprint:false};await p.mount(h(Component,{ctx}));
  globalThis.confirm=()=>false;await toggle('hostMonitoringEnabled',false);
  expect(input('hostMonitoringEnabled').checked).toBe(true);expect(ctx.fleet.monitoring.enabled).toBe(true);expect(staged.size).toBe(0);
  globalThis.fetch=vi.fn(async()=>({ok:true,json:async()=>({platform:null})}))as any;globalThis.confirm=()=>true;await toggle('hostMonitoringEnabled',false);
  expect(input('hostMonitoringEnabled').checked).toBe(false);expect(staged.get('host-monitoring').request.body).toEqual({enabled:false,agent_footprint:false});
 });
 it('hides even a configured-on host when the collector is absent',async()=>{
  ctx.fleet.monitoring={enabled:true,agent_footprint:true};ctx.schema={};await p.mount(h(Component,{ctx}));expect(input('hostMonitoringEnabled')).toBeNull();expect(staged.size).toBe(0);
 });
 it('unstages an edit when collection capability disappears',async()=>{
  ctx.fleet.monitoring={enabled:false};await p.mount(h(Component,{ctx}));expect(input('hostMonitoringEnabled').checked).toBe(false);await toggle('hostMonitoringEnabled',true);expect(staged.size).toBe(1);
  ctx.schema={host_monitoring:false};await p.mount(h(Component,{ctx}));expect(input('hostMonitoringEnabled')).toBeNull();expect(staged.size).toBe(0);
 });
 it('keeps bounded storage, variable background/process costs and off semantics visible in Traditional Chinese',async()=>{
  i18n.setLang('zh-TW',{store:false});await p.mount(h(Component,{ctx}));expect(p.root.textContent).toContain('本機資料最多 64 MiB');expect(p.root.textContent).toContain('記憶體與寫入量依電腦而異');expect(p.root.textContent).toContain('在背景保存歷史');expect(p.root.textContent).toContain('不掃描工作區');expect(p.root.textContent).toContain('主機監測預設開啟。關閉後會停止取樣並刪除歷史紀錄。');
 });
});
describe('M-4276 WSL update notice',()=>{
 it.each([['en','The AgEnD computer runs WSL 2.6.1.0.','Updating stops WSL, and AgEnD with it, until they start again.'],['zh-TW','AgEnD 電腦的 WSL 是 2.6.1.0 版。','更新會停止 WSL，AgEnD 也會一起停止，直到它們再次啟動。']])('shows the version and wsl --update as code (%s), never wsl --shutdown',async(locale,first,last)=>{
  i18n.setLang(locale,{store:false});
  globalThis.fetch=vi.fn(async()=>({ok:true,json:async()=>({platform:'wsl',wslUpdate:{version:'2.6.1.0'}})}))as any;
  await p.mount(h(Component,{ctx}));await settle(12);
  const notice=p.root.querySelector('[data-wsl-update]');expect(notice).toBeTruthy();
  expect(notice.textContent).toContain(first);expect(notice.textContent).toContain(last);
  expect(notice.querySelector('code').textContent).toBe('wsl --update');
  expect(notice.textContent).not.toContain('{');expect(notice.textContent).not.toMatch(/--shutdown/);
  expect(globalThis.fetch).toHaveBeenCalledTimes(1);
 });
 it.each([['wsl',true],['linux',false],['darwin',false]])('the off note names the daily WSL version check only on WSL (%s)',async(platform,shown)=>{
  ctx.schema={...ctx.schema,host_monitoring_platform:platform};
  globalThis.fetch=vi.fn(async()=>({ok:true,json:async()=>({platform:null})}))as any;
  await p.mount(h(Component,{ctx}));await settle(12);
  const note=p.root.querySelector('[data-wsl-check]');
  if(shown){expect(note.textContent).toBe('On WSL, AgEnD also checks the WSL version at startup and once a day for the update notice, even while monitoring is off.');}else expect(note).toBeNull();
 });
 it('no notice without the field (3.0.1 or later, not WSL, or not read)',async()=>{
  globalThis.fetch=vi.fn(async()=>({ok:true,json:async()=>({platform:'wsl'})}))as any;
  await p.mount(h(Component,{ctx}));await settle(12);
  expect(p.root.querySelector('[data-wsl-update]')).toBeNull();
 });
});

it.each(['enable','dismiss'])('offers a stored off without a write, then sends only %s',async suggestion=>{
 ctx.fleet.monitoring={enabled:false};ctx.schema.host_monitoring_suggestion=true;ctx.reload=vi.fn();
 const writes:any[]=[];
 globalThis.fetch=vi.fn(async(url,options)=>{
  if(options?.method==='PUT')writes.push([url,JSON.parse(options.body)]);
  return {ok:true,status:200,json:async()=>({ok:true})};
 }) as any;
 await p.mount(h(Component,{ctx}));await settle(8);
 const buttons=p.root.querySelectorAll('[data-monitoring-suggestion] button');
 expect(buttons.map((b:any)=>b.textContent)).toEqual(['Turn on',"Don't show again"]);
 expect(input('hostMonitoringEnabled').checked).toBe(false);
 expect(writes).toEqual([]);expect(staged.size).toBe(0);
 fire(buttons[suggestion==='enable'?0:1],'click');await settle(12);
 expect(writes).toEqual([['/api/settings/fleet/monitoring',{suggestion}]]);
 expect(ctx.reload).toHaveBeenCalledOnce();expect(staged.size).toBe(0);
 expect(p.root.querySelector('[data-monitoring-suggestion]')).toBeNull();
});
it('links the single Needs you suggestion to the monitoring controls without reporting an alert',async()=>{
 const app=await import('/assets/app-store.js'),N=await import('/ui/js/panel-needs.js');
 app.appStore.set({ready:true,needsLoaded:true,proposals:[],instances:[],needs:[{id:'host:monitoring-suggestion',type:'host',instance:'',reason:'host_health',since:0}]});
 await p.mount(h(N.NeedsPanel,{route:{panel:'needs'},navKey:'needs:|1|en'}));await settle(6);
 expect(p.root.querySelector('a.n-detail')?.getAttribute('href')).toContain('notifications#host-monitoring');
 expect(p.root.textContent).toContain('Turn on host monitoring');
});
