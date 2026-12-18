import {createHash,randomInt,randomUUID} from "node:crypto";
import type {IncomingMessage} from "node:http";
import type {Duplex} from "node:stream";
import {WebSocketServer,WebSocket} from "ws";
import {HUB_LIMITS} from "../protocol.js";
import {GATEWAY_PATH,type HubMcpAuth} from "../mcp/auth.js";
import {personFromString,type HubCore} from "../http/core.js";
import type {HubGroupRooms} from "../rooms/service.js";
import {parseStrictJson} from "../validation.js";
import {incoming,required,type Incoming} from "./frames.js";
import {question} from "./rooms.js";

type Principal=Awaited<ReturnType<HubMcpAuth["authenticateGateway"]>>;
type Agent={state:string;ready:boolean};
type Lease={agent:string;digest:string;nonce:string;until:number};
interface Link {
  ws:WebSocket;auth:Principal;agents:Map<string,Agent>;leases:Map<string,Lease>;
  epoch:number;pong:number;busy:boolean;again:boolean;
}
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const nextSequence="(SELECT COALESCE(MAX(sequence),0)+1 FROM hub_gateway_questions WHERE agent_id=?)";

export class AgentGateway {
  private readonly server=new WebSocketServer({noServer:true,clientTracking:false,maxPayload:HUB_LIMITS.frame,perMessageDeflate:false});
  private readonly links=new Set<Link>();
  private readonly accepting=new Set<Duplex>();
  private readonly attempts=new Map<string,number[]>();
  private closed=false;
  constructor(private core:HubCore,private auth:HubMcpAuth,private rooms:HubGroupRooms){
    auth.gatewayRevoked=appId=>{for(const l of this.links)if(l.auth.appId===appId)l.ws.close(4403);};
    rooms.gatewayWake=()=>{for(const link of this.links)this.pump(link);};
    rooms.gatewayPresence=id=>this.find(id)?.agents.get(id)?.state??"offline";
  }
  private find(id:string){return [...this.links].find(l=>l.agents.has(id));}
  close(){
    if(this.closed)return;
    this.closed=true;
    delete this.auth.gatewayRevoked;
    delete this.rooms.gatewayWake;
    delete this.rooms.gatewayPresence;
    for(const socket of this.accepting)socket.destroy();
    for(const l of this.links)l.ws.terminate();
    this.links.clear();
    this.server.close();
  }
  async upgrade(req:IncomingMessage,socket:Duplex,head:Buffer){
    socket.on("error",()=>socket.destroy());
    const token=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization??"")?.[1];
    if(this.closed||!token||req.method!=="GET"||req.url!==GATEWAY_PATH||req.headers.origin!==undefined||
      req.headers.cookie!==undefined||req.headersDistinct.authorization?.length!==1||
      req.headers.host!==new URL(this.auth.gatewayResource).host||this.accepting.size>=32||this.links.size>=256){
      socket.destroy();return;
    }
    this.accepting.add(socket);
    const timeout=setTimeout(()=>socket.destroy(),5000);
    try {
      const auth=await this.auth.authenticateGateway(token);
      if(this.closed||socket.destroyed||!auth.current()||this.links.size>=256)throw Error();
      const now=this.core.now();
      for(const [key,times] of this.attempts)if(times.every(t=>now-t>=60000))this.attempts.delete(key);
      const attempts=(this.attempts.get(auth.owner)??[]).filter(t=>now-t<60000);
      if(attempts.length>=10||this.attempts.size>=1024||[...this.links].filter(l=>l.auth.owner===auth.owner).length>=4)throw Error();
      this.attempts.set(auth.owner,[...attempts,now]);
      this.server.handleUpgrade(req,socket,head,ws=>this.accept(ws,auth));
    }catch{socket.destroy();}
    finally{clearTimeout(timeout);this.accepting.delete(socket);}
  }
  private accept(ws:WebSocket,auth:Principal){
    const l:Link={ws,auth,agents:new Map(),leases:new Map(),epoch:0,pong:this.core.now(),busy:false,again:false};
    this.links.add(l);
    const hello=setTimeout(()=>ws.close(4408),5000);
    const tick=setInterval(()=>{
      if(ws.readyState!==WebSocket.OPEN)return;
      if(!auth.current())ws.close(this.core.now()>=auth.expiresAt?4401:4403);
      else if(this.core.now()-l.pong>=45000)ws.terminate();
      else ws.ping();
    },HUB_LIMITS.heartbeat);
    const expiry=setTimeout(()=>ws.close(4401),Math.max(0,auth.expiresAt-this.core.now()));
    ws.on("pong",()=>{l.pong=this.core.now();});
    ws.on("close",()=>{clearTimeout(hello);clearTimeout(expiry);clearInterval(tick);this.links.delete(l);});
    ws.on("error",()=>ws.terminate());
    let pending=0,work=Promise.resolve();
    ws.on("message",(data,binary)=>{
      if(binary||++pending>HUB_LIMITS.pending){ws.close(1008);return;}
      work=work.then(async()=>{
        const parsed=incoming.safeParse(parseStrictJson(data.toString()));
        if(!parsed.success){this.send(l,"error",{code:"invalid"});return;}
        const f=parsed.data;
        if(!auth.current()){ws.close(4403);return;}
        if(f.type==="hello"){
          if(l.epoch){ws.close(1008);return;}
          clearTimeout(hello);this.hello(l,f);return;
        }
        if(!l.epoch||f.linkEpoch!==l.epoch){ws.close(1008);return;}
        try{await this.handle(l,f);}catch{this.send(l,"error",{code:"denied"},f.requestId);}
      }).catch(()=>ws.close(1008)).finally(()=>{pending--;});
    });
  }
  private send(l:Link,type:string,payload:unknown,requestId:string=randomUUID(),agentId?:string){
    const body=JSON.stringify({v:1,type,requestId,linkEpoch:l.epoch,agentId,payload});
    if(!this.links.has(l)||l.ws.readyState!==WebSocket.OPEN)return;
    if(!l.auth.current()){l.ws.close(4403);return;}
    if(Buffer.byteLength(body)>HUB_LIMITS.frame||l.ws.bufferedAmount>HUB_LIMITS.sendQueue){l.ws.close(1013);return;}
    l.ws.send(body);
  }
  private hello(l:Link,f:Extract<Incoming,{type:"hello"}>){
    if(!f.payload.supportedVersions.includes(1)||required.some(c=>!f.payload.capabilities.includes(c))){l.ws.close(4409);return;}
    l.epoch=randomInt(1,2**47);
    const agents=f.payload.agentIds.map(agentId=>{
      const accepted=this.core.atomic(db=>!!db.prepare("SELECT 1 FROM hub_external_agents WHERE id=? AND app_id=? AND owner=? AND enabled=1").get(agentId,l.auth.appId,l.auth.owner));
      if(accepted){
        const old=this.find(agentId);
        if(old){old.agents.delete(agentId);this.send(old,"agent.detached",{},randomUUID(),agentId);if(!old.agents.size)old.ws.close(1000);}
        l.agents.set(agentId,{state:"idle",ready:false});
      }
      return {agentId,accepted};
    });
    this.send(l,"welcome",{agents,selectedVersion:1,capabilities:required,hubId:this.core.deps.config.hubId,
      revocationVersion:this.core.directoryEpoch},f.requestId);
    if(!l.agents.size)l.ws.close(4403);
  }
  private active(l:Link,id:string){
    return this.links.has(l)&&l.ws.readyState===WebSocket.OPEN&&l.agents.has(id)&&l.auth.current();
  }
  private pump(l:Link){
    if(l.busy){l.again=true;return;}
    l.busy=true;
    void this.deliver(l).catch(()=>l.ws.close(1013)).finally(()=>{
      l.busy=false;if(l.again){l.again=false;this.pump(l);}
    });
  }
  private async deliver(l:Link){
    for(const [agent,a] of l.agents){
      if(!a.ready||a.state==="paused"||!this.active(l,agent))continue;
      const pending=this.core.atomic(db=>db.prepare("SELECT id FROM hub_gateway_questions WHERE agent_id=? AND state='queued' AND expires>? ORDER BY rowid LIMIT 128").all(agent,this.core.now()) as {id:string}[]);
      for(const {id} of pending){
        const read=()=>this.core.atomic(db=>question(db,l.auth.appId,agent,id,this.core.now()));
        const q=read();
        if(!q||!await this.core.eligible(personFromString(q.asker))||!await this.core.eligible(personFromString(q.owner)))continue;
        const permit=await this.core.groupAsker(personFromString(q.asker),{requestId:id,current:()=>this.active(l,agent)});
        permit.assertCurrent();
        if(!this.active(l,agent)||l.agents.get(agent)?.state==="paused"||read()?.state!=="queued")continue;
        const text=this.core.deps.content.get(q.content)?.question;
        if(!text||Buffer.byteLength(text)>HUB_LIMITS.question)continue;
        if(!this.active(l,agent)||read()?.state!=="queued")continue;
        this.core.atomic(db=>db.prepare("UPDATE hub_gateway_questions SET state='sent' WHERE id=?").run(id));
        // M-4795: the owner's answer rules as they stand at send time, a sibling of text; absent when unset or cleared.
        const answerRules=q.answerRules?{answerRules:{version:q.rulesVersion,text:q.answerRules}}:{};
        this.send(l,"room.ask",{messageId:id,roomId:q.room_id,roomName:q.roomName,asker:q.askerName,text,expiresAt:q.expires,...answerRules},randomUUID(),agent);
      }
    }
  }
  private async handle(l:Link,f:Exclude<Incoming,{type:"hello"}>){
    if(f.type==="reconcile"){
      const {agentId:id,pending,afterReceiptSequence}=f.payload;
      const agent=l.agents.get(id);
      if(!agent||!this.active(l,id))throw Error();
      const result=this.core.atomic(db=>{
        const rows=db.prepare("SELECT id,state,sequence FROM hub_gateway_questions WHERE agent_id=? AND sequence>? ORDER BY sequence LIMIT 129").all(id,afterReceiptSequence);
        const lookup=db.prepare("SELECT state,expires FROM hub_gateway_questions WHERE agent_id=? AND id=?");
        const outstanding=pending.map(({messageId})=>{
          const row=lookup.get(id,messageId) as {state:string;expires:number}|undefined;
          return {messageId,state:row&&row.expires>this.core.now()?row.state:"cancelled"};
        });
        return {agentId:id,receipts:rows.slice(0,128),more:rows.length>128,outstanding};
      });
      this.send(l,"reconcile",result,f.requestId);
      if(!result.more){
        // No admit was issued for a sent-only delivery. A bridge must not invoke
        // the driver until admission succeeds. Never replay admitted work.
        if(!agent.ready)this.core.atomic(db=>db.prepare("UPDATE hub_gateway_questions SET state='queued' WHERE agent_id=? AND state='sent'").run(id));
        agent.ready=true;this.pump(l);
      }
      return;
    }
    const id=f.agentId,agent=l.agents.get(id);
    if(!agent?.ready||!this.active(l,id))throw Error();
    if(f.type==="agent.state"){agent.state=f.payload.state;this.pump(l);return;}
    const mid=f.payload.messageId;
    if(f.type==="receipt"&&f.payload.stage==="answered"){
      if(!this.core.atomic(db=>db.prepare("SELECT 1 FROM hub_gateway_questions WHERE id=? AND agent_id=? AND state='answered'").get(mid,id)))throw Error();
      this.send(l,"receipt",{ok:true,messageId:mid},f.requestId,id);return;
    }
    const before=this.core.atomic(db=>question(db,l.auth.appId,id,mid,this.core.now()));
    if(!before||before.state==="queued"||!await this.core.eligible(personFromString(before.asker))||
       !await this.core.eligible(personFromString(before.owner)))throw Error();
    const permit=await this.core.groupAsker(personFromString(before.asker),{requestId:f.requestId,current:()=>this.active(l,id)});
    const result=this.core.atomic((db,tx)=>{
      const q=question(db,l.auth.appId,id,mid,this.core.now());
      if(!this.active(l,id)||!q)throw Error();
      const advance=(state:string)=>db.prepare(`UPDATE hub_gateway_questions SET state=?,sequence=${nextSequence} WHERE id=?`).run(state,id,mid);
      if(f.type==="authorize.request"){
        const lease=randomUUID(),until=Math.min(q.expires,this.core.now()+30000);
        if(f.payload.phase==="admit"){
          if(q.state!=="sent")throw Error();
          advance("admitted");
        }else{
          if(!["delivered","consumed","uncertain"].includes(q.state))throw Error();
          for(const [k,v] of l.leases)if(v.until<=this.core.now())l.leases.delete(k);
          l.leases.set(mid,{nonce:lease,agent:id,until,digest:f.payload.digest});
        }
        return ()=>this.send(l,"authorize.result",{ok:true,lease,until,messageId:mid},f.requestId,id);
      }
      if(f.type==="receipt"){
        const stage=f.payload.stage;
        if(stage==="answered"||stage==="delivered"&&q.state!=="admitted"||stage==="consumed"&&q.state!=="delivered")throw Error();
        advance(stage==="rejected"?"failed":stage);
        return ()=>this.send(l,"receipt",{ok:true,messageId:mid},f.requestId,id);
      }
      const lease=l.leases.get(mid);
      if(!lease||lease.agent!==id||lease.nonce!==f.payload.lease||lease.until<=this.core.now()||
        lease.digest!==hash(f.payload.text))throw Error();
      const publish=this.rooms.publishExternal(db,tx,q,f.payload.text);
      advance("answered");
      return ()=>{l.leases.delete(mid);publish();this.send(l,"room.answer-ack",{ok:true,messageId:mid},f.requestId,id);};
    },permit);
    result();
  }
}
