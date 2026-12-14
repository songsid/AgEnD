import {createReadStream} from 'node:fs';
import {afterEach,describe,expect,it} from 'vitest';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {MONITOR_MOUNT_BYTES,parseMonitorMounts,readMonitorKernelFile,NativeHostMonitoring,type MonitorRunner} from '../src/host-monitoring-platform.js';
const roots:string[]=[];afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
const mount=(i:number,path:string,type='ext4',source='/dev/sda',options='rw')=>`${i} 1 8:${i} / ${path} ${options} - ${type} ${source} rw`;
const table=[mount(1,'/'),mount(2,'/mnt/c','9p','C:\\'),mount(3,'/mnt/e','9p','E:\\'),...Array.from({length:150},(_,i)=>mount(i+4,`/fixture/mount-${i}`,'ext4','/dev/sda','rw,option='+'x'.repeat(200)))].join('\n')+'\n';
describe('bounded large kernel mount inventories',()=>{
 it('keeps a valid153-record inventory above32KiB, including root and Windows backing mounts',async()=>{
  expect(Buffer.byteLength(table)).toBeGreaterThan(32768);expect(Buffer.byteLength(table)).toBeLessThan(65536);const rows=parseMonitorMounts(table);expect(rows).toHaveLength(153);expect(rows.filter(m=>m.drive).map(m=>m.drive)).toEqual(['C','E']);
  const calls:string[][]=[];const run:MonitorRunner=(file,args)=>{calls.push([file,...args]);return{result:Promise.resolve(file.endsWith('.exe')?'E\n':'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda 100000 20000 80000 20% /\n'),stopped:Promise.resolve(),kill(){}};};
  const provider=new NativeHostMonitoring({platform:'wsl',statePath:'/state',memory:()=>({level:'unknown',memory:null,sampledAt:null,recovering:false,samples:0,trend:null}),readMounts:async()=>table,run});
  try{const flight=provider.disks();const result=await flight.result;await flight.stopped;expect(result?.backingDrive).toBe('identified');expect(result?.volumes.some(v=>v.roles.includes('state')&&v.availableBytes!==null)).toBe(true);expect(result?.volumes.find(v=>v.roles.includes('wsl-backing'))?.drive).toBe('E');expect(calls).toHaveLength(4);}finally{await provider.stop();}
 });
 it.each(['linux','wsl'] as const)('samples %s root and state with a large mount list and no backing drive',async platform=>{
  const root=await mkdtemp(join(tmpdir(),'monitor-kernel-'));roots.push(root);
  const path=join(root,'mountinfo');
  const inventory=[mount(1,'/'),mount(2,'/mnt/c','9p','C:\\'),...Array.from({length:700},(_,i)=>
   mount(i+3,`/fixture/mount-${i}`,'ext4','/dev/sda','rw,option='+'x'.repeat(210)))].join('\n');
  expect(Buffer.byteLength(inventory)).toBeGreaterThan(112057);
  await writeFile(path,inventory);
  const calls:string[]=[];
  const run:MonitorRunner=(file,args)=>{
   if(file==='/bin/df')calls.push(args[1]);
   return {result:Promise.resolve(file==='/bin/df'?'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda 100000 20000 80000 20% /\n':null),stopped:Promise.resolve(),kill(){}};
  };
  const provider=new NativeHostMonitoring({platform,statePath:'/state',memory:()=>({level:'unknown',memory:null,sampledAt:null,recovering:false,samples:0,trend:null}),
   readMounts:()=>createReadStream(path,{encoding:'utf8',highWaterMark:1024}),run});
  try{
   const flight=provider.disks();const result=await flight.result;await flight.stopped;
   expect(calls).toEqual(['/','/state']);
   expect(result?.backingDrive).toBe(platform==='wsl'?'unknown':'not-applicable');
   expect(result?.volumes).toMatchObject([{roles:['root','state'],shared:true,availableBytes:81920000,sampledAt:expect.any(Number)}]);
  }finally{await provider.stop();}
 });
 it.each(['linux','wsl'] as const)('retries failed %s discovery on the next disk sample and respects a late network mount',async platform=>{
  let reads=0;
  const calls:string[]=[];
  async function* readMounts(){
   reads++;
   yield mount(1,'/')+'\n';
   if(reads===1)throw new Error('interrupted');
   yield (mount(2,'/other')+'\n').repeat(700);
   yield mount(3,'/state','nfs','remote:/data');
  }
  const provider=new NativeHostMonitoring({platform,statePath:'/state/db',readMounts,monotonic:()=>0,
   memory:()=>({level:'unknown',memory:null,sampledAt:null,recovering:false,samples:0,trend:null}),
   run:(_,args)=>{calls.push(args[1]);return {result:Promise.resolve(null),stopped:Promise.resolve(),kill(){}};}});
  const sample=async()=>{const flight=provider.disks();const value=await flight.result;await flight.stopped;return value;};
  try{
   expect((await sample())?.volumes.map(v=>v.reason)).toEqual(['filesystem_not_identified','filesystem_not_identified']);
   expect(calls).toEqual([]);
   expect((await sample())?.volumes[1].reason).toBe('network_filesystem_not_sampled');
   expect(calls).toEqual(['/']);
   await sample();
   expect(reads).toBe(2);
  }finally{await provider.stop();}
 });
 it.each(['rows','line','malformed'])('discards the entire stream on a %s limit or parse failure',async kind=>{
  const {discoverMounts}=await import('../src/host-monitoring/transport.js');
  async function* readMounts(){
   yield mount(1,'/')+'\n';
   yield kind==='rows'?(mount(2,'/other')+'\n').repeat(8192):kind==='line'?mount(3,'/state')+'x'.repeat(65536):'invalid';
  }
  expect(await discoverMounts({statePath:'/state',readMounts,memory:()=>{throw Error();}},parseMonitorMounts,()=>false)).toEqual([]);
 });
 it('reads only an explicit bounded kernel budget and refuses overflow',async()=>{
  const root=await mkdtemp(join(tmpdir(),'monitor-kernel-'));roots.push(root);const path=join(root,'mountinfo');await writeFile(path,table);
  const read=readMonitorKernelFile as (path:string,limit?:number)=>Promise<string|null>;
  expect(await read(path)).toBeNull();expect(await read(path,65536)).toBe(table);await writeFile(path,'x'.repeat(65537));expect(await read(path,65536)).toBeNull();expect(await read(path,1024**2)).toBeNull();
  await writeFile(path,table+'x'.repeat(MONITOR_MOUNT_BYTES));
  expect(await read(path,MONITOR_MOUNT_BYTES)).toBeNull();
 });
 it('never truncates away a later overmount and then treats the root match as safe',()=>{
  const tooMany=[mount(1,'/'),...Array.from({length:512},(_,i)=>mount(i+2,`/p${i}`))].join('\n');expect(Buffer.byteLength(tooMany)).toBeLessThan(MONITOR_MOUNT_BYTES);expect(parseMonitorMounts(tooMany)).toEqual([]);expect(parseMonitorMounts(table+'x'.repeat(MONITOR_MOUNT_BYTES))).toEqual([]);
 });
});
