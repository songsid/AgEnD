import {createServer,createConnection} from 'node:net';
import {chmodSync,lstatSync,readdirSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {once} from 'node:events';
import {assertPrivateDir,assertPrivateSocket,replySocketEndpoint,windows} from './platform.js';
import {digest} from './journal.js';
import {origin} from './oauth.js';

const TOKEN_RE=/^[0-9a-f]{32}$/;
const MAX_ANSWER_BYTES=131072;
const MAX_FRAME_BYTES=196608;
const SOCKET_TIMEOUT_MS=10000;

export function validReplyToken(token){
  return typeof token==='string'&&TOKEN_RE.test(token);
}

export function validAnswerText(text){
  return typeof text==='string'&&text.trim().length>0&&Buffer.byteLength(text,'utf8')<=MAX_ANSWER_BYTES;
}

function unlinkIfStaleSocket(path){
  let stat;
  try{stat=lstatSync(path);}catch{return;}
  if(!stat.isSocket()||stat.isSymbolicLink()||stat.uid!==process.getuid())throw Error('socket');
  unlinkSync(path);
}

// Local 0o600 reply socket owned by the running bridge. Agents pipe their answer on stdin to
// `agendhub-bridge reply --token <32-hex>`, which sends it here so nothing travels on argv.
export class ReplyServer {
  constructor({endpoint,pointerFile=null,onReply}){
    this.endpoint=endpoint;
    this.pointerFile=pointerFile;
    this.onReply=onReply;
    this.server=null;
    this.sockets=new Set();
  }
  async start(){
    if(this.server)return;
    if(!windows())unlinkIfStaleSocket(this.endpoint);
    const server=createServer(socket=>{
      this.sockets.add(socket);
      socket.on('close',()=>this.sockets.delete(socket));
      socket.setTimeout(SOCKET_TIMEOUT_MS,()=>socket.destroy());
      let chunks=[],bytes=0,handled=false;
      const finish=payload=>{
        if(handled)return;
        handled=true;
        try{socket.end(JSON.stringify(payload)+'\n');}catch{socket.destroy();}
      };
      socket.on('data',chunk=>{
        if(handled)return;
        bytes+=chunk.length;
        if(bytes>MAX_FRAME_BYTES){finish({ok:false,code:'invalid'});return;}
        const nl=chunk.indexOf(0x0a);
        if(nl===-1){chunks.push(chunk);return;}
        chunks.push(chunk.subarray(0,nl));
        const raw=Buffer.concat(chunks).toString('utf8');
        let msg;
        try{msg=JSON.parse(raw);}catch{finish({ok:false,code:'invalid'});return;}
        if(!msg||typeof msg!=='object'||!validReplyToken(msg.token)||!validAnswerText(msg.text)||
           (msg.paneId!==undefined&&typeof msg.paneId!=='string')){
          finish({ok:false,code:'invalid'});return;
        }
        Promise.resolve(this.onReply({token:msg.token,text:msg.text,paneId:msg.paneId}))
          .then(res=>finish(res&&typeof res.ok==='boolean'?res:{ok:false,code:'closed'}))
          .catch(()=>finish({ok:false,code:'closed'}));
      });
      socket.on('error',()=>socket.destroy());
    });
    server.listen(this.endpoint);
    await once(server,'listening');
    if(!windows()){
      chmodSync(this.endpoint,0o600);
      assertPrivateSocket(this.endpoint);
    }else if(this.pointerFile){
      writeFileSync(this.pointerFile,this.endpoint,{encoding:'utf8',mode:0o600});
    }
    this.server=server;
  }
  async close(){
    const server=this.server;
    this.server=null;
    for(const socket of this.sockets)socket.destroy();
    this.sockets.clear();
    if(server){
      await new Promise(resolve=>server.close(()=>resolve()));
    }
    if(!windows()){
      try{unlinkIfStaleSocket(this.endpoint);}catch{}
    }else if(this.pointerFile){
      try{unlinkSync(this.pointerFile);}catch{}
    }
  }
}

function discoverEndpoints({endpoint,dir,hub,env=process.env,platform=process.platform}){
  if(endpoint)return [endpoint];
  if(env.AGENDHUB_REPLY_SOCKET?.trim())return [env.AGENDHUB_REPLY_SOCKET.trim()];
  if(hub){
    const h=digest(origin(hub));
    return [replySocketEndpoint(dir,h,{platform,env})];
  }
  assertPrivateDir(dir,{platform});
  const entries=readdirSync(dir).sort();
  if(windows(platform)){
    const out=[];
    for(const name of entries){
      if(!/^reply-[0-9a-f]{16}\.endpoint$/.test(name))continue;
      const p=readFileSync(join(dir,name),'utf8').trim();
      if(p.startsWith('\\\\.\\pipe\\agendhub-bridge-reply-'))out.push(p);
    }
    return out;
  }
  return entries
    .filter(name=>/^reply-[0-9a-f]{16}\.sock$/.test(name))
    .map(name=>join(dir,name));
}

function sendOne(endpoint,payload,{platform=process.platform}={}){
  return new Promise((resolve,reject)=>{
    if(!windows(platform)){
      try{assertPrivateSocket(endpoint,{platform});}
      catch{reject(Error('socket'));return;}
    }
    const socket=createConnection(endpoint);
    let buf='',settled=false;
    const done=(err,res)=>{
      if(settled)return;
      settled=true;
      socket.destroy();
      if(err)reject(err);
      else resolve(res);
    };
    socket.setTimeout(SOCKET_TIMEOUT_MS,()=>done(Error('timeout')));
    socket.on('error',()=>done(Error('unavailable')));
    socket.on('connect',()=>{
      socket.write(JSON.stringify(payload)+'\n');
    });
    socket.on('data',chunk=>{
      buf+=chunk.toString('utf8');
      if(Buffer.byteLength(buf,'utf8')>4096){done(Error('invalid'));return;}
      const nl=buf.indexOf('\n');
      if(nl===-1)return;
      try{done(null,JSON.parse(buf.slice(0,nl)));}
      catch{done(Error('invalid'));}
    });
    socket.on('close',()=>done(Error('unavailable')));
  });
}

export async function sendReply({token,text,paneId,endpoint,dir,hub,env=process.env,platform=process.platform}){
  if(!validReplyToken(token))throw Error('token');
  if(!validAnswerText(text))throw Error('answer');
  const targets=discoverEndpoints({endpoint,dir,hub,env,platform});
  if(!targets.length)throw Error('unavailable');
  const payload={token,text,...(paneId?{paneId}:{})};
  let lastCode='unavailable';
  for(const target of targets){
    let res;
    try{res=await sendOne(target,payload,{platform});}
    catch{continue;}
    if(res?.ok===true)return {ok:true};
    if(res?.code==='closed'||res?.code==='pane_mismatch'||res?.code==='invalid')throw Error(res.code);
    lastCode=res?.code??'closed';
  }
  throw Error(lastCode==='unknown_token'?'closed':lastCode);
}

export async function readStdinAnswer(stream=process.stdin){
  const chunks=[];
  let bytes=0;
  for await(const chunk of stream){
    const buf=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
    bytes+=buf.length;
    if(bytes>MAX_ANSWER_BYTES)throw Error('answer');
    chunks.push(buf);
  }
  const text=Buffer.concat(chunks).toString('utf8');
  if(!validAnswerText(text))throw Error('answer');
  return text;
}
