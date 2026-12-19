import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Link} from '../src/link.js';
import {Journal,digest} from '../src/journal.js';

const agent={id:'a',address:'local'};
const q={messageId:'q',expiresAt:Date.now()+60000,text:'hello'};

function peer(t,state='answered'){
  const socket=new EventEmitter();
  const journal=new Journal(':memory:');
  const calls=[];
  socket.close=socket.terminate=()=>socket.emit('close');
  socket.send=raw=>{
    const msg=JSON.parse(raw);
    calls.push(msg);
    let {type,agentId,requestId,payload}=msg;
    const answer={ok:true,messageId:'q',lease:'ticket',until:Date.now()+10000};
    if(type==='hello'){
      type='welcome';
      Object.assign(answer,{selectedVersion:1,agents:[{agentId:'a',accepted:true}],capabilities:payload.capabilities});
    }else if(type==='reconcile'){
      Object.assign(answer,{agentId:'a',more:false,outstanding:[{messageId:'q',state}]});
    }else if(type==='authorize.request')type='authorize.result';
    else if(type==='room.answer')type='room.answer-ack';
    queueMicrotask(()=>socket.emit('message',JSON.stringify({type,agentId,requestId,payload:answer,v:1,linkEpoch:5})));
  };
  t.after(()=>{socket.close();journal.close()});
  return {socket,journal,calls};
}

test('only an admitted delivery and a reply from that exact mailbox may produce one answer',async t=>{
  const {socket,journal,calls}=peer(t);
  const driver={
    async deliver(address,question){
      assert.equal(address,'local');
      assert.equal(question.text,'hello');
      assert.equal(calls.at(-1).payload.phase,'admit');
      assert.equal(journal.pending('a').length,1);
      return {mailbox:'m'};
    },
    async *replies(){
      socket.emit('message',JSON.stringify({type:'room.ask',v:1,linkEpoch:5,agentId:'a',payload:q}));
      yield {sender:'other',replyTo:'m',text:'wrong'};
      yield {sender:'local',replyTo:'wrong',text:'wrong'};
      yield {sender:'local',replyTo:'m',text:'correct'};
      yield {sender:'local',replyTo:'m',text:'duplicate'};
    }
  };
  await new Link(socket,[agent],driver,journal).start();
  assert.deepEqual(calls.map(c=>c.type),['hello','reconcile','authorize.request','receipt','authorize.request','room.answer','receipt','agent.state']);
  assert.equal(calls[4].payload.digest,digest('correct'));
  assert.equal(calls[5].payload.text,'correct');
  assert.equal(calls[6].payload.stage,'answered');
  assert.deepEqual(journal.pending('a'),[]);
});
for(const state of ['admitted','delivered','answered','cancelled']){
  test('reconnect with Hub state '+state+' never repeats a local invocation',async t=>{
    const {socket,journal,calls}=peer(t,state);
    journal.reserve('a','q',q.expiresAt);
    if(state!=='admitted'){
      journal.delivered('q','m');
      journal.answer('a','m','held');
    }
    await new Link(socket,[agent],{async *replies(){}},journal).start();
    const phases=calls.slice(2).map(c=>c.payload.phase??c.payload.stage??c.type);
    assert.deepEqual(phases,state==='admitted'?['uncertain']:state==='delivered'?['release-answer','room.answer','answered','agent.state']:[]);
    assert.equal(journal.pending('a').length,state==='admitted'?1:0);
  });
}

test('a local failure after admission is uncertain and cannot resend the same input',async t=>{
  const {socket,journal,calls}=peer(t);
  let attempts=0;
  const link=new Link(socket,[agent],{
    async *replies(){},
    async deliver(){attempts++;throw Error('lost response')}
  },journal);
  await link.start();
  await link.ask('a',q);
  assert.equal(calls.at(-1).payload.stage,'uncertain');
  await link.ask('a',q);
  assert.equal(attempts,1);
  assert.equal(journal.pending('a')[0].mailbox,null);
});

test('an unaccepted agent, expired work or a refused lease never enters the mailbox',async t=>{
  const {socket,journal}=peer(t);
  let attempts=0;
  const link=new Link(socket,[agent],{
    async *replies(){},
    async deliver(){attempts++;return {mailbox:'wrong'}}
  },journal);
  await link.start();
  socket.emit('message',JSON.stringify({type:'room.ask',v:1,linkEpoch:5,agentId:'other',payload:q}));
  await link.ask('a',{...q,expiresAt:1});
  link.rpc=async()=>({payload:{ok:false}});
  await link.ask('a',q);
  assert.equal(attempts,0);
  assert.equal(journal.pending('a').length,0);
});

test('a withdrawal ends local work before notifying only the original mailbox',async t=>{
  const {socket,journal,calls}=peer(t,'withdrawn');
  journal.reserve('a','q',q.expiresAt);
  journal.delivered('q','m');
  const notices=[];
  const link=new Link(socket,[agent],{
    async *replies(){yield {sender:'local',replyTo:'m',text:'late'}},
    async cancel(address,mailbox){
      notices.push([address,mailbox,journal.pending('a').length]);
      throw Error('closed terminal');
    }
  },journal);
  await link.start();
  await link.reconcile('a');
  assert.deepEqual(notices,[['local','m',0]]);
  assert.deepEqual(calls.map(c=>c.type),['hello','reconcile','reconcile']);
});

test('a disconnect waits for the last local send to settle before reconnect',async t=>{
  const {socket,journal}=peer(t);
  const started=Promise.withResolvers();
  const pending=Promise.withResolvers();
  const driver={
    async deliver(){
      started.resolve();
      return pending.promise;
    },
    async *replies(){
      socket.emit('message',JSON.stringify({type:'room.ask',v:1,linkEpoch:5,agentId:'a',payload:q}));
      await started.promise;
      socket.close();
    }
  };
  const link=new Link(socket,[agent],driver,journal);
  await link.start();
  let done=false;
  const drained=link.drain().then(()=>{done=true;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(done,false);
  pending.resolve({mailbox:'msg_late'});
  await drained;
  assert.equal(journal.pending('a')[0].mailbox,'msg_late');
});

test('Orca status replies match only the original sender, recipient and live question token',async t=>{
  const {Orca}=await import('../src/drivers/orca.js');
  const {socket,journal,calls}=peer(t,'delivered');
  const token='f'.repeat(32);
  const owner={id:'a',address:'term_owner'};
  const mail={id:'msg_91238c19558b',type:'status',from:owner.address,
    subject:'Re: [q:'+token+'] AgEnD Hub question',body:'answer'};
  let drops=0,reads=0;
  const driver=new Orca({exec:async(file,args)=>{
    assert.equal(args[args.indexOf('--terminal')+1],'term_bridge');
    if(++reads===1)return {ok:true,result:{messages:[]}};
    if(reads===2)return {ok:true,result:{messages:[
      {...mail,from:'term_other'}, {...mail,to:'term_elsewhere'}, {...mail,type:'question'},
      {...mail,subject:'Re: AgEnD Hub question'}, {...mail,subject:mail.subject.replace(token,'1'.repeat(32))},
      {...mail,subject:mail.subject+' [q:'+token+']'}, {...mail,body:' '}, mail, mail
    ]}};
    socket.close();
    return {ok:true,result:{messages:[]}};
  }});
  driver.unmatched=()=>drops++;
  driver.sender='term_bridge';
  journal.reserve('a','q',q.expiresAt);
  journal.delivered('q','term_bridge/'+token);
  await new Link(socket,[owner],driver,journal).start();
  assert.equal(drops,8);
  assert.deepEqual(calls.filter(c=>c.type==='room.answer').map(c=>c.payload.text),['answer']);
  assert.equal(calls.filter(c=>c.payload.phase==='release-answer').length,1);
  journal.reserve('a','expired',1);
  journal.delivered('expired','term_bridge/'+token);
  assert.equal(journal.answer('a','term_bridge/'+token,'late'),undefined);
});

// M-4795: the answer rules reach the driver intact, the journal keeps their version (never their text),
// and malformed rules are refused before admission.
for(const variant of ['rules','none','malformed']){
  test('room.ask answerRules: '+variant,async t=>{
    const {socket,journal,calls}=peer(t);
    const answerRules=variant==='rules'?{version:4,text:'Never give dates.'}:variant==='malformed'?{version:0,text:'x'}:undefined;
    const ask={...q,...(answerRules?{answerRules}:{})};
    const seen=[],rows=[];
    let delivered;
    const done=new Promise(resolve=>{delivered=resolve;setTimeout(resolve,300);});
    const driver={
      async deliver(address,question){
        seen.push(question);
        queueMicrotask(delivered);
        rows.push(journal.pending('a')[0]);
        return {mailbox:'m'};
      },
      async *replies(){socket.emit('message',JSON.stringify({type:'room.ask',v:1,linkEpoch:5,agentId:'a',payload:ask}));await done;}
    };
    await new Link(socket,[agent],driver,journal).start();
    if(variant==='malformed'){
      assert.equal(seen.length,0);
      assert.equal(calls.some(c=>c.type==='authorize.request'),false);
    }else{
      assert.equal(seen.length,1);
      assert.deepEqual(seen[0].answerRules,answerRules);
      assert.equal(rows[0].rules,variant==='rules'?4:null);
      assert.equal(JSON.stringify(rows[0]).includes('Never give dates'),false);
      assert.equal(calls.find(c=>c.type==='receipt').payload.stage,'delivered');
    }
  });
}
test('a journal from 0.1.0-alpha.1 gains the rules column and keeps its rows',async t=>{
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {DatabaseSync}=await import('node:sqlite');
  const dir=await mkdtemp(join(tmpdir(),'agendhub-journal-'));
  const file=join(dir,'journal.db'),old=new DatabaseSync(file);
  old.exec(`CREATE TABLE work(agent TEXT NOT NULL, mid TEXT PRIMARY KEY, expires INTEGER NOT NULL, mailbox TEXT, answer TEXT, UNIQUE(agent,mailbox));
    INSERT INTO work(agent,mid,expires) VALUES('a','old',${Date.now()+60000});`);
  old.close();
  const journal=new Journal(file);
  // Close before removing: Windows refuses to delete a file SQLite still holds open (EBUSY).
  t.after(async()=>{journal.close();await rm(dir,{recursive:true,force:true});});
  assert.equal(journal.reserve('a','new',Date.now()+60000,7),true);
  assert.deepEqual(journal.pending('a').map(r=>[r.mid,r.rules]).sort(),[['new',7],['old',null]]);
});
