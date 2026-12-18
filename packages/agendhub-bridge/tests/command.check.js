import {invoke} from '../src/drivers/command.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';

test('mail data is supplied only on stdin and malformed output never leaks',async()=>{
  const script='console.log(JSON.stringify({args:process.argv.slice(1),input:require("fs").readFileSync(0,"utf8")}))';
  const data='private content\n\"';
  assert.deepEqual(await invoke(process.execPath,['-e',script,'--','literal','a b'],{body:data}),{args:['literal','a b'],input:data});
  await assert.rejects(invoke(process.execPath,['-e','console.log("private content")']),{message:'json'});
  await assert.rejects(invoke(process.execPath,['-e','console.error("private content");process.exit(9)']),{message:'command'});
});

test('only Orca keepalive lines may precede the JSON result',async()=>{
  const read=lines=>invoke(process.execPath,['-e','console.log('+JSON.stringify(lines.map(line=>JSON.stringify(line)).join('\n'))+')']);
  const beat={_keepalive:true,_heartbeat:true,elapsedMs:15005,deadlineMs:25000};
  const result={ok:true,result:{messages:[]}};
  assert.deepEqual(await read([beat,result]),result);
  await assert.rejects(read([beat]),/json/);
  await assert.rejects(read([result,result]),/json/);
});

test('pretty Orca runtime and terminal results survive compact heartbeat prefixes',async()=>{
  const read=out=>invoke(process.execPath,['-e','process.stdout.write('+JSON.stringify(out)+')']);
  const status={id:'local-status',ok:true,result:{runtime:{state:'ready',reachable:true}}};
  const list={ok:true,result:{terminals:[{handle:'term_agent',verdict:'live'}]}};
  const beat='{"_keepalive":true,"_heartbeat":true}\r\n';
  for(const data of [status,list]){
    const out=JSON.stringify(data,null,2)+'\n';
    assert.deepEqual(await read(out),data);
    assert.deepEqual(await read(beat+beat+out),data);
    await assert.rejects(read(beat+out+out),/json/);
  }
});

// Sanitized Linux CLI captures. Preserve Orca's whitespace and nesting.
for(const name of ['status','agent-list','terminal-list']){
  test('Orca 1.4.313 pretty JSON fixture: '+name,async()=>{
    const {readFileSync}=await import('node:fs');
    const {fileURLToPath}=await import('node:url');
    const path=fileURLToPath(new URL('./fixtures/orca-1.4.313-'+name+'.json',import.meta.url));
    const out=await invoke(process.execPath,['-e','process.stdout.write(require("node:fs").readFileSync(process.argv[1]))',path]);
    assert.deepEqual(out,JSON.parse(readFileSync(path,'utf8')));
    assert.equal(out.ok,true);
    if(name==='status')assert.equal(out.result.runtime.state,'ready');
    else assert.ok(out.result[name==='agent-list'?'agents':'terminals'].length);
  });
}
