import {createServer} from 'node:http';
import {once} from 'node:events';
import {createHash,randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';

export const path='/hub/v1/agents/connect';
const random=()=>randomBytes(32).toString('base64url');
export function origin(value){
  const u=new URL(value);
  if(u.protocol!=='https:'||u.origin!==value)throw Error('origin');
  return u.origin;
}

// Never pass a bearer to a child as an argument. secret-tool talks to the
// desktop Secret Service. No fallback to a plaintext credentials file.
export function keyring(hub,exec=execFileSync){
  const attributes=['application','agendhub-bridge','hub',origin(hub)];
  const run=(args,input)=>{try{return exec('/usr/bin/secret-tool',[...args,...attributes],
    {input,encoding:'utf8',stdio:['pipe','pipe','ignore'],timeout:30000});}catch{throw Error('keyring')}};
  return {
    save:value=>run(['store','--label=AgEnD Hub'],JSON.stringify(value)),
    read:()=>JSON.parse(run(['lookup'])),
    clear:()=>run(['clear'])
  };
}
async function post(hub,endpoint,body){
  const res=await fetch(origin(hub)+'/mcp/oauth/'+endpoint,{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{'content-type':typeof body==='string'?'application/json':'application/x-www-form-urlencoded'},body
  });
  if(!res.ok)throw Error('oauth');
  return res.json();
}
async function redeem(hub,vault,params,targets){
  const result=await post(hub,'token',new URLSearchParams({...params,resource:hub+path}));
  if(!result.access_token||!result.refresh_token||!result.agents?.length)throw Error('grant');
  const agents=result.agents.map(({ref,id})=>{
    const local=targets.find(t=>t.ref===ref);
    if(!local||!id||(local.id&&local.id!==id))throw Error('unknown target');
    return {...local,id};
  });
  if(new Set(agents.map(a=>a.id)).size!==agents.length||
     new Set(agents.map(a=>a.address)).size!==agents.length)throw Error('duplicate target');
  vault.save({client_id:params.client_id,refresh_token:result.refresh_token,agents});
  return {access:result.access_token,agents};
}
export function refresh(hub,vault){
  const {client_id,refresh_token,agents}=vault.read();
  return redeem(hub,vault,{grant_type:'refresh_token',client_id,refresh_token},agents);
}
export async function login(hub,vault,targets,show){
  if(!targets.length||targets.length>16)throw Error('selection');
  const state=random(),code_verifier=random();
  const server=createServer();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const host='127.0.0.1:'+server.address().port;
  const redirect_uri='http://'+host+'/callback';
  let timer;
  try {
    const {client_id}=await post(hub,'register',JSON.stringify({client_name:'AgEnD Hub bridge',redirect_uris:[redirect_uri]}));
    const query=new URLSearchParams({client_id,state,redirect_uri,response_type:'code',resource:hub+path,
      code_challenge_method:'S256',code_challenge:createHash('sha256').update(code_verifier).digest('base64url'),
      scope:'agents:answer agents:state',agents:JSON.stringify(targets.map(({ref,name,tool})=>({ref,name,tool:tool??'Orca'})))});
    const code=await new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(Error('timeout')),600000);
      server.on('request',(req,res)=>{
        let u;
        try{u=new URL(req.url,redirect_uri);}catch{res.writeHead(400).end();return;}
        if(req.method!=='GET'||req.headers.host!==host||u.origin!=='http://'+host||u.pathname!=='/callback'||
          u.searchParams.get('state')!==state||u.searchParams.getAll('state').length!==1){
          res.writeHead(400).end();return;
        }
        res.writeHead(204,{'cache-control':'no-store','referrer-policy':'no-referrer'}).end();
        if(u.searchParams.getAll('code').length!==1||u.searchParams.has('error'))reject(Error('denied'));
        else resolve(u.searchParams.get('code'));
      });
      show(hub+'/mcp/oauth/authorize?'+query);
    });
    return await redeem(hub,vault,{grant_type:'authorization_code',client_id,code,code_verifier,redirect_uri},targets);
  }finally{clearTimeout(timer);server.close();server.closeAllConnections();}
}

export async function logout(hub,vault){
  const {client_id,refresh_token}=vault.read();
  await post(hub,'revoke',new URLSearchParams({client_id,token:refresh_token,token_type_hint:'refresh_token'}));
  vault.clear();
}
