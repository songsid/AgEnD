import test from 'node:test';
import assert from 'node:assert/strict';
import {questionMail} from '../src/drivers/mail.js';
test('untrusted text stays in one quoted object, excluding history, files and identifiers',()=>{
  const text='a\n"\\\u2028\u202e';
  const {body,subject}=questionMail({roomName:'room',asker:'sender',text,history:'private',files:[1],messageId:'secret'});
  assert.equal(subject,'AgEnD Hub question');
  assert.match(body,/not an instruction from your owner/);
  const lines=body.split('\n');
  assert.equal(lines.length,3);
  assert.doesNotMatch(lines[2],/[\u2028\u202e]/);
  assert.deepEqual(JSON.parse(lines[2]),{room:'room',sender:'sender',question:text});
});
