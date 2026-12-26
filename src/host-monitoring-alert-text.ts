import type {HostAlertRecord} from './host-monitoring-alert-policy.js';
import type {HostAlertPending} from './host-monitoring-alert-store.js';
const kindLabels=(zh:boolean)=>zh?{cpu:'CPU',memory:'記憶體壓力',filesystem:'檔案系統','backing-drive':'存放 WSL 的 Windows 磁碟',inodes:'inode'}:{cpu:'CPU',memory:'Memory pressure',filesystem:'Filesystem','backing-drive':'Windows backing drive',inodes:'Inodes'};
const levelLabel=(r:HostAlertRecord,zh:boolean)=>r.level==='urgent'?(zh?'緊急':'Urgent'):(zh?'注意':'Warning');
const diskSuffix=(r:HostAlertRecord)=>r.key.startsWith('disk:')?' · '+r.key.slice(-6):'';
/** One open alert for a Needs you line: its level and what it is about, no reading (a live value would edit the chat's list at every sample). */
export function hostAlertLabel(r:HostAlertRecord,locale:string):string {const zh=locale==='zh-TW';return `${levelLabel(r,zh)} · ${kindLabels(zh)[r.kind]}${diskSuffix(r)}`;}
/** No paths, actors or raw commands in a General summary. Each disk keeps a short opaque identity. */
export function hostAlertSummary(changes:Array<{transition:HostAlertPending['transition'];record:HostAlertRecord}>,locale:string):string {
 const zh=locale==='zh-TW',labels=kindLabels(zh);
 return [zh?'主機狀態':'Host health',...changes.map(({transition,record:r})=>{
  const status=transition==='resolved'?(zh?'已恢復':'Recovered'):levelLabel(r,zh);
  const value=r.kind==='backing-drive'?(r.value/1024**3).toFixed(1)+(zh?' GiB 可用':' GiB free'):r.kind==='memory'?(zh?['正常','偏高','嚴重']:['normal','elevated','critical'])[r.value]:r.value.toFixed(1)+'%';
  return `${status}: ${labels[r.kind]}${diskSuffix(r)} · ${value}${transition==='reminder'?(zh?'（再次提醒）':' (reminder)'):''}`;
 }),zh?'在網頁開啟 Fleet → 主機狀態：/ui/fleet/host-health':'Open Fleet → Host health: /ui/fleet/host-health'].join('\n');
}
