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
