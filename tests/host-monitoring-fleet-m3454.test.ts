import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {describe,expect,it,vi} from 'vitest';
import yaml from 'js-yaml';
import {FleetManager} from '../src/fleet-manager.js';
import {NativeHostMonitoring} from '../src/host-monitoring-platform.js';
describe('monitoring Fleet lifecycle integration',()=>{
 it('load alone is inert; startup pins true, explicit off survives reload',async()=>{
  vi.useFakeTimers();const root=mkdtempSync(join(tmpdir(),'monitor-fleet-')),path=join(root,'fleet.yaml');
  writeFileSync(path,'instances: {}\nunknown_extension: keep-me\n');
  const host=vi.spyOn(NativeHostMonitoring.prototype,'host').mockReturnValue({cpu:{value:null},memory:{value:null}});
  const disks=vi.spyOn(NativeHostMonitoring.prototype,'disks').mockReturnValue({result:Promise.resolve({volumes:[]}),stopped:Promise.resolve(),cancel(){}});
  let fm:any;
  try{
   fm=new FleetManager(root);fm.loadConfig(path);expect(readFileSync(path,'utf8')).not.toContain('monitoring:');expect(fm.hostMonitoringAvailable()).toBe(false);expect(host).not.toHaveBeenCalled();
   fm.startHostMonitoringRuntime();expect(yaml.load(readFileSync(path,'utf8'))).toMatchObject({monitoring:{enabled:true,agent_footprint:false},unknown_extension:'keep-me'});
   expect(fm.hostMonitoringAvailable()).toBe(true);expect(host).toHaveBeenCalledTimes(1);expect(disks).toHaveBeenCalledTimes(1);
   fm.saveHostMonitoringSettings({enabled:false});await vi.waitFor(()=>expect(fm.hostHealthSnapshot().history.state).toBe('off'));expect(fm.hostHealthSnapshot().enabled).toBe(false);
   expect(yaml.load(readFileSync(path,'utf8'))).toMatchObject({monitoring:{enabled:false,agent_footprint:false}});
   fm.loadConfig(path);expect(fm.fleetConfig.monitoring.enabled).toBe(false);
   fm.hostMonitor.apply();expect(fm.hostMonitoringSuggested()).toBe(false);expect(host).toHaveBeenCalledTimes(1);
  }finally{fm?.hostMonitor?.stop();if(fm)await vi.waitFor(()=>expect(fm.hostHistory.status().state).toBe('off'));vi.restoreAllMocks();vi.useRealTimers();rmSync(root,{recursive:true,force:true});}
 });
});

it.each(['dismiss','enable'])('keeps an earlier off until a decision and remembers %s across Fleet restarts',async decision=>{
 vi.useFakeTimers();
 const root=mkdtempSync(join(tmpdir(),'monitor-choice-')),path=join(root,'fleet.yaml');
 writeFileSync(path,'instances: {}\nmonitoring: {enabled: false, agent_footprint: false}\n');
 const host=vi.spyOn(NativeHostMonitoring.prototype,'host').mockReturnValue({cpu:{value:null},memory:{value:null}});
 vi.spyOn(NativeHostMonitoring.prototype,'disks').mockReturnValue({result:Promise.resolve({volumes:[]}),stopped:Promise.resolve(),cancel(){}});
 let fm:any;
 try {
  for(const first of [true,false]){
   fm=new FleetManager(root);fm.loadConfig(path);fm.startHostMonitoringRuntime();
   expect(fm.hostMonitoringSuggested()).toBe(first);
   expect(fm.hostNeedsYouItems().map((item:any)=>item.id)).toEqual(first?['host:monitoring-suggestion']:[]);
   expect(fm.hostHealthSnapshot().enabled).toBe(false);
   if(first){
    expect(host).not.toHaveBeenCalled();
    if(decision==='dismiss') fm.dismissHostMonitoringSuggestion();
    else {
     const save=vi.spyOn(fm,'saveFleetConfig').mockImplementationOnce(()=>{throw Error('disk full')});
     expect(()=>fm.saveHostMonitoringSettings({enabled:true})).toThrow('disk full');
     expect(fm.hostMonitoringSuggested()).toBe(true);
     save.mockRestore();
     fm.saveHostMonitoringSettings({enabled:true});
     await vi.waitFor(()=>expect(fm.hostHealthSnapshot().enabled).toBe(true),{timeout:4000});
     expect(fm.hostMonitoringSuggested()).toBe(false);
     // A later manual YAML change must not bring the suggestion back.
     writeFileSync(path,'instances: {}\nmonitoring: {enabled: false, agent_footprint: false}\n');
    }
    expect(fm.hostNeedsYouItems()).toEqual([]);
   }
   fm.hostMonitor.stop();await vi.waitFor(()=>expect(fm.hostHistory.status().state).toBe('off'));
  }
  expect(host).toHaveBeenCalledTimes(decision==='dismiss'?0:1);
 } finally {fm?.hostMonitor?.stop();vi.restoreAllMocks();vi.useRealTimers();rmSync(root,{recursive:true,force:true});}
});

it('dates unavailable host alerts from the failure, not the epoch or the latest page refresh',()=>{
 const items=()=> (FleetManager.prototype as any).hostNeedsYouItems.call({
  hostMonitoringSuggested:()=>false,
  hostAlerts:{snapshot:()=>({state:'failed',needsYou:true,failedAt:1798500000000})},
 });
 expect(items()).toMatchObject([{id:'host:unavailable',since:1798500000000}]);
});
