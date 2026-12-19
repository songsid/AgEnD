import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import WebSocket from 'ws';
import {origin,path,refresh} from './oauth.js';
import {digest} from './journal.js';
import {validRules} from './drivers/mail.js';

/**
 * @typedef {object} AgentDriver
 * @property {string} [tool]
 * @property {(agents?: Array<{id:string,address:string,name:string}>) => Promise<void>} ready
 * @property {(choices: string[]) => Promise<Array<{ref:string,address:string,name:string,tool?:string}>>} select
 * @property {(address:string, question:object, signal:AbortSignal, onAttempt?: (mailbox:string)=>void) => Promise<{mailbox:string,deferred?:boolean}>} deliver
 * @property {(address:string, mailbox:string, signal:AbortSignal) => Promise<void>} [cancel]
 * @property {(address:string, mailbox:string, expiresAt:number) => void} [resume]
 * @property {() => void} [unmatched]
 * @property {(signal:AbortSignal) => AsyncIterable<{sender:string,replyTo:string,text:string,ack?:(ok:boolean,code?:string)=>void}>} replies
 * @property {(signal:AbortSignal, agents:Array<{id:string,address:string,name:string}>) => AsyncIterable<{address:string,state:'idle'|'working'|'paused'}>} [states]
 */
const capabilities=['external-agent-v1','receipts-v1','reconcile-v1','room-ask-v1'];
const agentStates=new Set(['idle','working','paused']);
const boot=randomUUID();

export class Link {
  /** @param {AgentDriver} driver */
  constructor(socket,agents,driver,journal){
    this.socket=socket;
    this.driver=driver;
    this.journal=journal;
    this.offered=agents;
    this.epoch=0;
    this.agents=new Map();
    this.waiting=new Map();
    this.closed=new AbortController();
    this.serial=new Map();
    this.inflight=new Set();
    this.stateTask=Promise.resolve();
    socket.on('close',()=>{
      this.closed.abort();
      for(const w of this.waiting.values())w.reject(Error('closed'));
      this.waiting.clear();
    });
    socket.on('message',(bytes,binary)=>{
      try{
        if(binary)throw Error('binary');
        const frame=JSON.parse(bytes.toString());
        if(frame.v!==1||!Number.isSafeInteger(frame.linkEpoch)||frame.linkEpoch<1||
          (this.epoch&&this.epoch!==frame.linkEpoch))throw Error('epoch');
        const pending=this.waiting.get(frame.requestId);
        if(pending){
          if(frame.type==='error'){pending.reject(Error('denied'));return;}
          if(frame.type!==pending.type||frame.agentId!==pending.agentId)throw Error('mismatch');
          pending.resolve(frame);
        }else if(frame.type==='agent.detached'){
          this.agents.delete(frame.agentId);
        }else if(frame.type==='room.ask'&&this.agents.has(frame.agentId)){
          this.queue(frame.agentId,()=>this.ask(frame.agentId,frame.payload));
        }
      }catch{socket.close(1008);}
    });
  }
  queue(id,task){
    const work=(this.serial.get(id)??Promise.resolve()).then(()=>{
      if(this.agents.has(id)&&!this.closed.signal.aborted)return task();
    }).catch(()=>this.socket.terminate());
    this.serial.set(id,work);
    return work;
  }
  send(type,payload,agentId,requestId=randomUUID()){
    if(this.closed.signal.aborted||agentId&&!this.agents.has(agentId))throw Error('closed');
    this.socket.send(JSON.stringify({v:1,type,requestId,linkEpoch:this.epoch,payload,agentId}));
  }
  async rpc(type,payload,agentId,reply=type){
    const id=randomUUID();
    let timer;
    try{
      return await new Promise((resolve,reject)=>{
        timer=setTimeout(()=>reject(Error('timeout')),15000);
        this.waiting.set(id,{type:reply,agentId,resolve,reject});
        this.send(type,payload,agentId,id);
      });
    }finally{clearTimeout(timer);this.waiting.delete(id);}
  }
  async drain(){
    // The mailbox reader, state stream, in-flight answers and each admitted send are independent. After
    // close, wait for all of them before reopening or closing the journal.
    await Promise.allSettled([...this.serial.values(),...this.inflight,this.stateTask]);
  }
  async start(){
    const welcome=await this.rpc('hello',{bridgeBootId:boot,supportedVersions:[1],capabilities,
      agentIds:this.offered.map(a=>a.id)},undefined,'welcome');
    if(welcome.payload.selectedVersion!==1||!capabilities.every(c=>welcome.payload.capabilities.includes(c)))throw Error('version');
    this.epoch=welcome.linkEpoch;
    for(const a of this.offered){
      if(!welcome.payload.agents.some(entry=>entry.agentId===a.id&&entry.accepted===true))continue;
      this.agents.set(a.id,a);
      await this.queue(a.id,()=>this.reconcile(a.id));
    }
    if(!this.agents.size)throw Error('grant');
    if(typeof this.driver.states==='function'){
      this.stateTask=(async()=>{
        try{
          for await(const update of this.driver.states(this.closed.signal,[...this.agents.values()])){
            if(this.closed.signal.aborted)return;
            if(!update||!agentStates.has(update.state))continue;
            const a=[...this.agents.values()].find(entry=>entry.address===update.address);
            if(!a)continue;
            try{this.send('agent.state',{state:update.state},a.id);}catch{return;}
          }
        }catch{/* State stream closes on shutdown; never crash an active link on telemetry loss. */}
      })();
    }
    // This bridge owns a dedicated mailbox. A driver may acknowledge the
    // previous reply only after this iteration has durably recorded it.
    for await(const reply of this.driver.replies(this.closed.signal)){
      if(this.closed.signal.aborted){reply.ack?.(false,'closed');return;}
      let a=reply.sender?[...this.agents.values()].find(entry=>entry.address===reply.sender):undefined;
      if(!a&&!reply.sender&&typeof this.journal.findMailbox==='function'){
        const row=this.journal.findMailbox(reply.replyTo);
        if(row)a=this.agents.get(row.agent);
      }
      if(!a){
        this.driver.unmatched?.();
        reply.ack?.(false,'unknown_token');
        continue;
      }
      if(reply.paneId&&a.address!==reply.paneId){
        this.driver.unmatched?.();
        reply.ack?.(false,'pane_mismatch');
        continue;
      }
      const existing=typeof this.journal.findMailbox==='function'?this.journal.findMailbox(reply.replyTo):undefined;
      if(existing&&existing.agent===a.id){
        // This question is already recorded: persist and ack immediately so a queued later ask
        // waiting for the agent to become idle can never deadlock an in-turn reply.
        let mid;
        try{mid=this.journal.answer(a.id,reply.replyTo,reply.text);}
        catch{reply.ack?.(false,'invalid');continue;}
        if(mid){
          reply.ack?.(true);
          const p=this.answer(a.id,mid,reply.text).catch(()=>this.socket.terminate());
          this.inflight.add(p);
          p.finally(()=>this.inflight.delete(p));
          if(!reply.ack)await p;
        }else{
          this.driver.unmatched?.();
          reply.ack?.(false,'closed');
        }
        continue;
      }
      let settled=false;
      await this.queue(a.id,async()=>{
        let mid;
        try{mid=this.journal.answer(a.id,reply.replyTo,reply.text);}
        catch{reply.ack?.(false,'invalid');settled=true;return;}
        if(mid){
          // Persist in SQLite BEFORE acknowledging the local reply command.
          reply.ack?.(true);settled=true;
          await this.answer(a.id,mid,reply.text);
        }else{
          this.driver.unmatched?.();
          reply.ack?.(false,'closed');settled=true;
        }
      });
      if(!settled)reply.ack?.(false,'closed');
    }
  }
  async reconcile(id){
    const rows=this.journal.pending(id);
    const pending=rows.map(r=>({messageId:r.mid,...(r.answer?{digest:digest(r.answer)}:{})}));
    let afterReceiptSequence=0;
    for(;;){
      const {payload}=await this.rpc('reconcile',{agentId:id,pending,afterReceiptSequence});
      if(payload.agentId!==id)throw Error('scope');
      if(payload.more){
        const next=payload.receipts.at(-1)?.sequence;
        if(!(next>afterReceiptSequence))throw Error('cursor');
        afterReceiptSequence=next;continue;
      }
      for(const row of rows){
        const state=payload.outstanding.find(x=>x.messageId===row.mid)?.state;
        const agent=this.agents.get(id);
        if(['answered','withdrawn','cancelled','failed'].includes(state)){
          // End the local answer path even if the status notification fails.
          this.journal.finish(row.mid);
          if(agent&&row.mailbox&&!row.answer&&!this.closed.signal.aborted&&
             (state==='withdrawn'||state==='cancelled')){
            try{await this.driver.cancel?.(agent.address,row.mailbox,this.closed.signal);}
            catch{/* A closed mailbox cannot receive status. Never repeat the question. */}
          }
        }else if(!row.mailbox||row.stage==='uncertain'){
          if(!row.mailbox||state==='admitted')await this.rpc('receipt',{stage:'uncertain',messageId:row.mid},id);
          if(row.answer)await this.answer(id,row.mid,row.answer);
        }else{
          if(state==='admitted')await this.rpc('receipt',{stage:'delivered',messageId:row.mid},id);
          if(row.answer)await this.answer(id,row.mid,row.answer);
          else if(agent)this.driver.resume?.(agent.address,row.mailbox,row.expires);
        }
      }
      return;
    }
  }
  async ask(id,q){
    if(!Number.isSafeInteger(q.expiresAt)||Date.now()>=q.expiresAt||!q.text||typeof q.messageId!=='string')return;
    // A malformed answerRules is refused before admission rather than delivered without the owner's rules.
    if(q.answerRules!==undefined&&!validRules(q.answerRules))return;
    const {messageId}=q;
    const {payload}=await this.rpc('authorize.request',{phase:'admit',messageId},id,'authorize.result');
    if(this.closed.signal.aborted||!Number.isSafeInteger(payload.until)||!payload.lease||!payload.ok||payload.messageId!==messageId||payload.until<=Date.now()||!this.agents.has(id))return;
    // Record the rules version this delivery carries (never the rules text), apart from the subject.
    if(!this.journal.reserve(id,messageId,q.expiresAt,q.answerRules?.version??null))return;
    let result;
    try{
      const onAttempt=mailbox=>{if(mailbox)this.journal.attempt(messageId,mailbox);};
      result=await this.driver.deliver(this.agents.get(id).address,q,this.closed.signal,onAttempt);
      if(!result.mailbox)throw Error('uncertain');
      this.journal.delivered(messageId,result.mailbox);
    }catch{
      await this.rpc('receipt',{messageId,stage:'uncertain'},id);return;
    }
    await this.rpc('receipt',{messageId,stage:'delivered'},id);
    if(result.deferred)this.send('agent.state',{state:'working'},id);
  }
  async answer(id,messageId,text){
    const {payload}=await this.rpc('authorize.request',{messageId,phase:'release-answer',digest:digest(text)},id,'authorize.result');
    if(this.closed.signal.aborted||!Number.isSafeInteger(payload.until)||!payload.lease||!payload.ok||payload.messageId!==messageId||payload.until<=Date.now())return;
    const ack=await this.rpc('room.answer',{messageId,text,lease:payload.lease},id,'room.answer-ack');
    if(ack.payload.ok&&ack.payload.messageId===messageId){
      this.journal.finish(messageId);
      this.send('receipt',{stage:'answered',messageId},id);
      this.send('agent.state',{state:'idle'},id);
    }
  }
}

export async function run(hub,vault,driver,journal){
  let retry=0,credentials=await refresh(hub,vault);
  for(;;){
    const socket=new WebSocket(origin(hub).replace(/^https:/,'wss:')+path,{
      headers:{Authorization:'Bearer '+credentials.access},handshakeTimeout:10000,
      followRedirects:false,perMessageDeflate:false,maxPayload:262144
    });
    let established=false, task;
    const code=await new Promise(resolve=>{
      socket.once('close',resolve);
      socket.on('error',()=>socket.terminate());
      socket.on('open',()=>{
        established=true;
        const link=new Link(socket,credentials.agents,driver,journal);
        task=link.start().then(()=>{
          if(!link.closed.signal.aborted)socket.terminate();
        }).catch(()=>socket.terminate()).finally(()=>link.drain());
      });
    });
    // Let a cancelled local command finish before another socket reads
    // the same mailbox or the caller disposes of the journal.
    await task;
    if(code===1000)return;
    if([4403,4409,1008].includes(code))throw Error('denied');
    await delay(Math.min(30000,1000*2**retry)+Math.random()*500);
    retry=Math.min(5,retry+1);
    if(code===4401||!established)credentials=await refresh(hub,vault);
  }
}
