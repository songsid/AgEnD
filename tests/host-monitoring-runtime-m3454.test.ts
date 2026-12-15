import {afterEach,describe,expect,it,vi} from 'vitest';
import {HostMonitoringHistory} from '../src/host-monitoring-history.js';
import {HostMonitoringRuntime} from '../src/host-monitoring-runtime.js';
afterEach(()=>vi.useRealTimers());
function fixture(raw:any={},history?:HostMonitoringHistory) {
 const config:{enabled:boolean;agent_footprint:boolean;wsl_drive?:string}={enabled:false,agent_footprint:false},events:string[]=[];
 const provider={platform:'linux' as const,host:()=>({cpu:{value:null},memory:{value:null}}),disks:()=>({result:Promise.resolve({volumes:[]}),stopped:Promise.resolve(),cancel(){}}),stop:vi.fn(async()=>{})};
 const pin=vi.fn((patches:Array<{path:string[];value:boolean}>)=>{events.push('commit');raw.monitoring ??={};for(const patch of patches)raw.monitoring[patch.path[1]]=patch.value;});
 const read=vi.fn(()=>raw),factory=vi.fn(()=>{events.push('factory');return provider;});
 const runtime=new HostMonitoringRuntime({history,drive:()=>config.wsl_drive,supported:()=>true,committed:()=>config,raw:read,pin,factory});
 return {runtime,config,raw,pin,read,factory,events,provider};
}
describe('committed host monitoring runtime bridge',()=>{
 it('cannot read config, discover providers or allocate timers before runtime start',()=>{
  vi.useFakeTimers();const f=fixture();for(let i=0;i<10;i++){f.runtime.apply();f.runtime.snapshot();expect(f.runtime.available()).toBe(false);}
  expect(f.read).not.toHaveBeenCalled();expect(f.factory).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);
 });
 it('pins the enabled default and disabled footprint before sampling',()=>{
  vi.useFakeTimers();const f=fixture();f.config.enabled=true;f.runtime.start();
  expect(f.raw.monitoring).toEqual({enabled:true,agent_footprint:false});expect(f.pin).toHaveBeenCalledTimes(1);expect(f.runtime.available()).toBe(true);
  expect(f.events).toEqual(['commit','factory']);f.runtime.stop();
 });
 it('keeps a previously saved false off and pins only the missing footprint',()=>{
  vi.useFakeTimers();const f=fixture({monitoring:{enabled:false}});f.runtime.start();
  expect(f.pin).toHaveBeenCalledWith([{path:['monitoring','agent_footprint'],value:false}]);
  expect(f.factory).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);f.runtime.stop();
 });
 it('commits missing false before the first opted-in factory and does not recurse from the writer',()=>{
  vi.useFakeTimers();const f=fixture({monitoring:{enabled:true}});f.config.enabled=true;
  f.pin.mockImplementationOnce(patches=>{f.events.push('commit');for(const patch of patches)f.raw.monitoring[patch.path[1]]=patch.value;f.runtime.apply();});
  f.runtime.start();expect(f.events).toEqual(['commit','factory']);expect(f.raw.monitoring.agent_footprint).toBe(false);f.runtime.stop();
 });
 it('refuses collection when pinning fails and never overwrites a concurrent monitoring edit',()=>{
  vi.useFakeTimers();const f=fixture({monitoring:{enabled:true}});f.config.enabled=true;f.pin.mockImplementation(()=>{throw Error('disk full')});f.runtime.start();
  expect(f.runtime.available()).toBe(false);expect(f.factory).not.toHaveBeenCalled();expect(f.runtime.snapshot().reason).toBe('monitoring_config_not_committed');expect(f.runtime.snapshot().platformSupported).toBe(true);
  const concurrent=fixture({monitoring:{enabled:true,agent_footprint:false}});concurrent.runtime.start();expect(concurrent.pin).not.toHaveBeenCalled();expect(concurrent.factory).not.toHaveBeenCalled();expect(concurrent.raw.monitoring.enabled).toBe(true);
 });
 it('reports unsupported local platforms without offering a misleading enable path',()=>{
  const factory=vi.fn();const runtime=new HostMonitoringRuntime({supported:()=>false,committed:()=>({enabled:false,agent_footprint:false}),raw:()=>({monitoring:{enabled:false,agent_footprint:false}}),pin(){},factory});runtime.start();expect(runtime.snapshot().platformSupported).toBe(false);expect(runtime.available()).toBe(false);expect(factory).not.toHaveBeenCalled();runtime.stop();
 });
 it('applies only committed enable/disable and never restarts from an apply after shutdown',async()=>{
  vi.useFakeTimers();const f=fixture({monitoring:{enabled:false}});f.runtime.start();f.config.enabled=true;f.raw.monitoring.enabled=true;f.runtime.apply();expect(f.factory).toHaveBeenCalledTimes(1);
  f.config.enabled=false;f.raw.monitoring.enabled=false;f.runtime.apply();expect(f.provider.stop).toHaveBeenCalledTimes(1);expect(vi.getTimerCount()).toBe(0);
  await Promise.resolve();f.runtime.stop();f.config.enabled=true;f.raw.monitoring.enabled=true;f.runtime.apply();expect(f.factory).toHaveBeenCalledTimes(1);expect(f.runtime.available()).toBe(false);
 });
 it('holds re-enable until startup/off cleanup physically completes, then reconciles',async()=>{
  vi.useFakeTimers();let release!:()=>void;let runtime:HostMonitoringRuntime;
  const cleanup=vi.fn(()=>new Promise<void>(r=>{release=r}));const history=new HostMonitoringHistory({path:'/fixture/history.sqlite',cleanup,unblocked:()=>runtime.apply()});
  const f=fixture({monitoring:{enabled:false}},history);runtime=f.runtime;runtime.start();expect(history.status().state).toBe('stopping');await Promise.resolve();
  f.config.enabled=true;f.raw.monitoring.enabled=true;runtime.apply();expect(f.factory).not.toHaveBeenCalled();
  release();for(let i=0;i<12;i++)await Promise.resolve();expect(f.factory).toHaveBeenCalledTimes(1);runtime.stop();
 });
 it('reports failed cleanup instead of clean Off and will not start a collector',async()=>{
  let runtime:HostMonitoringRuntime;const history=new HostMonitoringHistory({path:'/fixture/history.sqlite',cleanup:async()=>{throw Error('denied')},unblocked:()=>runtime.apply()});
  const f=fixture({monitoring:{enabled:false}},history);runtime=f.runtime;runtime.start();for(let i=0;i<12;i++)await Promise.resolve();
  expect(runtime.snapshot()).toMatchObject({state:'failed',reason:'history_cleanup_failed'});f.config.enabled=true;f.raw.monitoring.enabled=true;runtime.apply();expect(f.factory).not.toHaveBeenCalled();runtime.stop();
 });
 it('does fixed false cleanup even if pinning missing defaults fails, but never for a conflicting enabled edit',async()=>{
  const cleanup=vi.fn(async()=>{}),history=new HostMonitoringHistory({path:'/fixture/history.sqlite',cleanup});const f=fixture({monitoring:{enabled:false}},history);f.pin.mockImplementation(()=>{throw Error('readonly')});f.runtime.start();await Promise.resolve();expect(cleanup).toHaveBeenCalledTimes(1);expect(f.factory).not.toHaveBeenCalled();
  const conflict=vi.fn(async()=>{});fixture({monitoring:{enabled:true}},new HostMonitoringHistory({path:'/fixture/history.sqlite',cleanup:conflict})).runtime.start();expect(conflict).not.toHaveBeenCalled();await Promise.resolve();
 });
 it('drains the old provider when the explicit backing-drive selection changes',async()=>{
  vi.useFakeTimers();const f=fixture({monitoring:{enabled:true,agent_footprint:false}});f.config.enabled=true;f.runtime.start();
  f.config.wsl_drive='E';f.runtime.apply();
  expect(f.provider.stop).toHaveBeenCalledTimes(1);expect(f.factory).toHaveBeenCalledTimes(1);
  for(let i=0;i<12;i++)await Promise.resolve();expect(f.factory).toHaveBeenCalledTimes(2);f.runtime.stop();
 });
});
