import test from 'node:test';
import assert from 'node:assert/strict';
import {Orca} from '../src/drivers/orca.js';

test('requires a dedicated sender and a reachable runtime even on CLI success',async t=>{
  const saved=process.env.ORCA_TERMINAL_HANDLE;
  t.after(()=>{
    if(saved===undefined)delete process.env.ORCA_TERMINAL_HANDLE;
    else process.env.ORCA_TERMINAL_HANDLE=saved;
  });
  let runtime={state:'not_running',reachable:false},truncated=false;
  const calls=[];
  const driver=new Orca({exec:async(file,args)=>{
    calls.push(args);
    return {ok:true,result:args[0]==='status'?{runtime}:{agents:[],truncated}};
  }});
  delete process.env.ORCA_TERMINAL_HANDLE;
  await assert.rejects(driver.ready(),/terminal/);
  assert.equal(calls.length,0);
  process.env.ORCA_TERMINAL_HANDLE='bridge';
  await assert.rejects(driver.ready(),/runtime/);
  runtime={state:'ready',reachable:true};
  assert.deepEqual(await driver.list(),[]);
  assert.deepEqual(calls.at(-1),['agent','list','--json']);
  truncated=true;
  await assert.rejects(driver.list(),/selection/);
});
