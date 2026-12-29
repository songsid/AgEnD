import {detectMonitoringPlatform} from './host-monitoring-defaults.js';
import type {MonitoringPlatform} from './host-monitoring.js';
/** Owner-fenced cache and delivery coordinator. All incident I/O belongs to the existing worker. */
import {randomBytes} from 'node:crypto';
import {HostAlertWindow,validateHostAlertRule,type HostAlertRecord,type HostAlertTransition} from './host-monitoring-alert-policy.js';
import {emptyHostAlerts,validateHostAlertDocument,type HostAlertDocument,type HostAlertPending} from './host-monitoring-alert-store.js';
import {defaultHostAlertSettings,parseHostAlertSettings,hostAlertRuleFor,type HostAlertSettings} from './host-monitoring-alert-settings.js';
import {hostAlertResources} from './host-monitoring-alert-resources.js';
import {DISK_SAMPLE_MS,type HostHealthSnapshot} from './host-monitoring.js';
type Answer={ok:boolean;value?:{sequence:number;document:HostAlertDocument};reason?:string};
interface Options {
 platform?:MonitoringPlatform;
 persistence:{incidentRead():Promise<Answer>;incidentSave(sequence:number,document:HostAlertDocument):Promise<Answer>};
 now?:()=>number;monotonic?:()=>number;token?:()=>string;
 deliver(records:Array<{transition:HostAlertPending['transition'];record:HostAlertRecord}>,ack:(delivered:boolean)=>void):boolean;
 changed?():void;
 failed?(reason:string,cause:string):void;
}
export interface HostAlertsSnapshot {state:'off'|'starting'|'ready'|'failed';reason?:string;failedAt?:number;needsYou:boolean;general:boolean;active:HostAlertRecord[];resolved:HostAlertRecord[];pending:number}
/** Queue bounds: one running operation, at most four explicit edits, one latest sample, one delivery receipt. */
export class HostMonitoringAlerts {
 private enabled=false;private workerReady=false;private epoch=0;private loaded=false;private failure:string|undefined;
 private failureCause?:string;private failedAt?:number;private retryAt=Infinity;
 private settings=defaultHostAlertSettings();private sequence=0;private document=emptyHostAlerts();private windows=new Map<string,HostAlertWindow>();
 private absent=new Map<string,{inventory:string;sample:number;since:number;last:number}>();
 private busy=false;private edits:Array<{run:()=>Promise<void>;resolve:(ok:boolean)=>void}>=[];private latest:HostHealthSnapshot|null=null;
 private receipt:{flight:Flight;delivered:boolean}|null=null;private flight:Flight|null=null;
 private now:()=>number;private monotonic:()=>number;private platform:MonitoringPlatform;
 constructor(private readonly options:Options){this.platform=options.platform??detectMonitoringPlatform();this.now=options.now??Date.now;this.monotonic=options.monotonic??(()=>performance.now());}
 configure(enabled:boolean,settings:HostAlertSettings=this.settings):void {
  const next=parseHostAlertSettings(settings),changed=JSON.stringify(next)!==JSON.stringify(this.settings);this.settings=next;
  if(enabled===this.enabled&&!changed)return;
  this.enabled=enabled;if(!enabled)this.workerReady=false;this.epoch++;this.loaded=false;this.failure=undefined;this.failureCause=undefined;this.failedAt=undefined;this.retryAt=Infinity;this.document=emptyHostAlerts();this.windows.clear();this.absent.clear();this.latest=null;this.receipt=null;
  for(const edit of this.edits.splice(0))edit.resolve(false);this.publish();if(enabled&&this.workerReady)this.ready();
 }
 unavailable(reason='incident_settings_invalid'):void {if(this.enabled){this.epoch++;this.fail(reason);}}
 stop():void {this.workerReady=false;this.configure(false);}
 /** Called after the persistence worker is ready. No retries or extra timers while off. */
 ready():void {
  this.workerReady=true;
  if(!this.enabled||this.loaded||this.busy||this.failure&&this.monotonic()<this.retryAt)return;
  const epoch=this.epoch;this.busy=true;
  void this.options.persistence.incidentRead().then(async answer=>{
   if(!this.current(epoch))return;
   if(!answer.ok||!answer.value)throw Error(answer.reason??'incident_load_failed');validateHostAlertDocument(answer.value.document);
   // A failed commit may have made it to disk. Rebuild from the winning
   // bank, never from the speculative windows or a stale sequence.
   this.windows.clear();this.absent.clear();
   this.sequence=answer.value.sequence;this.document=answer.value.document;
   // Reconcile saved warnings before publishing Ready or dispatching their outbox.
   // Retire by policy change, without sending a false pressure-recovery message.
   const retired=this.document.active.filter(record=>record.kind==='memory'&&record.level==='warning'&&hostAlertRuleFor(this.settings,record.key,record.kind,this.platform).criticalOnly===true);
   if(retired.length){
    const document=structuredClone(this.document),keys=new Set(retired.map(record=>record.key)),now=this.now();
    document.active=document.active.filter(record=>!keys.has(record.key));
    document.resolved=[...document.resolved,...retired.map(record=>({...record,revision:record.revision+1,updatedAt:now,resolvedAt:now}))].slice(-500);
    document.pending=document.pending.filter(p=>!keys.has(p.key)&&(p.transition!=='resolved'||document.resolved.some(r=>r.key===p.key&&r.revision===p.revision)));
    await this.save(document,epoch);if(!this.current(epoch))return;
   }
   for(const record of this.document.active)this.windows.set(record.key,new HostAlertWindow(record.key,hostAlertRuleFor(this.settings,record.key,record.kind,this.platform),record));
   // A successful read alone does not prove that a failed notification
   // receipt or sample can be saved. Keep the original timestamp until settled.
   if(this.failure){
    const receipt=this.receipt,sample=this.latest;
    this.receipt=null;this.latest=null;
    try {
     if(receipt)await this.received(receipt);
     if(sample&&this.current(epoch))await this.observe(sample,epoch);
    } catch(error) {
     if(this.current(epoch))this.fail('incident_save_failed',error);
     return;
    }
    if(!this.current(epoch))return;
   }
   this.failure=undefined;this.failureCause=undefined;this.failedAt=undefined;this.retryAt=Infinity;this.loaded=true;this.publish();
  }).catch(error=>{if(this.current(epoch))this.fail('incident_load_failed',error);}).finally(()=>{this.busy=false;this.drain();});
 }
 snapshot():HostAlertsSnapshot {return {state:!this.enabled?'off':this.failure?'failed':this.loaded?'ready':'starting',...(this.failure?{reason:this.failure,failedAt:this.failedAt}:{}),needsYou:this.settings.needsYou,general:this.settings.general,active:this.document.active.map(record=>{const live=this.windows.get(record.key)?.snapshot();return live?.revision===record.revision?{...structuredClone(record),value:live.value,updatedAt:live.updatedAt}:structuredClone(record);}),resolved:structuredClone(this.document.resolved.slice(-50)),pending:this.document.pending.length};}
 ingest(snapshot:HostHealthSnapshot):void {
  if(!this.enabled||!snapshot.enabled)return;
  // Only collector ticks drive recovery. Reading Needs you never starts I/O.
  if(this.failure&&(this.busy||this.monotonic()<this.retryAt))return;
  this.latest=structuredClone(snapshot);
  if(this.failure){if(this.workerReady)this.ready();return;}
  this.drain();
 }
 act(key:string,revision:number,actor:string,snoozeMs?:number):Promise<boolean> {
  if(!this.enabled||!this.loaded||this.failure||this.edits.length>=4||!this.windows.has(key)||this.windows.get(key)!.snapshot()?.revision!==revision)return Promise.resolve(false);
  if(!/^[a-zA-Z0-9:_-]{1,128}$/.test(actor)||(snoozeMs!==undefined&&(!Number.isSafeInteger(snoozeMs)||snoozeMs<60000||snoozeMs>86400000)))return Promise.resolve(false);
  return new Promise(resolve=>{this.edits.push({resolve,run:async()=>{
   const window=this.windows.get(key),record=window?.snapshot();if(!window||!record||record.revision!==revision)throw Error('stale_incident');
   if(snoozeMs===undefined)window.acknowledge(actor,this.now());else window.snooze(this.now(),snoozeMs);
   const document=structuredClone(this.document);document.active=document.active.map(r=>r.key===key?window.snapshot()!:r);await this.save(document,this.epoch);
  }});this.drain();});
 }
 private current(epoch:number){return this.enabled&&this.epoch===epoch;}
 private publish(){try{this.options.changed?.();}catch{/* Notification consumers cannot disrupt collection. */}}
 private fail(reason:string,error?:unknown){
  const message=error instanceof Error?error.message:'';
  const cause=/^(?:incident|history|invalid|unsafe|unbound|duplicate|incomplete)_[a-z_]{1,64}$/.test(message)?message:'unknown';
  if(this.failure!==reason||this.failureCause!==cause){
   try{this.options.failed?.(reason,cause);}catch{/* Logging must not block recovery. */}
  }
  this.failureCause=cause;
  this.failedAt??=this.now();
  this.failure=reason;this.loaded=false;this.latest=null;
  this.retryAt=reason==='incident_load_failed'||reason==='incident_save_failed'?this.monotonic()+60_000:Infinity;
  for(const edit of this.edits.splice(0))edit.resolve(false);
  this.publish();
 }
 private async save(document:HostAlertDocument,epoch:number):Promise<void>{
  validateHostAlertDocument(document);const answer=await this.options.persistence.incidentSave(this.sequence,document);
  if(!this.current(epoch))throw Error('incident_epoch_changed');
  if(!answer.ok||!answer.value)throw Error(answer.reason??'incident_save_failed');validateHostAlertDocument(answer.value.document);
  this.sequence=answer.value.sequence;this.document=answer.value.document;this.publish();
 }
 private drain():void {
  if(this.busy||!this.enabled||this.failure)return;if(!this.loaded){if(this.workerReady)this.ready();return;}
  const epoch=this.epoch,receipt=this.receipt,edit=receipt?undefined:this.edits.shift(),sample=receipt||edit?null:this.latest;
  if(receipt)this.receipt=null;else if(sample)this.latest=null;
  if(!receipt&&!edit&&!sample){this.dispatch();return;}
  this.busy=true;
  void (receipt?this.received(receipt):edit?edit.run():this.observe(sample!,epoch)).then(()=>edit?.resolve(true),error=>{edit?.resolve(false);if(this.current(epoch)&&(error as Error)?.message!=='stale_incident')this.fail('incident_save_failed',error);}).finally(()=>{this.busy=false;this.drain();});
 }
 private pending(record:HostAlertRecord,transition:HostAlertPending['transition']):HostAlertPending {
  return {key:record.key,revision:record.revision,transition,token:(this.options.token??(()=>randomBytes(16).toString('hex')))(),attempts:0,nextAttemptAt:this.now()};
 }
 private async observe(snapshot:HostHealthSnapshot,epoch:number):Promise<void>{
  const document=structuredClone(this.document),now=this.now(),mono=this.monotonic(),seen=new Set<string>();let changed=false;
  for(const resource of hostAlertResources(snapshot,now)){
   this.absent.delete(resource.key);seen.add(resource.key);let window=this.windows.get(resource.key);
   if(!window){if(this.windows.size>=64)throw Error('incident_capacity');const rule=hostAlertRuleFor(this.settings,resource.key,resource.kind,this.platform);if(rule.kind!==resource.kind)throw Error('invalid_alert_resource');validateHostAlertRule(rule,this.settings.rules[resource.key]?resource.capacity:undefined);window=new HostAlertWindow(resource.key,rule,undefined,Math.max(0,...document.resolved.filter(r=>r.key===resource.key).map(r=>r.revision)));this.windows.set(resource.key,window);}
   const transition=window.observe({sampledAt:resource.sampledAt,monotonicAt:mono,wallAt:now,value:resource.value});
   if(transition){this.transition(document,transition);changed=true;}
   const record=window.snapshot();
   if(record&&this.settings.general&&window.reminderDue(now)&&!document.pending.some(p=>p.key===record.key)){
    if(document.pending.length>=64)throw Error('incident_capacity');document.pending.push(this.pending(record,'reminder'));changed=true;
   }
  }
  for(const [key,window] of this.windows)if(!seen.has(key)){
   window.observe({sampledAt:now,monotonicAt:mono,wallAt:now,value:null});
   if(!/^disk:[a-f0-9]{16}$/.test(key))continue;
   const record=window.snapshot();
   if(!record){this.windows.delete(key);continue;}
   if(!this.vanished(snapshot,window,now,mono))continue;
   // The old device is no longer monitored. Preserve its last value in history,
   // but never send a "Recovered" notification without a reading for that ID.
   document.active=document.active.filter(r=>r.key!==key);
   document.pending=document.pending.filter(p=>p.key!==key);
   document.resolved.push({...record,revision:record.revision+1,updatedAt:now,resolvedAt:now});
   this.windows.delete(key);this.absent.delete(key);changed=true;
  }
  const cutoff=now-30*24*60*60_000;const retained=document.resolved.filter(r=>(r.resolvedAt??now)>=cutoff).slice(-500);
  const pendingResolved=new Set(document.pending.filter(p=>p.transition==='resolved').map(p=>p.token));
  // Retention must not leave an outbox entry whose record was pruned.
  document.pending=document.pending.filter(p=>p.transition!=='resolved'||retained.some(r=>r.key===p.key&&r.revision===p.revision));
  if(retained.length!==document.resolved.length||pendingResolved.size!==document.pending.filter(p=>p.transition==='resolved').length)changed=true;
  document.resolved=retained;
  if(changed)await this.save(document,epoch);else this.publish();
 }
 // Linux device numbers can change across boots. Demand a stable replacement
 // inventory throughout the clear interval. Host ticks can repeat a disk sample.
 private vanished({disks}:HostHealthSnapshot,window:HostAlertWindow,now:number,mono:number):boolean {
  const {key,rule}=window, sample=disks.sampledAt, volumes=disks.value?.volumes??[];
  const roles=['root','state'];
  if(rule.kind==='backing-drive')roles.push('wsl-backing');
  const fresh=(at:number|null)=>at!==null&&at<=now&&now-at<2*DISK_SAMPLE_MS;
  const replacements=roles.map(role=>volumes.find(v=>v.roles.includes(role)));
  if(disks.status!=='ok'||sample===null||!fresh(sample)||volumes.length>62||
     (rule.kind==='backing-drive'&&disks.value?.backingDrive!=='identified')||
     replacements.some(v=>!v||!fresh(v.sampledAt)||v.reason||!/^[a-f0-9]{16}$/.test(v.id)||
       v.usedPercent===null||!Number.isFinite(v.usedPercent)||v.usedPercent<0||v.usedPercent>100||
       v.availableBytes===null||v.totalBytes===null||v.totalBytes<=0)){
   this.absent.delete(key);return false;
  }
  const inventory=replacements.map(v=>v!.id).join(':');
  const prior=this.absent.get(key);
  if(!prior||inventory!==prior.inventory||mono<prior.last||mono-prior.last>2*DISK_SAMPLE_MS){
   this.absent.set(key,{inventory,sample,since:mono,last:mono});return false;
  }
  if(prior.sample===sample)return false;
  prior.sample=sample;prior.last=mono;
  return mono-prior.since>=rule.clearMs;
 }
 private transition(document:HostAlertDocument,transition:HostAlertTransition):void {
  const {record,kind}=transition;document.active=document.active.filter(r=>r.key!==record.key);document.pending=document.pending.filter(p=>p.key!==record.key);
  if(kind==='resolved')document.resolved.push(record);else document.active.push(record);
  if(this.settings.general&&kind!=='deescalated'){
   if(document.pending.length>=64)throw Error('incident_capacity');document.pending.push(this.pending(record,kind));
  }
 }
 private dispatch():void {
  if(this.flight||!this.settings.general||!this.loaded||!this.enabled||this.failure)return;
  const now=this.now(),entries=this.document.pending.filter(p=>p.nextAttemptAt<=now&&this.sendable(p,now));if(!entries.length)return;
  const flight:Flight={epoch:this.epoch,entries:structuredClone(entries)};this.flight=flight;let answered=false;
  const ack=(delivered:boolean)=>{if(answered)return;answered=true;if(this.flight!==flight)return;this.flight=null;if(this.current(flight.epoch)){this.receipt={flight,delivered};this.drain();}else this.drain();};
  const records=entries.map(p=>({transition:p.transition,record:structuredClone((p.transition==='resolved'?this.document.resolved:this.document.active).find(r=>r.key===p.key&&r.revision===p.revision)!)}));
  try{if(!this.options.deliver(records,ack))ack(false);}catch{ack(false);}
 }
 private sendable(p:HostAlertPending,now:number):boolean{
  const record=(p.transition==='resolved'?this.document.resolved:this.document.active).find(r=>r.key===p.key&&r.revision===p.revision);
  return !!record&&(p.transition==='resolved'||record.snoozedUntil===undefined||now>=record.snoozedUntil||(record.level==='urgent'&&record.snoozedLevel==='warning'));
 }
 private async received({flight,delivered}:{flight:Flight;delivered:boolean}):Promise<void>{
  if(!this.current(flight.epoch))return;const document=structuredClone(this.document);let changed=false;
  for(const entry of flight.entries){const p=document.pending.find(p=>p.token===entry.token&&p.revision===entry.revision&&p.attempts===entry.attempts&&p.nextAttemptAt===entry.nextAttemptAt);if(!p)continue;changed=true;
   if(delivered){document.pending=document.pending.filter(q=>q.token!==p.token);const records=p.transition==='resolved'?document.resolved:document.active;const record=records.find(r=>r.key===p.key&&r.revision===p.revision);if(record){record.lastSentAt=this.now();this.windows.get(p.key)?.delivered(p.revision,this.now());}}
   else{p.attempts=Math.min(100,p.attempts+1);p.nextAttemptAt=this.now()+Math.min(60*60_000,30_000*2**Math.min(7,p.attempts-1));}
  }
  if(changed) {
   try {await this.save(document,flight.epoch);}
   catch(error){
    // Reconcile the acknowledgement by token after reloading. If the save
    // actually committed, its token is already gone or the attempt advanced.
    if(this.current(flight.epoch))this.receipt={flight,delivered};
    throw error;
   }
  }
 }
}
interface Flight {epoch:number;entries:HostAlertPending[]}
