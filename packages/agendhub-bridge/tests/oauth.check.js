import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {login,refresh,logout,keyring,origin,path} from '../src/oauth.js';
const hub='https://hub.invalid';
test('keyring saves secrets only through stdin and scopes the entry to the HTTPS origin',()=>{
  for(const value of ['http://host','https://a@host','https://host/path','https://host?token'])assert.throws(()=>origin(value));
  keyring(hub,(command,args,opts)=>{
    assert.equal(command,'/usr/bin/secret-tool');
    assert.ok(args.includes(hub));
    assert.ok(!args.join(' ').includes('private'));
    assert.equal(opts.input,'{"refresh_token":"private"}');
  }).save({refresh_token:'private'});
});
test('loopback consent binds state, PKCE, chosen refs and the gateway resource on both exchanges',async t=>{
  const fetchLocal=global.fetch;
  let saved,challenge,callback;
  const vault={save:v=>{saved=v},read:()=>saved,clear:()=>{saved=null}};
  t.mock.method(global,'fetch',async(url,{body,redirect})=>{
    assert.equal(redirect,'error');
    if(url===hub+'/mcp/oauth/register')return Response.json({client_id:'app'});
    if(url.endsWith('/revoke')){
      assert.equal(body.get('token'),'r2');
      return Response.json({});
    }
    assert.equal(body.get('resource'),hub+path);
    if(body.has('code')){
      assert.equal(body.get('code'),'demo');
      assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'),challenge);
    }else assert.equal(body.get('refresh_token'),'r1');
    return Response.json({agents:[{id:'abc',ref:'chosen'}],access_token:'short',refresh_token:body.has('code')?'r1':'r2'});
  });
  await login(hub,vault,[{ref:'chosen',name:'Alice',address:'local'},{ref:'other',name:'Bob'}],link=>{
    const params=new URL(link).searchParams;
    challenge=params.get('code_challenge');
    assert.equal(params.get('resource'),hub+path);
    assert.ok(!link.includes('local'));
    const uri=params.get('redirect_uri');
    callback=(async()=>{
      assert.equal((await fetchLocal(uri+'?code=bad&state=wrong')).status,400);
      await fetchLocal(uri+'?code=demo&state='+params.get('state'));
    })();
  });
  await callback;
  assert.equal(saved.agents.length,1);
  assert.equal(saved.agents[0].address,'local');
  assert.ok(!JSON.stringify(saved).includes('short'));
  await refresh(hub,vault);
  await logout(hub,vault);
  assert.equal(saved,null);
});

test('oauth login forwards driver tool label (Herdr vs default Orca) in authorize query',async t=>{
  const fetchLocal=global.fetch;
  let saved,callback,sentAgents;
  const vault={save:v=>{saved=v},read:()=>saved,clear:()=>{saved=null}};
  t.mock.method(global,'fetch',async url=>{
    if(url===hub+'/mcp/oauth/register')return Response.json({client_id:'app'});
    return Response.json({agents:[{id:'id-h',ref:'r1'}],access_token:'a',refresh_token:'r'});
  });
  await login(hub,vault,[{ref:'r1',name:'HerdrBot',address:'w1:p1',tool:'Herdr'}],link=>{
    const params=new URL(link).searchParams;
    sentAgents=JSON.parse(params.get('agents'));
    callback=fetchLocal(params.get('redirect_uri')+'?code=ok&state='+params.get('state'));
  });
  await callback;
  assert.deepEqual(sentAgents,[{ref:'r1',name:'HerdrBot',tool:'Herdr'}]);
  assert.equal(saved.agents[0].tool,'Herdr');
});

test('a swapped or duplicate mapping never enters the keyring',async t=>{
  const vault={read:()=>({client_id:'app',refresh_token:'refresh',agents:[
    {ref:'one',address:'local',id:'id-1'},{ref:'two',address:'other',id:'id-2'}
  ]}),save:()=>assert.fail('bad mapping persisted')};
  let agents=[];
  t.mock.method(global,'fetch',async()=>Response.json({agents,access_token:'a',refresh_token:'r'}));
  for(agents of [
    [{id:'id-1',ref:'unknown'}],
    [{id:'id-1',ref:'two'}],
    [{id:'id-1',ref:'one'},{id:'id-1',ref:'one'}]
  ])await assert.rejects(refresh(hub,vault),/target/);
});
