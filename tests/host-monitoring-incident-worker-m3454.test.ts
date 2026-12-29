import {disabledHostHealth} from '../src/host-monitoring.js';
import {EventEmitter} from 'node:events';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {chmod,mkdtemp,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {HostMonitoringHistory,type HistoryIsolate} from '../src/host-monitoring-history.js';
import {HostAlertReserve,emptyHostAlerts} from '../src/host-monitoring-alert-store.js';
class Isolate extends EventEmitter implements HistoryIsolate {
 sent:any[]=[];terminate=vi.fn(async()=>0);unref=vi.fn();postMessage(value:any){this.sent.push(value);}
 ready(){this.emit('message',{op:'ready'});}
 answer(value:any){this.emit('message',{id:this.sent.at(-1).id,ok:true,value});}
}
async function tick(){for(let i=0;i<12;i++)await Promise.resolve();}
afterEach(()=>vi.useRealTimers());
describe('shared incident persistence ownership',()=>{
 it('starts only on opt-in, before a disk sample, without granting SQLite writes',async()=>{
  vi.useFakeTimers();const worker=new Isolate(),factory=vi.fn(),cleanup=vi.fn(async()=>{}),ready=vi.fn();let control!:Int32Array;
  const history=new HostMonitoringHistory({path:'/fixture/history',incidents:true,incidentReady:ready,cleanup,factory:(_,buffer)=>{factory();control=new Int32Array(buffer);return worker;}});
  expect((await history.incidentRead()).ok).toBe(false);expect(factory).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);
  history.configure(true);expect(factory).toHaveBeenCalledTimes(1);expect(Array.from(control)).toEqual([1,0]);worker.ready();expect(ready).toHaveBeenCalledTimes(1);
  const first=history.incidentRead(),second=history.incidentSave(1,emptyHostAlerts());expect((await history.incidentRead()).reason).toBe('incident_busy');expect(worker.sent).toHaveLength(1);
  worker.answer({sequence:1,document:emptyHostAlerts()});expect((await first).ok).toBe(true);expect(worker.sent.at(-1).op).toBe('incident-save');
  history.configure(false);expect(Array.from(control)).toEqual([0,0]);expect((await second).ok).toBe(false);expect(cleanup).not.toHaveBeenCalled();
  worker.emit('exit');await tick();expect(cleanup).toHaveBeenCalledTimes(1);expect(history.status().state).toBe('off');expect(vi.getTimerCount()).toBe(0);
 });
 it('does not launch the queued save when the current request times out',async()=>{
  vi.useFakeTimers();const worker=new Isolate();const history=new HostMonitoringHistory({path:'/fixture/history',incidents:true,factory:()=>worker,cleanup:async()=>{}});
  history.configure(true);worker.ready();const first=history.incidentRead(),queued=history.incidentSave(1,emptyHostAlerts());
  await vi.advanceTimersByTimeAsync(2000);expect((await first).ok).toBe(false);expect((await queued).ok).toBe(false);expect(worker.sent).toHaveLength(1);expect(worker.terminate).toHaveBeenCalledTimes(1);
  history.configure(false);worker.emit('exit');await tick();
 });
 it('reads and commits preallocated banks with history permission withdrawn, without opening SQLite',async()=>{
  const root=await mkdtemp(join(tmpdir(),'host-incident-worker-'));let read:Promise<any>|undefined;
  const history=new HostMonitoringHistory({path:join(root,'history.sqlite'),incidents:true,incidentReady:()=>{read=history.incidentRead();}});
  try {
   history.configure(true);await vi.waitFor(()=>expect(read).toBeDefined());const loaded=await read!;expect(loaded.ok).toBe(true);expect(loaded.value.document).toEqual(emptyHostAlerts());
   expect((await readdir(root)).sort()).toEqual(['history.sqlite.incidents','history.sqlite.incidents.tmp']);
   const saved=await history.incidentSave(loaded.value.sequence,emptyHostAlerts());expect(saved.ok).toBe(true);expect(saved.value.sequence).toBe(loaded.value.sequence+1);
  }finally{history.configure(false);await vi.waitFor(()=>expect(history.status().state).toBe('off'),{timeout:5000});expect(await readdir(root)).toEqual([]);await rm(root,{recursive:true,force:true});}
 });
});

it('replaces a timed-out incident worker only after exit and backoff, without replaying a save',async()=>{
 vi.useFakeTimers();
 let mono=0;
 const first=new Isolate(),second=new Isolate(),factory=vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
 const history=new HostMonitoringHistory({path:'/fixture/history',incidents:true,factory,monotonic:()=>mono,cleanup:async()=>{}});
 const sample=disabledHostHealth();sample.enabled=true;
 history.configure(true);first.ready();
 const save=history.incidentSave(1,emptyHostAlerts());
 await vi.advanceTimersByTimeAsync(2000);expect((await save).ok).toBe(false);
 mono=60000;history.ingest(sample);expect(factory).toHaveBeenCalledTimes(1);
 first.emit('exit');mono+=59999;history.ingest(sample);expect(factory).toHaveBeenCalledTimes(1);
 mono++;history.ingest(sample);expect(factory).toHaveBeenCalledTimes(2);
 second.ready();expect(second.sent).toEqual([]);
 const read=history.incidentRead();expect(second.sent[0].op).toBe('incident-read');
 second.answer({sequence:2,document:emptyHostAlerts()});expect((await read).ok).toBe(true);
 history.configure(false);second.emit('exit');await tick();
});

it('reopens the two banks after an unsafe open and keeps the newest valid .tmp sequence',async()=>{
 const root=await mkdtemp(join(tmpdir(),'incident-reopen-')),path=join(root,'history.sqlite');
 const banks=new HostAlertReserve(path);
 try{banks.open();banks.commit(1,emptyHostAlerts());}finally{banks.close();}
 await chmod(banks.files[1],0o644);
 let read:Promise<any>|undefined;
 const history=new HostMonitoringHistory({path,incidents:true,incidentReady:()=>{read=history.incidentRead();}});
 try{
  history.configure(true);await vi.waitFor(()=>expect(read).toBeDefined());
  expect((await read!).ok).toBe(false);
  await chmod(banks.files[1],0o600);
  expect(await history.incidentRead()).toMatchObject({ok:true,value:{sequence:2}});
  expect(await history.incidentSave(2,emptyHostAlerts())).toMatchObject({ok:true,value:{sequence:3}});
 }finally{
  history.configure(false);await vi.waitFor(()=>expect(history.status().state).toBe('off'),{timeout:5000});
  await rm(root,{recursive:true,force:true});
 }
});
