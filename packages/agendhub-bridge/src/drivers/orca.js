import {randomUUID,randomBytes} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {questionMail} from './mail.js';
import {invoke} from './command.js';
import {ORCA_REPLAY_ONLY_CONTRACT_VERSION,orcaRpc} from './orca-rpc.js';
import {orcaUserDataDir} from '../platform.js';

const terminal=/^term_[A-Za-z0-9_-]{1,128}$/;
const chatId=/^orca_session_id:([A-Za-z0-9._:-]{1,160})$/;
const MAX_ANSWER_BYTES=131072;

export function isChatAddress(address){
  if(typeof address!=='string')return false;
  const m=chatId.exec(address);
  return !!m&&!m[1].startsWith('bot-group-');
}

export function extractChatReply(read){
  if(!read||read.kind!=='chat'||read.source!=='chat'||!Array.isArray(read.entries))return null;
  if(read.state&&read.state!=='done')return null;
  let lastUser=-1;
  for(let i=read.entries.length-1;i>=0;i--){
    const e=read.entries[i];
    if(e?.kind==='message'&&e.role==='user'){lastUser=i;break;}
  }
  const parts=[];
  for(let i=lastUser+1;i<read.entries.length;i++){
    const e=read.entries[i];
    if(e?.kind==='message'&&e.role==='assistant'&&typeof e.text==='string'&&e.text.trim()){
      parts.push(e.text.trim());
    }
  }
  const text=parts.join('\n\n').trim();
  if(!text||Buffer.byteLength(text,'utf8')>MAX_ANSWER_BYTES)return null;
  return text;
}

export class Orca {
  constructor({file='orca-ide',exec=invoke,rpc,userDataDir,chatWaitTimeoutMs=25000}={}){
    this.tool='Orca';
    this.file=file;
    this.exec=exec;
    this.userDataDir=userDataDir;
    this.chatWaitTimeoutMs=chatWaitTimeoutMs;
    this._rpc=rpc??((method,params,opts)=>orcaRpc(this.userDataDir??orcaUserDataDir(),method,params,opts));
    this.hasCustomRpc=typeof rpc==='function';
    this.hasCustomExec=exec!==invoke;
    this.useTerminalCheck=true;
    this.chatWaits=new Map(); // requestId -> {address,requestId,expiresAt,abort:AbortController}
    this.chatWake=null;
    this.stateQueue=[];
    this.stateWake=null;
  }
  emitState(address,state){
    if(this.stateWake){const fn=this.stateWake;this.stateWake=null;fn({address,state});}
    else this.stateQueue.push({address,state});
  }
  async command(args,options){
    const response=await this.exec(this.file,[...args,'--json'],options);
    if(response?.ok!==true||!response.result)throw Error('command');
    return response.result;
  }
  async ready(agents){
    const needsTerminal=!Array.isArray(agents)||!agents.length||agents.some(a=>terminal.test(a.address));
    const hasChat=Array.isArray(agents)&&agents.some(a=>isChatAddress(a.address));
    this.useTerminalCheck=needsTerminal;
    if(needsTerminal){
      // The CLI can exit successfully with a stopped runtime. A bridge must
      // run inside its own terminal, never by impersonating another handle.
      this.sender=process.env.ORCA_TERMINAL_HANDLE;
      if(!terminal.test(this.sender))throw Error('terminal');
      const {runtime}=await this.command(['status']);
      if(runtime?.state!=='ready'||runtime.reachable!==true)throw Error('runtime');
    }
    if(hasChat||(!needsTerminal&&this.hasCustomRpc)){
      const status=await this._rpc('status.get',undefined);
      const ok=status?.graphStatus==='ready'||(status?.runtime?.state==='ready'&&status?.runtime?.reachable===true);
      if(!ok)throw Error('runtime');
    }
  }
  async list(){
    await this.ready();
    const {agents,truncated}=await this.command(['agent','list']);
    if(!Array.isArray(agents)||truncated!==false)throw Error('selection');
    return agents;
  }

  async select(choices){
    if(!choices.length||choices.length>16)throw Error('selection');
    const parsed=choices.map(choice=>{
      // The owner's explicit alias is the only local label sent to the Hub.
      // Terminal previews, titles and worktree paths can contain private data.
      const [name,address,...extra]=choice.split('=');
      if(extra.length||!name||name.length>80||name.trim()!==name||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)||
        (!terminal.test(address)&&!isChatAddress(address))){
        throw Error('selection');
      }
      return {name,address};
    });
    const hasTerminal=parsed.some(p=>terminal.test(p.address));
    const hasChat=parsed.some(p=>isChatAddress(p.address));
    await this.ready(parsed);
    let terminals=null,chatAgents=null;
    if(hasTerminal){
      const res=await this.command(['terminal','list']);
      terminals=res.terminals;
    }
    if(hasChat){
      const res=await this._rpc('agent.list',{});
      if(!Array.isArray(res?.agents)||res.truncated!==false)throw Error('selection');
      chatAgents=res.agents;
    }
    const selected=new Set();
    return parsed.map(({name,address})=>{
      if(selected.has(address))throw Error('selection');
      if(terminal.test(address)){
        if(address===this.sender||!terminals?.some(t=>t.handle===address&&t.verdict==='live')){
          throw Error('selection');
        }
      }else{
        const raw=chatId.exec(address)[1];
        const row=chatAgents?.find(a=>a&&a.kind==='chat'&&a.orcaSessionId===raw);
        if(!row)throw Error('selection');
      }
      selected.add(address);
      return {name,address,ref:randomUUID()};
    });
  }

  enqueueChatWait(address,requestId,expiresAt){
    if(this.chatWaits.has(requestId))return;
    this.chatWaits.set(requestId,{address,requestId,expiresAt,abort:new AbortController()});
    if(this.chatWake){const fn=this.chatWake;this.chatWake=null;fn();}
  }

  async cancel(address,mailbox){
    if(isChatAddress(address)&&typeof mailbox==='string'&&mailbox.startsWith('chat/')){
      const reqId=mailbox.slice(5);
      const entry=this.chatWaits.get(reqId);
      if(entry){
        this.chatWaits.delete(reqId);
        entry.abort.abort();
      }
    }
  }

  resume(address,mailbox,expiresAt){
    if(isChatAddress(address)&&typeof mailbox==='string'&&mailbox.startsWith('chat/')){
      const requestId=mailbox.slice(5);
      if(requestId)this.enqueueChatWait(address,requestId,expiresAt);
    }
  }

  async deliver(address,question,signal,onAttempt){
    if(isChatAddress(address)){
      const {body}=questionMail(question);
      const requestId=randomUUID();
      // Persist the request id BEFORE sending so an uncertain write is never auto-retried,
      // and any explicit retry uses Orca's replay-only option with this exact id.
      onAttempt?.('chat/'+requestId);
      const result=await this._rpc('agent.send',{id:address,text:body},{
        signal,
        orchestrationRequestId:requestId
      });
      if(result?.status==='refused')throw Error('refused');
      if(result?.status!=='accepted'||result.receipt?.kind!=='chat'||result.receipt?.requestId!==requestId){
        throw Error('uncertain');
      }
      const expiresAt=Number.isSafeInteger(question?.expiresAt)?question.expiresAt:Date.now()+60000;
      this.enqueueChatWait(address,requestId,expiresAt);
      return {mailbox:'chat/'+requestId,deferred:result.receipt.delivery==='admitted_queued'};
    }
    if(!terminal.test(address)||!this.sender||address===this.sender)throw Error('selection');
    const {subject,body}=questionMail(question);
    // Orca 1.4.313 echoes the subject but supplies no parent message id.
    // Persist the original receiving handle too, across bridge restarts.
    const token=randomBytes(16).toString('hex');
    const dir=await mkdtemp(join(tmpdir(),'agendhub-mail-'));
    try{
      const file=join(dir,'question');
      await writeFile(file,body,{mode:0o600,flag:'wx',signal});
      const result=await this.command(['orchestration','send','--type','question',
        '--from',this.sender,'--to',address,'--subject','[q:'+token+'] '+subject,'--body-file',file],{signal});
      if(typeof result.messageId!=='string'||!/^msg_[A-Za-z0-9_-]{1,128}$/.test(result.messageId))throw Error('uncertain');
      return {mailbox:this.sender+'/'+token,deferred:result.warnings?.some(w=>/^Queued\./.test(w))===true};
    }finally{
      await rm(dir,{recursive:true,force:true});
    }
  }

  // Explicit replay-only check/retry for a persisted request id (never called automatically).
  async replayChatSend(address,requestId,question,signal){
    if(!isChatAddress(address)||typeof requestId!=='string'||!requestId)throw Error('selection');
    const {body}=questionMail(question);
    return this._rpc('agent.send',{id:address,text:body},{
      signal,
      orchestrationRequestId:requestId,
      orchestrationContractVersion:ORCA_REPLAY_ONLY_CONTRACT_VERSION
    });
  }

  async check(signal){
    if(!this.sender)throw Error('terminal');
    const result=await this.command(['orchestration','check','--terminal',this.sender,
      '--wait','--timeout-ms','25000'],{signal,timeout:35000});
    if(!Array.isArray(result.messages))throw Error('mailbox');
    return result.messages;
  }

  unmatched(){
    // No handles, identifiers, subject or message data in diagnostics.
    console.warn('orca.unmatched_reply');
  }

  async *states(signal){
    const onAbort=()=>{
      if(this.stateWake){const fn=this.stateWake;this.stateWake=null;fn(null);}
    };
    signal?.addEventListener('abort',onAbort,{once:true});
    try{
      while(!signal?.aborted){
        const next=this.stateQueue.length?this.stateQueue.shift():await new Promise(resolve=>{this.stateWake=resolve;});
        if(!next)break;
        yield next;
      }
    }finally{
      signal?.removeEventListener('abort',onAbort);
      this.stateWake=null;
    }
  }

  async waitForChatTurn({address,requestId,expiresAt,abort},signal){
    const combined=abort&&signal?AbortSignal.any([signal,abort.signal]):(abort?.signal??signal);
    while(!combined?.aborted&&Date.now()<expiresAt){
      const remaining=expiresAt-Date.now();
      if(remaining<=0)return null;
      const waitMs=Math.min(this.chatWaitTimeoutMs,remaining);
      let verdict;
      try{
        verdict=await this._rpc('agent.wait',{requestId,timeoutMs:waitMs},{signal:combined,timeout:waitMs+10000});
      }catch{
        // Uncertain wait failure: do not auto-retry agent.send.
        return null;
      }
      if(!verdict||typeof verdict.status!=='string')return null;
      if(verdict.status==='timed_out'){
        if(verdict.blockedOn)this.emitState(address,'paused');
        continue;
      }
      if(verdict.status==='done'){
        // Accept ONLY a turn marked as the agent's own and successful; never publish a shared turn.
        if(verdict.turn!=='own'){
          console.warn('orca.shared_turn_skipped');
          return null;
        }
        if(verdict.outcome!=='success')return null;
        let read;
        try{read=await this._rpc('agent.read',{id:address,limit:100},{signal:combined});}
        catch{return null;}
        const text=extractChatReply(read);
        if(!text){this.unmatched();return null;}
        return {sender:address,replyTo:'chat/'+requestId,text};
      }
      // fenced, refused, unproven: stop without retrying.
      return null;
    }
    return null;
  }

  async *replies(signal){
    // Pure terminal mode (default & legacy): preserve exact sequential orchestration check loop.
    if(this.sender&&!this.chatWaits.size&&!this.hasCustomRpc&&this.useTerminalCheck!==false){
      while(!signal.aborted){
        for(const mail of await this.check(signal)){
          if(signal.aborted)return;
          const match=typeof mail?.subject==='string'&&
            /^Re: \[q:([a-f0-9]{32})\] AgEnD Hub question$/.exec(mail.subject);
          if(!match||mail.type!=='status'||typeof mail.from!=='string'||!terminal.test(mail.from)||
             ('to' in mail&&mail.to!==this.sender)||typeof mail.body!=='string'||
             !mail.body.trim()||Buffer.byteLength(mail.body)>MAX_ANSWER_BYTES){
            this.unmatched();
            continue;
          }
          yield {sender:mail.from,replyTo:this.sender+'/'+match[1],text:mail.body};
        }
      }
      return;
    }

    // Chat mode (and mixed terminal + chat mode): run chat waits alongside optional terminal check.
    const out=[];
    let wake=null,closed=false,fatal=null;
    const push=item=>{
      if(wake){const fn=wake;wake=null;fn(item);}
      else out.push(item);
    };
    const onAbort=()=>{
      closed=true;
      if(this.chatWake){const fn=this.chatWake;this.chatWake=null;fn();}
      push(null);
    };
    signal?.addEventListener('abort',onAbort,{once:true});

    const activeWaits=new Set();
    const spawnChatWaits=()=>{
      for(const [reqId,entry] of [...this.chatWaits]){
        if(activeWaits.has(reqId))continue;
        activeWaits.add(reqId);
        this.waitForChatTurn(entry,signal).then(reply=>{
          this.chatWaits.delete(reqId);
          activeWaits.delete(reqId);
          if(reply&&!closed&&!signal?.aborted)push(reply);
        }).catch(()=>{
          this.chatWaits.delete(reqId);
          activeWaits.delete(reqId);
        });
      }
    };
    const chatPump=(async()=>{
      while(!closed&&!signal?.aborted){
        spawnChatWaits();
        await new Promise(resolve=>{this.chatWake=resolve;});
      }
    })();

    const termPump=this.sender&&this.useTerminalCheck?(async()=>{
      try{
        while(!closed&&!signal?.aborted){
          for(const mail of await this.check(signal)){
            if(closed||signal?.aborted)return;
            const match=typeof mail?.subject==='string'&&
              /^Re: \[q:([a-f0-9]{32})\] AgEnD Hub question$/.exec(mail.subject);
            if(!match||mail.type!=='status'||typeof mail.from!=='string'||!terminal.test(mail.from)||
               ('to' in mail&&mail.to!==this.sender)||typeof mail.body!=='string'||
               !mail.body.trim()||Buffer.byteLength(mail.body)>MAX_ANSWER_BYTES){
              this.unmatched();
              continue;
            }
            push({sender:mail.from,replyTo:this.sender+'/'+match[1],text:mail.body});
          }
        }
      }catch(err){
        if(!signal?.aborted){fatal=err;closed=true;push(null);}
      }
    })():Promise.resolve();

    try{
      while(!closed||out.length){
        const next=out.length?out.shift():await new Promise(resolve=>{wake=resolve;});
        if(next===null)break;
        yield next;
      }
      if(fatal&&!signal?.aborted)throw fatal;
    }finally{
      closed=true;
      signal?.removeEventListener('abort',onAbort);
      if(this.chatWake){const fn=this.chatWake;this.chatWake=null;fn();}
      await Promise.allSettled([chatPump,termPump]);
    }
  }
}
