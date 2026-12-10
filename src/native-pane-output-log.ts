/** Diagnostic output only. This stream is never delivery, completion or process-exit evidence. */
import{constants}from"node:fs";import{performance}from"node:perf_hooks";import{open,lstat,readFile,realpath,rename,unlink}from"node:fs/promises";import{dirname,resolve}from"node:path";
import{randomUUID}from"node:crypto";import{MAX_LOG_SIZE,rotateLogIfNeededAsync}from"./logger.js";import{validatePaneOutputBatch,type PaneOutputBatch}from"./runtime-pane-output.js";
/** S-351 (S-342 F11): read every 0.5 s while output flows; each empty read doubles the wait up to 5 s; output or input resets it. */
export const NATIVE_OUTPUT_POLL_MS=500,NATIVE_OUTPUT_IDLE_MS=5_000;
/** S-351: the log and its cursor are made durable at most this often while output flows, and once when it stops. */
export const NATIVE_OUTPUT_SYNC_MS=5_000;
/** The relay did not answer a read: the transport, never this log's file or the batch's shape. */
class PaneReadUnavailable extends Error{constructor(readonly cause:unknown){super("Native output read unavailable");}}
export class NativePaneOutputLog{
 private offset=0;private stopped=false;private inFlight=false;private timer:ReturnType<typeof setTimeout>|undefined;
 private delay=NATIVE_OUTPUT_POLL_MS;private unsynced=false;private syncedAt=-Infinity;
 constructor(private path:string,private owner:string,private current:()=>boolean,private read:(offset:number)=>Promise<PaneOutputBatch>){}
 async start():Promise<void>{
  if(await realpath(dirname(this.path))!==resolve(dirname(this.path)))throw Error("Native output log directory is not canonical");
  try{const stat=await lstat(this.path+".native-cursor");if(!stat.isFile()||stat.isSymbolicLink()||stat.size>4096||process.getuid&&(stat.uid!==process.getuid()||!!(stat.mode&0o077)))throw Error("Unsafe native output cursor");const value=JSON.parse(await readFile(this.path+".native-cursor","utf8"));if(Object.keys(value).some(key=>!["version","owner","offset"].includes(key))||value.version!==1||!Number.isSafeInteger(value.offset)||value.offset<0)throw Error("Invalid native output cursor");if(value.owner===this.owner)this.offset=value.offset;}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
  await this.poll();this.schedule();
 }
 stop():void{this.stopped=true;clearTimeout(this.timer);this.timer=undefined;}
 /** Input was sent to the pane: its answer is coming, so read at the fast pace again. */
 nudge():void{if(this.stopped||this.delay===NATIVE_OUTPUT_POLL_MS)return;this.delay=NATIVE_OUTPUT_POLL_MS;this.schedule();}
 private schedule():void{
  if(this.stopped)return;clearTimeout(this.timer);
  // M-4344: a read the relay could not answer (it was lapsed or busy: an 18 s host stall did this) is tried again at the
  // idle pace; before, it stopped this log for good. An unsafe file or an invalid batch still stops it.
  this.timer=setTimeout(()=>{this.timer=undefined;void this.poll().then(moved=>{if(this.timer)return;this.delay=moved?NATIVE_OUTPUT_POLL_MS:Math.min(this.delay*2,NATIVE_OUTPUT_IDLE_MS);this.schedule();},error=>{if(!(error instanceof PaneReadUnavailable))return this.stop();if(this.timer)return;this.delay=NATIVE_OUTPUT_IDLE_MS;this.schedule();});},this.delay);this.timer.unref?.();
 }
 /** Whether output moved: bytes or a gap note were logged. */
 private async poll():Promise<boolean>{
  if(this.stopped||this.inFlight||!this.current())return false;this.inFlight=true;
  try{
   let raw:PaneOutputBatch;try{raw=await this.read(this.offset);}catch(error){throw new PaneReadUnavailable(error);}
   const batch=validatePaneOutputBatch(raw,this.offset);if(this.stopped||!this.current())return false;
   if(batch.next===this.offset&&!batch.gap){if(this.unsynced)await this.flush();return false;}
   try{const old=await lstat(this.path);if(!old.isFile()||old.isSymbolicLink()||process.getuid&&(old.uid!==process.getuid()||!!(old.mode&0o077)))throw Error("Unsafe native output log");if(this.unsynced&&old.size>=MAX_LOG_SIZE)await this.flush();}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
   await rotateLogIfNeededAsync(this.path);if(this.stopped||!this.current())return false;
   const sync=performance.now()-this.syncedAt>=NATIVE_OUTPUT_SYNC_MS;
   const file=await open(this.path,constants.O_WRONLY|constants.O_APPEND|constants.O_CREAT|(constants.O_NOFOLLOW??0),0o600);
   try{const stat=await file.stat();if(!stat.isFile()||process.getuid&&(stat.uid!==process.getuid()||!!(stat.mode&0o077)))throw Error("Unsafe native output log");if(this.stopped||!this.current())return false;
    if(batch.gap)await file.appendFile("\n[AgEnD: native output exceeded the retained buffer]\n");await file.appendFile(Buffer.from(batch.data,"base64"));if(sync)await file.sync();
   }finally{await file.close();}
   if(this.stopped||!this.current())return false;
   this.offset=batch.next;if(sync)await this.persist();else this.unsynced=true;
   return true;
  }finally{this.inFlight=false;}
 }
 /** Make the bytes logged since the last sync durable, then record how far they go. */
 private async flush():Promise<void>{
  const file=await open(this.path,constants.O_WRONLY|constants.O_APPEND|(constants.O_NOFOLLOW??0));
  try{const stat=await file.stat();if(!stat.isFile()||process.getuid&&(stat.uid!==process.getuid()||!!(stat.mode&0o077)))throw Error("Unsafe native output log");await file.sync();}finally{await file.close();}
  if(this.stopped||!this.current())return;await this.persist();
 }
 private async persist():Promise<void>{
   const cursor=this.path+".native-cursor",temporary=cursor+"."+randomUUID();
   try{const fd=await open(temporary,"wx",0o600);try{await fd.writeFile(JSON.stringify({version:1,owner:this.owner,offset:this.offset}));await fd.sync();}finally{await fd.close();}await rename(temporary,cursor);}finally{await unlink(temporary).catch(()=>{});}
   this.syncedAt=performance.now();this.unsynced=false;
 }
}
