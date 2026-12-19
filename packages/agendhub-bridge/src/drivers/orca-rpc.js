import {createConnection} from 'node:net';
import {lstatSync,readFileSync} from 'node:fs';
import {dirname,join,posix} from 'node:path';
import {randomUUID} from 'node:crypto';
import {assertPrivateDir,orcaUserDataDir,windows} from '../platform.js';

export const ORCA_REPLAY_ONLY_CONTRACT_VERSION=2;

const MAX_RPC_BYTES=1024*1024;
const DEFAULT_TIMEOUT_MS=30000;
const SHORT_DAEMON_PREFIX='/tmp/.orca-daemon-';

export function readOrcaMetadata(userDataDir=orcaUserDataDir()){
  const file=join(userDataDir,'orca-runtime.json');
  let meta;
  try{meta=JSON.parse(readFileSync(file,'utf8'));}
  catch{throw Error('runtime');}
  const transports=Array.isArray(meta?.transports)?meta.transports:(meta?.transport?[meta.transport]:[]);
  const transport=transports.find(t=>t&&(t.kind==='unix'||t.kind==='named-pipe')&&typeof t.endpoint==='string');
  if(!transport||typeof meta?.authToken!=='string'||!meta.authToken||typeof meta?.runtimeId!=='string'){
    throw Error('runtime');
  }
  return {runtimeId:meta.runtimeId,pid:meta.pid,authToken:meta.authToken,transport};
}

// Match Orca's own local-socket trust check: never send authToken to a planted listener in shared /tmp,
// and require the Unix socket itself to be a non-symlink socket owned by this user.
export function assertTrustedOrcaSocket(endpoint,{platform=process.platform,uid=process.getuid?.()}={}){
  if(windows(platform))return;
  if(endpoint.startsWith(SHORT_DAEMON_PREFIX+uid+'/')){
    const runtimeDir=posix.dirname(endpoint);
    assertPrivateDir(posix.dirname(runtimeDir),{platform,uid});
    assertPrivateDir(runtimeDir,{platform,uid});
  }else{
    assertPrivateDir(dirname(endpoint),{platform,uid});
  }
  const stat=lstatSync(endpoint);
  if(!stat.isSocket()||stat.isSymbolicLink()||stat.uid!==uid)throw Error('socket');
}

// Talk directly to Orca's local daemon RPC socket with newline-delimited JSON so question text
// and owner answer rules never appear on argv or in process listings.
export function orcaRpc(userDataDir,method,params,{
  signal,
  timeout=DEFAULT_TIMEOUT_MS,
  orchestrationRequestId,
  orchestrationContractVersion
}={}){
  return new Promise((resolve,reject)=>{
    if(signal?.aborted){reject(Error('aborted'));return;}
    let meta;
    try{
      meta=readOrcaMetadata(userDataDir);
      if(meta.transport.kind==='unix')assertTrustedOrcaSocket(meta.transport.endpoint);
    }catch(err){reject(err);return;}

    const socket=createConnection(meta.transport.endpoint);
    const id=randomUUID();
    let buf='',settled=false,written=false;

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
    const timer=setTimeout(()=>done(Object.assign(Error('runtime_timeout'),{code:'runtime_timeout',written})),timeout);

    socket.setEncoding('utf8');
    socket.on('error',()=>done(Object.assign(Error('runtime_unavailable'),{code:'runtime_unavailable',written})));
    socket.on('close',()=>done(Object.assign(Error('runtime_unavailable'),{code:'runtime_unavailable',written})));
    socket.on('connect',()=>{
      const body={
        id,
        authToken:meta.authToken,
        method,
        ...(params!==undefined?{params}:{}),
        ...(orchestrationRequestId?{orchestrationRequestId}:{}),
        ...(orchestrationContractVersion!==undefined?{orchestrationContractVersion}:{})
      };
      const line=JSON.stringify(body)+'\n';
      if(Buffer.byteLength(line,'utf8')>MAX_RPC_BYTES){
        done(Object.assign(Error('payload'),{written:false}));return;
      }
      written=true;
      socket.write(line);
    });
    socket.on('data',chunk=>{
      buf+=chunk;
      if(Buffer.byteLength(buf,'utf8')>MAX_RPC_BYTES){
        done(Object.assign(Error('invalid_runtime_response'),{written}));return;
      }
      let nl;
      while((nl=buf.indexOf('\n'))!==-1&&!settled){
        const line=buf.slice(0,nl);
        buf=buf.slice(nl+1);
        if(!line.trim())continue;
        let frame;
        try{frame=JSON.parse(line);}
        catch{done(Object.assign(Error('invalid_runtime_response'),{written}));return;}
        if(frame&&typeof frame==='object'&&frame._keepalive===true){
          timer.refresh();
          continue;
        }
        if(frame?.id!==id){done(Object.assign(Error('invalid_runtime_response'),{written}));return;}
        if(frame._meta?.runtimeId&&frame._meta.runtimeId!==meta.runtimeId){
          done(Object.assign(Error('runtime_unavailable'),{code:'runtime_unavailable',written}));return;
        }
        if(frame.ok===false){
          const code=typeof frame.error?.code==='string'?frame.error.code:'command';
          const err=Object.assign(Error(code),{code,written});
          done(err);
          return;
        }
        if(frame.ok!==true){done(Object.assign(Error('invalid_runtime_response'),{written}));return;}
        done(null,frame.result);
        return;
      }
    });
  });
}
