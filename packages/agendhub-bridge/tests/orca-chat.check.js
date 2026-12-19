import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {chmodSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Orca,extractChatReply,isChatAddress} from '../src/drivers/orca.js';
import {ORCA_REPLAY_ONLY_CONTRACT_VERSION} from '../src/drivers/orca-rpc.js';
import {Link} from '../src/link.js';
import {Journal} from '../src/journal.js';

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
    queueMicrotask(()=>socket.emit('message',JSON.stringify({type,agentId,requestId,payload:answer,v:1,linkEpoch:7})));
  };
  t.after(()=>{socket.close();journal.close();});
  return {socket,journal,calls};
}

function makeFakeOrcaDaemon(t,handler){
  const dir=mkdtempSync(join(tmpdir(),'hb-orca-'));
  if(process.platform!=='win32')chmodSync(dir,0o700);
  const isWin=process.platform==='win32';
  const sock=isWin?'\\\\.\\pipe\\hb-orca-'+randomUUID():join(dir,'orca.sock');
  const runtimeId='rt-test-1';
  const authToken='tok-secret-local';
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
        assert.equal(req.authToken,authToken);
        const out=handler(req,conn);
        if(out===null)continue;
        if(out.keepalive)conn.write(JSON.stringify({_keepalive:true})+'\n');
        conn.write(JSON.stringify({id:req.id,_meta:{runtimeId},...out.frame})+'\n');
      }
    });
  });
  t.after(async()=>{
    await new Promise(r=>server.close(()=>r()));
    rmSync(dir,{recursive:true,force:true});
  });
  return {
    dir,sock,
    async start(){
      server.listen(sock);
      await once(server,'listening');
      if(!isWin)chmodSync(sock,0o600);
      writeFileSync(join(dir,'orca-runtime.json'),JSON.stringify({
        runtimeId,pid:process.pid,authToken,startedAt:Date.now(),
        transports:[{kind:isWin?'named-pipe':'unix',endpoint:sock}]
      }),{mode:0o600});
    }
  };
}

test('Orca chat address validation and reply extraction enforce kind=chat, source=chat, and post-user turn',()=>{
  assert.equal(isChatAddress('orca_session_id:sess-123'),true);
  assert.equal(isChatAddress('orca_session_id:bot-group-123'),false);
  assert.equal(isChatAddress('term_abc'),false);

  assert.equal(extractChatReply({
    kind:'chat',source:'chat',state:'done',
    entries:[
      {kind:'message',role:'user',text:'old question'},
      {kind:'message',role:'assistant',text:'old answer'},
      {kind:'message',role:'user',text:'new question'},
      {kind:'tool',name:'read_file',state:'done'},
      {kind:'message',role:'assistant',text:'new answer'}
    ]
  }),'new answer');

  // If latest turn has no assistant text yet, never leak old answer
  assert.equal(extractChatReply({
    kind:'chat',source:'chat',state:'done',
    entries:[
      {kind:'message',role:'user',text:'old'},
      {kind:'message',role:'assistant',text:'old answer'},
      {kind:'message',role:'user',text:'new question'},
      {kind:'tool',name:'read_file',state:'done'}
    ]
  }),null);

  // Never accept working state or transcript source
  assert.equal(extractChatReply({kind:'chat',source:'chat',state:'working',entries:[{kind:'message',role:'assistant',text:'partial'}]}),null);
  assert.equal(extractChatReply({kind:'terminal',source:'transcript',state:'done',entries:[{kind:'message',role:'assistant',text:'no'}]}),null);
});

test('Orca chat agent runs send->wait->read over local socket with zero argv, persisted requestId, and own-turn check',async t=>{
  const saved=process.env.ORCA_TERMINAL_HANDLE;
  delete process.env.ORCA_TERMINAL_HANDLE; // chat-only needs NO terminal handle!
  t.after(()=>{
    if(saved===undefined)delete process.env.ORCA_TERMINAL_HANDLE;
    else process.env.ORCA_TERMINAL_HANDLE=saved;
  });

  const rpcCalls=[];
  let waitCalls=0;
  let sendSeenInJournal=null;
  const {socket,journal,calls}=mockPeer(t);

  const daemon=makeFakeOrcaDaemon(t,req=>{
    rpcCalls.push(req);
    if(req.method==='status.get')return {frame:{ok:true,result:{graphStatus:'ready',appVersion:'1.4.315'}}};
    if(req.method==='agent.list')return {frame:{ok:true,result:{truncated:false,agents:[
      {orcaSessionId:'chat-42',kind:'chat',agent:'claude',state:'idle'},
      {orcaSessionId:'term-99',kind:'terminal',agent:'claude',state:'idle'},
      {orcaSessionId:'bot-group-1',kind:'chat',agent:'claude',state:'idle'}
    ]}}};
    if(req.method==='agent.send'){
      // requestId MUST already be persisted in SQLite BEFORE agent.send reaches Orca!
      sendSeenInJournal=journal.pending('a')[0];
      return {frame:{ok:true,result:{status:'accepted',receipt:{
        v:1,kind:'chat',orcaSessionId:'chat-42',requestId:req.orchestrationRequestId,delivery:'admitted_submitted'
      }}}};
    }
    if(req.method==='agent.wait'){
      waitCalls++;
      if(waitCalls===1){
        return {keepalive:true,frame:{ok:true,result:{requestId:req.params.requestId,status:'timed_out',stage:'turn_running',blockedOn:'permission'}}};
      }
      return {frame:{ok:true,result:{requestId:req.params.requestId,orcaSessionId:'chat-42',status:'done',turn:'own',outcome:'success'}}};
    }
    if(req.method==='agent.read'){
      return {frame:{ok:true,result:{
        orcaSessionId:'chat-42',kind:'chat',source:'chat',state:'done',limited:false,
        entries:[
          {kind:'message',role:'user',text:'question'},
          {kind:'message',role:'assistant',text:'Chat agent answer!'}
        ]
      }}};
    }
    return {frame:{ok:false,error:{code:'method_not_found',message:'nope'}}};
  });
  await daemon.start();

  // Fail loudly if execFile CLI is ever called for chat agents (nothing on argv!)
  const driver=new Orca({
    userDataDir:daemon.dir,
    chatWaitTimeoutMs:100,
    exec:()=>{throw Error('CLI must never be invoked for Orca chat agents');}
  });

  const [agent]=await driver.select(['ChatHelper=orca_session_id:chat-42']);
  assert.deepEqual(Object.keys(agent).sort(),['address','name','ref']);
  assert.equal(agent.address,'orca_session_id:chat-42');
  await assert.rejects(driver.select(['BadTerm=orca_session_id:term-99']),/selection/);
  await assert.rejects(driver.select(['BadGroup=orca_session_id:bot-group-1']),/selection/);

  await driver.ready([agent]);
  const link=new Link(socket,[{...agent,id:'a'}],driver,journal);
  const running=link.start();
  await new Promise(r=>setTimeout(r,40));

  socket.emit('message',JSON.stringify({type:'room.ask',v:1,linkEpoch:7,agentId:'a',payload:{
    messageId:'q1',roomName:'eng',asker:'owner',text:'What is status?',
    answerRules:{version:3,text:'Keep it brief. SECRET-RULE'},expiresAt:Date.now()+60000
  }}));
  await new Promise(r=>setTimeout(r,200));

  const sendReq=rpcCalls.find(r=>r.method==='agent.send');
  assert.ok(sendReq,'agent.send called over local socket');
  assert.ok(sendReq.orchestrationRequestId,'requestId carried in envelope');
  assert.equal(sendReq.orchestrationContractVersion,undefined,'fresh send omits replay-only contract');
  assert.ok(sendReq.params.text.startsWith('Answer rules from your owner (version 3).'));
  assert.equal(sendSeenInJournal?.mailbox,'chat/'+sendReq.orchestrationRequestId,'requestId persisted BEFORE send');
  assert.equal(sendSeenInJournal?.stage,'uncertain','persisted as uncertain before send completes');
  assert.ok(calls.some(c=>c.type==='agent.state'&&c.payload.state==='paused'),'blockedOn emits paused state');
  assert.deepEqual(calls.filter(c=>c.type==='room.answer').map(c=>c.payload.text),['Chat agent answer!']);

  socket.close();
  await running;
  await link.drain();
});

test('Orca chat rejects shared turns and never auto-retries uncertain writes; explicit replay uses replay-only contract',async t=>{
  let sendCount=0,readCount=0,replayReq=null;
  const driver=new Orca({
    chatWaitTimeoutMs:100,
    rpc:async(method,params,opts)=>{
      if(method==='status.get')return {graphStatus:'ready'};
      if(method==='agent.send'){
        sendCount++;
        if(opts?.orchestrationContractVersion===ORCA_REPLAY_ONLY_CONTRACT_VERSION){
          replayReq={params,opts};
          return {status:'accepted',receipt:{v:1,kind:'chat',orcaSessionId:'chat-7',requestId:opts.orchestrationRequestId,delivery:'admitted_submitted'}};
        }
        if(params.text.includes('trigger-uncertain')){
          throw Object.assign(Error('runtime_timeout'),{code:'runtime_timeout',written:true});
        }
        return {status:'accepted',receipt:{v:1,kind:'chat',orcaSessionId:'chat-7',requestId:opts.orchestrationRequestId,delivery:'admitted_submitted'}};
      }
      if(method==='agent.wait'){
        return {requestId:params.requestId,orcaSessionId:'chat-7',status:'done',turn:'shared',outcome:'success'};
      }
      if(method==='agent.read'){
        readCount++;
        // Return a valid reply so removing the turn!=='own' guard would publish AND trip readCount.
        return {orcaSessionId:'chat-7',kind:'chat',source:'chat',state:'done',entries:[
          {kind:'message',role:'user',text:'shared test'},
          {kind:'message',role:'assistant',text:'LEAKED SHARED TURN'}
        ]};
      }
      throw Error('unexpected '+method);
    }
  });

  const {socket,journal,calls}=mockPeer(t);
  await driver.ready([{id:'a',address:'orca_session_id:chat-7'}]);
  const link=new Link(socket,[{id:'a',address:'orca_session_id:chat-7',name:'Chat'}],driver,journal);
  const running=link.start();
  await new Promise(r=>setTimeout(r,30));

  // 1. Shared turn must NEVER call agent.read and NEVER publish
  await link.ask('a',{messageId:'q-shared',roomName:'r',asker:'u',text:'shared test',expiresAt:Date.now()+60000});
  await new Promise(r=>setTimeout(r,80));
  assert.equal(readCount,0,'shared turn must never call agent.read');
  assert.equal(calls.filter(c=>c.type==='room.answer').length,0,'shared turn never published');

  // 2. Uncertain write after timeout: persisted requestId, receipt(uncertain), ZERO auto-retry
  const before=sendCount;
  const qUnc={messageId:'q-unc',roomName:'r',asker:'u',text:'trigger-uncertain',expiresAt:Date.now()+60000};
  await link.ask('a',qUnc);
  await link.ask('a',qUnc); // duplicate must NOT resend
  assert.equal(sendCount-before,1,'uncertain path never auto-retries');
  assert.equal(calls.filter(c=>c.type==='receipt'&&c.payload.stage==='uncertain'&&c.payload.messageId==='q-unc').length,1);
  const row=journal.pending('a').find(r=>r.mid==='q-unc');
  assert.ok(row?.mailbox?.startsWith('chat/'));
  assert.equal(row.stage,'uncertain');

  // 3. Explicit replay uses Orca's replay-only option (contract version 2) with the persisted requestId
  const reqId=row.mailbox.slice(5);
  const replayed=await driver.replayChatSend('orca_session_id:chat-7',reqId,qUnc);
  assert.equal(replayed.status,'accepted');
  assert.equal(replayReq.opts.orchestrationRequestId,reqId);
  assert.equal(replayReq.opts.orchestrationContractVersion,2);

  socket.close();
  await running;
  await link.drain();
});

test('Orca chat reconcile resumes agent.wait for delivered rows without resending, and keeps uncertain rows uncertain',async t=>{
  let sends=0,waits=0;
  const driver=new Orca({
    chatWaitTimeoutMs:100,
    rpc:async(method,params)=>{
      if(method==='status.get')return {graphStatus:'ready'};
      if(method==='agent.send'){sends++;throw Error('must never resend on reconcile');}
      if(method==='agent.wait'){
        waits++;
        return {requestId:params.requestId,orcaSessionId:'chat-9',status:'done',turn:'own',outcome:'success'};
      }
      if(method==='agent.read'){
        return {orcaSessionId:'chat-9',kind:'chat',source:'chat',state:'done',entries:[
          {kind:'message',role:'user',text:'q'},
          {kind:'message',role:'assistant',text:'Resumed reply'}
        ]};
      }
      throw Error('unexpected '+method);
    }
  });
  const {socket,journal,calls}=mockPeer(t,'admitted');
  journal.reserve('a','q-deliv',Date.now()+60000);
  journal.delivered('q-deliv','chat/req-deliv');
  journal.reserve('a','q-unc',Date.now()+60000);
  journal.attempt('q-unc','chat/req-unc');

  await driver.ready([{id:'a',address:'orca_session_id:chat-9'}]);
  const link=new Link(socket,[{id:'a',address:'orca_session_id:chat-9',name:'Chat'}],driver,journal);
  const running=link.start();
  await new Promise(r=>setTimeout(r,120));

  assert.equal(sends,0,'reconcile never resends agent.send');
  assert.equal(waits,1,'reconcile resumes agent.wait only for delivered row');
  assert.ok(calls.some(c=>c.type==='receipt'&&c.payload.messageId==='q-unc'&&c.payload.stage==='uncertain'));
  assert.ok(calls.some(c=>c.type==='receipt'&&c.payload.messageId==='q-deliv'&&c.payload.stage==='delivered'));
  assert.deepEqual(calls.filter(c=>c.type==='room.answer').map(c=>[c.payload.messageId,c.payload.text]),
    [['q-deliv','Resumed reply']]);

  socket.close();
  await running;
  await link.drain();
});
