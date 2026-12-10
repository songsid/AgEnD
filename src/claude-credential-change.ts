/** A credential change never interrupts work: quiesce and retire all old consumers before commit. */
import { ClaudeCredentialError, type ClaudeCredentialMetadata } from "./claude-credential-vault.js";
export interface ClaudeCredentialConsumer {
 name:string;
 quiesce():Promise<boolean>;
 stop():Promise<void>;
 /** Ownership check prevents an operator stop/replacement being revived by cleanup. */
 current():boolean;
 recover():Promise<void>;
 /** M-4315: changes nothing: could it be quieted (or held, when paused) now? Every consumer is asked before any is quieted. */
 ready?():Promise<boolean>;
 /** M-4315: a paused consumer (its CLI has exited): hold its wake until the change ends. The release, or null when not paused. */
 holdPaused?():(()=>void)|null;
}
export async function changeIdleClaudeCredential(port:{
 consumers:ClaudeCredentialConsumer[];
 assertCurrent():void;
 commit():ClaudeCredentialMetadata;
 releaseStarts():void;
 restart:boolean;
}):Promise<{credential:ClaudeCredentialMetadata;restarted:string[];pending:string[];stopped:string[];paused:string[]}>{
 const held:ClaudeCredentialConsumer[]=[],active:ClaudeCredentialConsumer[]=[],restarted:string[]=[],pending:string[]=[],stopped:string[]=[];
 const paused:Array<{name:string;release:()=>void}>=[];
 let credential:ClaudeCredentialMetadata|undefined,error:unknown;
 try{
  port.assertCurrent();
  // M-4315: a paused consumer is held (never stopped or restarted: it starts on the new credential when it next
  // wakes), and every other one must be ready before any is quieted, so a busy agent refuses the change while
  // every agent is still as it was. Quieting fences an agent for good, and recovery then restarts it.
  for(const consumer of port.consumers){
   const release=consumer.holdPaused?.()??null;
   if(release){paused.push({name:consumer.name,release});port.assertCurrent();continue;}
   if(consumer.ready&&!await consumer.ready())throw new ClaudeCredentialError("in-use",consumer.name);
   active.push(consumer);port.assertCurrent();
  }
  for(const consumer of active){
   if(!await consumer.quiesce())throw new ClaudeCredentialError("in-use",consumer.name);
   held.push(consumer);port.assertCurrent();
  }
  for(const consumer of held){await consumer.stop();stopped.push(consumer.name);port.assertCurrent();}
  credential=port.commit();
 }catch(cause){error=cause;}
 finally{
  // A recovery start must read the committed source, or the unchanged source after a failed write.
  port.releaseStarts();
  for(const hold of paused)hold.release();
  for(const consumer of held){
   if(!consumer.current()){pending.push(consumer.name);continue;}
   if(credential&&!port.restart)continue;
   try{await consumer.recover();restarted.push(consumer.name);}catch{pending.push(consumer.name);}
  }
 }
 if(error)throw error;
 return {credential:credential!,restarted,pending,stopped,paused:paused.map(hold=>hold.name)};
}
