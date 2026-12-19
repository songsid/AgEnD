import {createConnection} from 'node:net';
import {randomBytes,randomUUID} from 'node:crypto';
import {assertPrivateSocket,herdrSocketPath,windows} from '../platform.js';
import {herdrPrompt} from './mail.js';
import {ReplyServer} from '../reply-socket.js';

const MAX_RESPONSE_BYTES=1024*1024;
const DEFAULT_RPC_TIMEOUT_MS=15000;
const PANE_RE=/^[A-Za-z0-9:_-]{1,128}$/;

export function mapHerdrState(status){
  if(status==='idle'||status==='done')return 'idle';
  if(status==='working')return 'working';
  return 'paused';
}

function connectEndpoint(socketPath){
  if(windows()){
    return socketPath.startsWith('\\\\.\\pipe\\')?socketPath:'\\\\.\\pipe\\'+socketPath;
  }
  assertPrivateSocket(socketPath);
  return socketPath;
}

export function herdrRpc(socketPath,method,params={},{signal,timeout=DEFAULT_RPC_TIMEOUT_MS}={}){
  return new Promise((resolve,reject)=>{
    if(signal?.aborted){reject(Error('aborted'));return;}
    let target;
    try{target=connectEndpoint(socketPath);}catch(err){reject(err);return;}
    const socket=createConnection(target);
    const id=randomUUID();
    let chunks=[],bytes=0,settled=false,written=false;
    const done=(err,res)=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      signal?.removeEventListener('abort',onAbort);
      socket.destroy();
      if(err)reject(err);
      else resolve(res);
    };
    const onAbort=()=>done(Object.assign(Error('aborted'),{written}));
    signal?.addEventListener('abort',onAbort,{once:true});
    const timer=setTimeout(()=>done(Object.assign(Error('timeout'),{written})),timeout);
    socket.on('error',()=>done(Object.assign(Error('socket'),{written})));
    socket.on('connect',()=>{
      const line=JSON.stringify({id,method,params})+'\n';
      if(Buffer.byteLength(line,'utf8')>MAX_RESPONSE_BYTES){
        done(Object.assign(Error('payload'),{written:false}));return;
      }
      written=true;
      socket.write(line);
    });
    socket.on('data',chunk=>{
      bytes+=chunk.length;
      if(bytes>MAX_RESPONSE_BYTES){done(Object.assign(Error('response'),{written}));return;}
      const nl=chunk.indexOf(0x0a);
      if(nl===-1){chunks.push(chunk);return;}
      chunks.push(chunk.subarray(0,nl));
      let frame;
      try{frame=JSON.parse(Buffer.concat(chunks).toString('utf8'));}
      catch{done(Object.assign(Error('json'),{written}));return;}
      if(frame?.id!==id){done(Object.assign(Error('mismatch'),{written}));return;}
      if(frame.error){
        const err=Error(frame.error.code||'herdr');
        err.code=frame.error.code;
        err.written=written;
        done(err);
        return;
      }
      if(!frame.result){done(Object.assign(Error('json'),{written}));return;}
      done(null,frame.result);
    });
    socket.on('close',()=>done(Object.assign(Error('closed'),{written})));
  });
}

export async function *herdrSubscribe(socketPath,subscriptions,signal){
  let target=connectEndpoint(socketPath);
  const socket=createConnection(target);
  const id=randomUUID();
  const queue=[];
  let wake=null,ended=false,fatal=null,started=false;
  const push=item=>{
    if(wake){const fn=wake;wake=null;fn(item);}
    else queue.push(item);
  };
  const close=(err=null)=>{
    if(ended)return;
    ended=true;
    fatal=err;
    signal?.removeEventListener('abort',onAbort);
    socket.destroy();
    push(null);
  };
  const onAbort=()=>close();
  signal?.addEventListener('abort',onAbort,{once:true});
  let buf='';
  socket.setEncoding('utf8');
  socket.on('error',()=>close(Error('socket')));
  socket.on('close',()=>close());
  socket.on('connect',()=>{
    socket.write(JSON.stringify({id,method:'events.subscribe',params:{subscriptions}})+'\n');
  });
  socket.on('data',chunk=>{
    buf+=chunk;
    if(Buffer.byteLength(buf,'utf8')>MAX_RESPONSE_BYTES){close(Error('response'));return;}
    let nl;
    while((nl=buf.indexOf('\n'))!==-1){
      const line=buf.slice(0,nl);
      buf=buf.slice(nl+1);
      if(!line.trim())continue;
      let frame;
      try{frame=JSON.parse(line);}catch{close(Error('json'));return;}
      if(!started){
        if(frame.id!==id||frame.result?.type!=='subscription_started'){close(Error('subscribe'));return;}
        started=true;
        continue;
      }
      if(frame.event&&frame.data)push(frame);
    }
  });
  try{
    while(!ended||queue.length){
      const next=queue.length?queue.shift():await new Promise(resolve=>{wake=resolve;});
      if(next===null)break;
      yield next;
    }
    if(fatal&&!signal?.aborted)throw fatal;
  }finally{close();}
}

export class Herdr {
  constructor({socketPath,replyEndpoint,replyPointerFile=null,rpc,subscribe,pollIntervalMs=500,promptTimeoutMs=DEFAULT_RPC_TIMEOUT_MS}={}){
    this.tool='Herdr';
    this.socketPath=socketPath??herdrSocketPath();
    this.replyEndpoint=replyEndpoint;
    this.replyPointerFile=replyPointerFile;
    this._rpc=rpc??((method,params,opts)=>herdrRpc(this.socketPath,method,params,opts));
    this._subscribe=subscribe??((subs,signal)=>herdrSubscribe(this.socketPath,subs,signal));
    this.pollIntervalMs=pollIntervalMs;
    this.promptTimeoutMs=promptTimeoutMs;
    this.paneAliases=new Map(); // original pane_id -> current pane_id after pane.moved
    this.waiters=new Map();     // current pane_id -> Set<() => void>
    this.replyServer=null;
  }
  currentPane(address){
    return this.paneAliases.get(address)??address;
  }
  canonicalAddress(paneId){
    for(const [orig,cur] of this.paneAliases){
      if(cur===paneId)return orig;
    }
    return paneId;
  }
  notifyPane(paneId){
    const set=this.waiters.get(paneId);
    if(!set)return;
    for(const fn of [...set])fn();
  }
  waitForPaneChange(paneId,ms,signal){
    return new Promise(resolve=>{
      if(signal?.aborted||ms<=0){resolve();return;}
      let set=this.waiters.get(paneId);
      if(!set){set=new Set();this.waiters.set(paneId,set);}
      let done=false;
      const finish=()=>{
        if(done)return;
        done=true;
        clearTimeout(timer);
        signal?.removeEventListener('abort',finish);
        set.delete(finish);
        if(!set.size)this.waiters.delete(paneId);
        resolve();
      };
      set.add(finish);
      signal?.addEventListener('abort',finish,{once:true});
      const timer=setTimeout(finish,ms);
    });
  }
  async ready(){
    const res=await this._rpc('ping',{});
    if(res?.type!=='pong')throw Error('runtime');
  }
  async select(choices){
    if(!choices.length||choices.length>16)throw Error('selection');
    await this.ready();
    const res=await this._rpc('agent.list',{});
    if(res?.type!=='agent_list'||!Array.isArray(res.agents))throw Error('selection');
    const live=res.agents.filter(a=>a&&typeof a.pane_id==='string'&&PANE_RE.test(a.pane_id)&&
      typeof a.agent==='string'&&a.agent.length>0&&a.agent_status!=='unknown');
    const selected=new Set();
    return choices.map(choice=>{
      // Only the owner's explicit alias goes to the Hub; never cwd, title or scrollback.
      const [name,target,...extra]=choice.split('=');
      if(extra.length||!name||name.length>80||name.trim()!==name||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)||!target){
        throw Error('selection');
      }
      let match=live.find(a=>a.pane_id===target);
      if(!match){
        const byName=live.filter(a=>a.name===target);
        if(byName.length===1)match=byName[0];
      }
      if(!match||selected.has(match.pane_id))throw Error('selection');
      selected.add(match.pane_id);
      return {name,address:match.pane_id,ref:randomUUID(),tool:'Herdr'};
    });
  }
  async *states(signal,agents=[]){
    const tracked=new Set(agents.map(a=>a.address));
    if(!tracked.size)return;
    // Seed initial states from agent.list before listening to incremental status events.
    try{
      const list=await this._rpc('agent.list',{},{signal});
      if(list?.type==='agent_list'&&Array.isArray(list.agents)){
        for(const address of tracked){
          const cur=this.currentPane(address);
          const info=list.agents.find(a=>a.pane_id===cur);
          yield {address,state:info&&info.agent?mapHerdrState(info.agent_status):'paused'};
        }
      }
    }catch{if(signal?.aborted)return;}
    while(!signal?.aborted){
      const subs=[
        ...[...tracked].map(addr=>({type:'pane.agent_status_changed',pane_id:this.currentPane(addr)})),
        {type:'pane.exited'},
        {type:'pane.closed'},
        {type:'pane.moved'}
      ];
      try{
        for await(const ev of this._subscribe(subs,signal)){
          if(signal?.aborted)return;
          if(ev.event==='pane.agent_status_changed'&&ev.data?.pane_id){
            const canonical=this.canonicalAddress(ev.data.pane_id);
            if(!tracked.has(canonical))continue;
            this.notifyPane(ev.data.pane_id);
            const state=ev.data.agent?mapHerdrState(ev.data.agent_status):'paused';
            yield {address:canonical,state};
          }else if((ev.event==='pane.exited'||ev.event==='pane.closed')&&ev.data?.pane_id){
            const canonical=this.canonicalAddress(ev.data.pane_id);
            if(!tracked.has(canonical))continue;
            this.notifyPane(ev.data.pane_id);
            yield {address:canonical,state:'paused'};
          }else if(ev.event==='pane.moved'&&ev.data?.previous_pane_id&&ev.data?.pane?.pane_id){
            const canonical=this.canonicalAddress(ev.data.previous_pane_id);
            if(!tracked.has(canonical))continue;
            const nextPane=ev.data.pane.pane_id;
            this.paneAliases.set(canonical,nextPane);
            this.notifyPane(ev.data.previous_pane_id);
            this.notifyPane(nextPane);
            // Re-subscribe with the new pane_id on the next loop pass.
            break;
          }
        }
      }catch{
        if(signal?.aborted)return;
        await new Promise(resolve=>{
          const timer=setTimeout(resolve,1000);
          signal?.addEventListener('abort',()=>{clearTimeout(timer);resolve();},{once:true});
        });
      }
    }
  }
  async deliver(address,question,signal,onAttempt){
    if(typeof address!=='string'||!PANE_RE.test(address))throw Error('selection');
    const expiresAt=Number.isSafeInteger(question?.expiresAt)?question.expiresAt:Date.now()+60000;
    // Gate delivery on live agent state: deliver only when idle/done; queue while working;
    // wait while blocked (never inject over approval dialogs or into a raw shell).
    for(;;){
      if(signal?.aborted||Date.now()>=expiresAt)throw Error('expired');
      const target=this.currentPane(address);
      const res=await this._rpc('agent.get',{target},{signal});
      const info=res?.type==='agent_info'?res.agent:null;
      if(!info||typeof info.agent!=='string'||!info.agent||info.agent_status==='unknown'){
        throw Error('agent_unavailable');
      }
      if(info.agent_status==='idle'||info.agent_status==='done')break;
      if(info.agent_status!=='working'&&info.agent_status!=='blocked')throw Error('agent_unavailable');
      const remaining=expiresAt-Date.now();
      if(remaining<=0)throw Error('expired');
      await this.waitForPaneChange(target,Math.min(this.pollIntervalMs,remaining),signal);
    }
    const target=this.currentPane(address);
    const token=randomBytes(16).toString('hex');
    const text=herdrPrompt(question,token);
    // Persist the single-use reply token BEFORE writing agent.prompt so an ambiguous write
    // is never auto-retried, yet a prompt that did land can still submit its answer once.
    onAttempt?.(token);
    const prompted=await this._rpc('agent.prompt',{target,text},{signal,timeout:this.promptTimeoutMs});
    if(prompted?.type!=='agent_prompted')throw Error('uncertain');
    return {mailbox:token,deferred:true};
  }
  async cancel(){
    // Journal deletion already invalidates the single-use reply token.
    // Never send ctrl+c/esc into the pane, which could disrupt the owner's own work.
  }
  unmatched(){
    console.warn('herdr.unmatched_reply');
  }
  async *replies(signal){
    if(!this.replyEndpoint)throw Error('socket');
    const queue=[];
    let wake=null,closed=false;
    const push=item=>{
      if(wake){const fn=wake;wake=null;fn(item);}
      else queue.push(item);
    };
    const onAbort=()=>{closed=true;push(null);};
    signal?.addEventListener('abort',onAbort,{once:true});
    const server=new ReplyServer({
      endpoint:this.replyEndpoint,
      pointerFile:this.replyPointerFile,
      onReply:({token,text,paneId})=>new Promise(resolve=>{
        if(closed||signal?.aborted){resolve({ok:false,code:'closed'});return;}
        const canonicalPane=paneId?this.canonicalAddress(paneId):undefined;
        push({
          sender:'',
          replyTo:token,
          text,
          paneId:canonicalPane,
          ack:(ok,code)=>resolve(ok?{ok:true}:{ok:false,code:code??'closed'})
        });
      })
    });
    this.replyServer=server;
    await server.start();
    try{
      while(!closed&&!signal?.aborted){
        const item=queue.length?queue.shift():await new Promise(resolve=>{wake=resolve;});
        if(item===null)break;
        yield item;
      }
    }finally{
      closed=true;
      signal?.removeEventListener('abort',onAbort);
      while(queue.length){
        const item=queue.shift();
        item?.ack?.(false,'closed');
      }
      await server.close();
      if(this.replyServer===server)this.replyServer=null;
    }
  }
}
