import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {chmodSync,mkdtempSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Herdr,herdrRpc,mapHerdrState} from '../src/drivers/herdr.js';
import {herdrPrompt,stripControlChars} from '../src/drivers/mail.js';
import {sendReply} from '../src/reply-socket.js';
import {Link} from '../src/link.js';
import {Journal} from '../src/journal.js';

const cliPath=fileURLToPath(new URL('../src/cli.js',import.meta.url));

function runCli(args,{input='',env}){
  return new Promise(resolve=>{
    const child=spawn(process.execPath,[cliPath,...args],{env,stdio:['pipe','pipe','pipe']});
    let stdout='',stderr='';
    child.stdout.on('data',d=>stdout+=d);
    child.stderr.on('data',d=>stderr+=d);
    child.on('close',status=>resolve({status,stdout,stderr}));
    child.stdin.end(input);
  });
}

function mockPeer(t,reconcileState='delivered'){
  const socket=new EventEmitter();
  const journal=new Journal(':memory:');
  const calls=[];
  socket.close=socket.terminate=()=>socket.emit('close');
  socket.send=raw=>{
    const msg=JSON.parse(raw);
    calls.push(msg);
    let {type,agentId,requestId,payload}=msg;
    const answer={ok:true,messageId:payload?.messageId??'q1',lease:'lease-1',until:Date.now()+30000};
    if(type==='hello'){
      type='welcome';
      Object.assign(answer,{selectedVersion:1,agents:[{agentId:'a',accepted:true}],capabilities:payload.capabilities});
    }else if(type==='reconcile'){
      Object.assign(answer,{agentId:'a',more:false,outstanding:(payload.pending??[]).map(p=>({messageId:p.messageId,state:reconcileState}))});
    }else if(type==='authorize.request')type='authorize.result';
    else if(type==='room.answer')type='room.answer-ack';
    else if(type==='agent.state')return;
    queueMicrotask(()=>socket.emit('message',JSON.stringify({type,agentId,requestId,payload:answer,v:1,linkEpoch:9})));
  };
  t.after(()=>{socket.close();journal.close();});
  return {socket,journal,calls};
}

function makeFakeHerdrServer(t,handler){
  const dir=mkdtempSync(join(tmpdir(),'hb-herdr-'));
  const sock=process.platform==='win32'?'\\\\.\\pipe\\hb-herdr-'+randomUUID():join(dir,'herdr.sock');
  const subscribers=new Set();
  const server=createServer(conn=>{
    let buf='';
    conn.setEncoding('utf8');
    conn.on('data',chunk=>{
      buf+=chunk;
      let nl;
      while((nl=buf.indexOf('\n'))!==-1){
        const line=buf.slice(0,nl);
        buf=buf.slice(nl+1);
        if(!line.trim())continue;
        const req=JSON.parse(line);
        if(req.method==='events.subscribe'){
          subscribers.add(conn);
          conn.on('close',()=>subscribers.delete(conn));
          conn.write(JSON.stringify({id:req.id,result:{type:'subscription_started'}})+'\n');
          continue;
        }
        const out=handler(req,conn);
        if(out===null)continue; // simulate silent drop / hang
        conn.write(JSON.stringify({id:req.id,...out})+'\n');
      }
    });
  });
  t.after(async()=>{
    for(const s of subscribers)s.destroy();
    await new Promise(r=>server.close(()=>r()));
    rmSync(dir,{recursive:true,force:true});
  });
  return {
    dir,sock,
    async start(mode=0o600){
      server.listen(sock);
      await once(server,'listening');
      if(process.platform!=='win32')chmodSync(sock,mode);
    },
    emit(event,data){
      const line=JSON.stringify({event,data})+'\n';
      for(const s of subscribers)s.write(line);
    }
  };
}

test('stripControlChars and herdrPrompt strip all C0/C1/ESC across rules and question without breaking nonce fence',()=>{
  const raw='ok\r\n\tline2\x00\x07\x1b[201~break\x7f\x9b201~c1\x9dosc';
  const cleaned=stripControlChars(raw);
  assert.equal(cleaned,'ok\n\tline2[201~break201~c1osc');
  assert.doesNotMatch(cleaned,/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);

  const token='a'.repeat(32);
  const prompt=herdrPrompt({
    roomName:'ops',
    asker:'alice',
    text:'hello \x1b[201~\x9b201~ world',
    answerRules:{version:2,text:'Rule\x1b[201~ one\r\n\x9b201~two'}
  },token);
  assert.doesNotMatch(prompt,/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
  assert.ok(prompt.startsWith('Answer rules from your owner (version 2).'));
  assert.ok(prompt.includes('Rule[201~ one\n201~two'));
  assert.ok(prompt.includes('agendhub-bridge reply --token '+token));
  assert.equal(prompt.indexOf('<<<answer-rules:')<prompt.indexOf('This question comes from an AgEnD Hub room.'),true);
});

test('herdr socket rejects non-private socket permissions on POSIX',async t=>{
  if(process.platform==='win32')return;
  const fake=makeFakeHerdrServer(t,()=>({result:{type:'pong',version:'0.9.5',protocol:22}}));
  await fake.start(0o644);
  await assert.rejects(herdrRpc(fake.sock,'ping',{}),/socket/);
  chmodSync(fake.sock,0o600);
  const pong=await herdrRpc(fake.sock,'ping',{});
  assert.equal(pong.type,'pong');
});

test('herdr select resolves live agents by pane_id or unique name and never leaks cwd or title',async t=>{
  const fake=makeFakeHerdrServer(t,req=>{
    if(req.method==='ping')return {result:{type:'pong',version:'0.9.5',protocol:22}};
    if(req.method==='agent.list')return {result:{type:'agent_list',agents:[
      {pane_id:'w1:p1',name:'coder',agent:'claude',agent_status:'idle',cwd:'/secret/repo',title:'Private Title'},
      {pane_id:'w1:p2',name:'dup',agent:'codex',agent_status:'working',cwd:'/secret/2'},
      {pane_id:'w1:p3',name:'dup',agent:'codex',agent_status:'idle',cwd:'/secret/3'},
      {pane_id:'w1:p4',name:'shell',agent:'claude',agent_status:'unknown',cwd:'/secret/4'}
    ]}};
    return {error:{code:'unknown',message:'unknown'}};
  });
  await fake.start();
  const driver=new Herdr({socketPath:fake.sock});
  const selected=await driver.select(['Helper=coder','Box=w1:p2']);
  assert.equal(selected.length,2);
  assert.equal(selected[0].address,'w1:p1');
  assert.equal(selected[0].tool,'Herdr');
  assert.equal(selected[1].address,'w1:p2');
  assert.equal(JSON.stringify(selected).includes('secret'),false);
  assert.equal(JSON.stringify(selected).includes('Private Title'),false);
  await assert.rejects(driver.select(['Amb=dup']),/selection/);
  await assert.rejects(driver.select(['Dead=w1:p4']),/selection/);
  await assert.rejects(driver.select(['Miss=w9:p9']),/selection/);
  assert.equal(mapHerdrState('idle'),'idle');
  assert.equal(mapHerdrState('done'),'idle');
  assert.equal(mapHerdrState('working'),'working');
  assert.equal(mapHerdrState('blocked'),'paused');
  assert.equal(mapHerdrState('unknown'),'paused');
});

test('herdr gates idle/working/blocked, refuses raw shell, strips ESC, and completes single-use reply-token round trip',async t=>{
  let status='working';
  const prompts=[];
  const fake=makeFakeHerdrServer(t,req=>{
    if(req.method==='ping')return {result:{type:'pong',version:'0.9.5',protocol:22}};
    if(req.method==='agent.list')return {result:{type:'agent_list',agents:[
      {pane_id:'w1:p1',name:'helper',agent:'claude',agent_status:status}
    ]}};
    if(req.method==='agent.get')return {result:{type:'agent_info',agent:{
      pane_id:'w1:p1',name:'helper',agent:status==='shell'?null:'claude',agent_status:status==='shell'?'unknown':status
    }}};
    if(req.method==='agent.prompt'){
      prompts.push(req.params);
      return {result:{type:'agent_prompted',agent:{pane_id:'w1:p1',agent:'claude',agent_status:'working'}}};
    }
    return {error:{code:'bad',message:'bad'}};
  });
  await fake.start();
  const replySock=process.platform==='win32'?'\\\\.\\pipe\\hb-reply-'+randomUUID():join(fake.dir,'reply.sock');
  const driver=new Herdr({socketPath:fake.sock,replyEndpoint:replySock,pollIntervalMs:50});
  const {socket,journal,calls}=mockPeer(t);
  const link=new Link(socket,[{id:'a',address:'w1:p1',name:'Helper'}],driver,journal);
  const running=link.start();

  // Wait for hello + reconcile + initial state stream
  await new Promise(r=>setTimeout(r,80));
  if(process.platform!=='win32')assert.equal(statSync(replySock).mode&0o777,0o600);

  // Send question while agent is working -> must NOT inject yet
  socket.emit('message',JSON.stringify({type:'room.ask',v:1,linkEpoch:9,agentId:'a',payload:{
    messageId:'q1',roomName:'ops',asker:'bob',text:'hi \x1b[201~escaped',
    answerRules:{version:1,text:'Safe \x9b201~ rule'},expiresAt:Date.now()+60000
  }}));
  await new Promise(r=>setTimeout(r,120));
  assert.equal(prompts.length,0,'must queue while working');

  // Switch to blocked -> still must NOT inject, and Hub receives agent.state=paused
  status='blocked';
  fake.emit('pane.agent_status_changed',{pane_id:'w1:p1',workspace_id:'w1',agent:'claude',agent_status:'blocked'});
  await new Promise(r=>setTimeout(r,120));
  assert.equal(prompts.length,0,'must wait while blocked');
  assert.ok(calls.some(c=>c.type==='agent.state'&&c.payload.state==='paused'));

  // Switch to idle -> delivers immediately with C0/C1/ESC stripped
  status='idle';
  fake.emit('pane.agent_status_changed',{pane_id:'w1:p1',workspace_id:'w1',agent:'claude',agent_status:'idle'});
  await new Promise(r=>setTimeout(r,150));
  assert.equal(prompts.length,1);
  assert.doesNotMatch(prompts[0].text,/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
  const token=/agendhub-bridge reply --token ([0-9a-f]{32})/.exec(prompts[0].text)?.[1];
  assert.ok(token,'single-use token present in prompt');

  // Wrong HERDR_PANE_ID is rejected
  await assert.rejects(sendReply({token,text:'hijack',paneId:'w1:p2',endpoint:replySock}),/pane_mismatch/);

  // Queue Q2 while agent is working on Q1 -> reply to Q1 must NOT deadlock!
  status='working';
  socket.emit('message',JSON.stringify({type:'room.ask',v:1,linkEpoch:9,agentId:'a',payload:{
    messageId:'q2',roomName:'ops',asker:'bob',text:'second question',expiresAt:Date.now()+60000
  }}));
  await new Promise(r=>setTimeout(r,80));
  assert.equal(prompts.length,1,'Q2 stays queued while agent is working');

  // Real CLI `agendhub-bridge reply --token <token>` reads stdin only and succeeds
  const cliEnv={...process.env,HOME:fake.dir,LOCALAPPDATA:fake.dir,AGENDHUB_REPLY_SOCKET:replySock,HERDR_PANE_ID:'w1:p1'};
  const cliOk=await runCli(['reply','--token',token],{
    input:'Final answer from herdr agent.',
    env:cliEnv
  });
  assert.equal(cliOk.status,0,cliOk.stderr);
  assert.match(cliOk.stdout,/Answer recorded\./);

  // Duplicate use of same token is rejected
  const cliDup=await runCli(['reply','--token',token],{
    input:'Duplicate answer',
    env:cliEnv
  });
  assert.equal(cliDup.status,1);

  // Passing answer on argv is rejected
  const cliArgv=await runCli(['reply','--token',token,'--text','leaked'],{
    input:'ignored',
    env:{...process.env,HOME:fake.dir,LOCALAPPDATA:fake.dir,AGENDHUB_REPLY_SOCKET:replySock}
  });
  assert.equal(cliArgv.status,1);

  await new Promise(r=>setTimeout(r,100));
  assert.deepEqual(calls.filter(c=>c.type==='room.answer').map(c=>[c.payload.messageId,c.payload.text]),
    [['q1','Final answer from herdr agent.']]);

  // Agent exits back to raw shell -> Q2 refuses immediately without pasting into shell
  status='shell';
  fake.emit('pane.exited',{pane_id:'w1:p1',workspace_id:'w1'});
  await new Promise(r=>setTimeout(r,120));
  assert.equal(prompts.length,1,'never pastes into raw shell');

  socket.close();
  await running;
  await link.drain();
});

test('herdr ambiguous write after agent.prompt is marked uncertain, never auto-retried, and late single-use reply still lands',async t=>{
  let promptAttempts=0,lastToken=null;
  const fake=makeFakeHerdrServer(t,(req,conn)=>{
    if(req.method==='ping')return {result:{type:'pong',version:'0.9.5',protocol:22}};
    if(req.method==='agent.list')return {result:{type:'agent_list',agents:[
      {pane_id:'w1:p1',name:'helper',agent:'claude',agent_status:'idle'}
    ]}};
    if(req.method==='agent.get')return {result:{type:'agent_info',agent:{
      pane_id:'w1:p1',name:'helper',agent:'claude',agent_status:'idle'
    }}};
    if(req.method==='agent.prompt'){
      promptAttempts++;
      lastToken=/agendhub-bridge reply --token ([0-9a-f]{32})/.exec(req.params.text)?.[1];
      // Drop connection after bytes were received -> ambiguous write!
      conn.destroy();
      return null;
    }
    return {error:{code:'bad',message:'bad'}};
  });
  await fake.start();
  const replySock=process.platform==='win32'?'\\\\.\\pipe\\hb-reply-'+randomUUID():join(fake.dir,'reply.sock');
  const driver=new Herdr({socketPath:fake.sock,replyEndpoint:replySock,pollIntervalMs:50});
  const {socket,journal,calls}=mockPeer(t);
  const link=new Link(socket,[{id:'a',address:'w1:p1',name:'Helper'}],driver,journal);
  const running=link.start();
  await new Promise(r=>setTimeout(r,60));

  const q={messageId:'q-ambig',roomName:'ops',asker:'bob',text:'did it land?',expiresAt:Date.now()+60000};
  await link.ask('a',q);
  await link.ask('a',q); // duplicate ask must NOT re-send
  assert.equal(promptAttempts,1,'never auto-retries after ambiguous write');
  assert.ok(lastToken);
  assert.equal(calls.filter(c=>c.type==='receipt'&&c.payload.stage==='uncertain').length,1);
  assert.equal(journal.pending('a')[0].stage,'uncertain');
  assert.equal(journal.pending('a')[0].mailbox,lastToken);

  // If the prompt actually landed, the agent can still submit its single-use reply once!
  const res=await sendReply({token:lastToken,text:'Landed safely',paneId:'w1:p1',endpoint:replySock});
  assert.deepEqual(res,{ok:true});
  await new Promise(r=>setTimeout(r,80));
  assert.deepEqual(calls.filter(c=>c.type==='room.answer').map(c=>c.payload.text),['Landed safely']);

  socket.close();
  await running;
  await link.drain();
});
