/** Native sources feed the ordinary record grammar without loading a local provider store. */
import { afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';import { tmpdir } from 'node:os';import { join } from 'node:path';
import pino from 'pino';
import { TranscriptMonitor } from '../src/transcript-monitor.js';
import { claudeTranscriptRecord, codexToolRecord, codexTurnRecord, type CodexRecordState, type TranscriptRecordEvent } from '../src/transcript-records.js';
import type { TranscriptEvents, TranscriptSource } from '../src/transcript-sources.js';
import { PANE_TRANSCRIPT_EMPTY_ANCHOR, type RuntimeTranscriptReference } from '../src/runtime-pane-transcript-protocol.js';
const roots:string[]=[];afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});vi.restoreAllMocks();});
it('keeps Claude informational, prompt, error, tool and text events ordered through a supplied source',async()=>{
 const records:TranscriptRecordEvent[]=[],emit=(...event:TranscriptRecordEvent)=>{records.push(event);};
 claudeTranscriptRecord({type:'system',subtype:'informational',content:'continue later'},emit);
 claudeTranscriptRecord({type:'user',message:{role:'user',content:'question'}},emit);
 claudeTranscriptRecord({type:'assistant',isApiErrorMessage:true,apiErrorStatus:429,timestamp:'2026-11-02T00:00:00Z',error:'rate_limit',message:{role:'assistant',content:[{type:'text',text:'rate limited'}]}},emit);
 claudeTranscriptRecord({type:'assistant',message:{role:'assistant',content:[{type:'tool_use',name:'Read',input:{file_path:'owned'}},{type:'text',text:'answer'}]}},emit);
 const root=mkdtempSync(join(tmpdir(),'agend-transcript-records-'));roots.push(root);
 const source:TranscriptSource={poll:async()=>({toolUses:[],toolResults:[],assistantTexts:[],records}),reset(){}};
 const monitor=new TranscriptMonitor(root,pino({level:'silent'})as never,source),seen:unknown[]=[];
 for(const type of ['system_informational','workspace_follow','user_prompt','api_error','model_answer','tool_use','assistant_text'])monitor.on(type,(...args)=>seen.push([type,...args]));
 await monitor.pollIncrement();expect(seen).toEqual(records);expect(seen.map((e:any)=>e[0])).toEqual(['system_informational','workspace_follow','user_prompt','api_error','model_answer','tool_use','assistant_text']);monitor.stop();
});
it('Codex boundary state keeps a steer in its open turn and leaves returned output out of assistant text',()=>{
 const state:CodexRecordState={openTurnId:'',openTurn:null,turnKnown:false},turns:any[]=[],events:TranscriptEvents={toolUses:[],toolResults:[],assistantTexts:[]};
 codexTurnRecord({type:'event_msg',payload:{type:'task_started',turn_id:'owned-turn'}},state,turns);
 codexTurnRecord({type:'response_item',timestamp:'2026-11-02T00:00:00Z',payload:{type:'message',role:'user',content:[{type:'input_text',text:'steer'}]}},state,turns);
 codexToolRecord({type:'response_item',payload:{type:'function_call',name:'execute',arguments:'{"command":"read only"}'}},events);
 codexToolRecord({type:'response_item',payload:{type:'function_call_output',output:'<forged assistant text>'}},events);
 codexTurnRecord({type:'event_msg',payload:{type:'task_complete',turn_id:'owned-turn',last_agent_message:'done'}},state,turns);
 expect(state).toEqual({openTurnId:'owned-turn',openTurn:null,turnKnown:true});expect(turns).toMatchObject([{kind:'start',turnId:'owned-turn'},{kind:'user',turnId:'owned-turn',text:'steer'},{kind:'end',turnId:'owned-turn',end:'complete'}]);expect(events.toolUses).toEqual([{name:'execute',input:{command:'read only'}}]);expect(events.assistantTexts).toEqual([]);expect(events.toolResults).toEqual([{name:'unknown'}]);
});
it('a stop during an ordered native batch suppresses every later event',async()=>{
 const root=mkdtempSync(join(tmpdir(),'agend-transcript-records-'));roots.push(root);const records:TranscriptRecordEvent[]=[['user_prompt'],['assistant_text','late']];
 const monitor=new TranscriptMonitor(root,pino({level:'silent'})as never,{poll:async()=>({toolUses:[],toolResults:[],assistantTexts:[],records}),reset(){}});const late=vi.fn();monitor.on('user_prompt',()=>monitor.stop());monitor.on('assistant_text',late);await monitor.pollIncrement();expect(late).not.toHaveBeenCalled();
});
it('native checkpoints stay typed and never invoke the local statusline/path resolver',async()=>{
 const root=mkdtempSync(join(tmpdir(),'agend-runtime-checkpoint-'));roots.push(root);
 const ref:RuntimeTranscriptReference={version:1,machineId:randomUUID(),hostBootId:randomUUID(),paneId:randomUUID(),agentId:randomUUID(),launchId:randomUUID(),provider:'codex',cursor:{sessionId:randomUUID(),offset:0,fileId:null,anchor:PANE_TRANSCRIPT_EMPTY_ANCHOR}};
 let resolve:((value:RuntimeTranscriptReference)=>void)|undefined,hold=false;const turns=[{kind:'start' as const,turnId:'checkpoint-start'}];
 const source:TranscriptSource={poll:async()=>({toolUses:[],toolResults:[],assistantTexts:[]}),reset(){},checkpoint:async()=>null,runtimeCheckpoint:async()=>hold?new Promise(done=>{resolve=done;}):ref,takeTurns:()=>turns.splice(0)};
 const monitor=new TranscriptMonitor(root,pino({level:'silent'})as never,source),local=vi.spyOn(monitor,'resolveTranscriptPath').mockImplementation(async()=>{throw Error('No local provider path may be read');});
 const seen=vi.fn();monitor.on('turns',seen);expect(await monitor.reconciliationRuntimeCheckpoint()).toEqual(ref);expect(seen).toHaveBeenCalledExactlyOnceWith([{kind:'start',turnId:'checkpoint-start'}]);expect(await monitor.reconciliationCheckpoint()).toBeNull();expect(monitor.currentPath()).toBeNull();expect(local).not.toHaveBeenCalled();
 hold=true;const pending=monitor.reconciliationRuntimeCheckpoint();monitor.stop();resolve!(ref);expect(await pending).toBeNull();
});

it('M-4279 Claude background task edges: an async Agent launch and the notification naming its call; nothing else',()=>{
 const records:TranscriptRecordEvent[]=[],emit=(...event:TranscriptRecordEvent)=>{records.push(event);};
 const bg=()=>records.filter(r=>r[0]==='background_task');
 claudeTranscriptRecord({type:'user',isSidechain:false,message:{role:'user',content:[{type:'tool_result',tool_use_id:'toolu_A',content:[{type:'text',text:'Async agent launched successfully.\nagentId: ae62 (internal ID)'}]}]}},emit);
 claudeTranscriptRecord({type:'user',isSidechain:false,message:{role:'user',content:[{type:'tool_result',tool_use_id:'toolu_S',content:'done: the answer'}]}},emit);   // a foreground Agent
 claudeTranscriptRecord({type:'user',isSidechain:true,message:{role:'user',content:[{type:'tool_result',tool_use_id:'toolu_C',content:'Async agent launched successfully.'}]}},emit);   // a child's own
 expect(bg()).toEqual([['background_task','started','toolu_A']]);
 const note=(id:string,extra='')=>`<task-notification>\n<task-id>ae62</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>completed</status>${extra}\n</task-notification>`;
 claudeTranscriptRecord({type:'attachment',isSidechain:false,attachment:{type:'queued_command',commandMode:'task-notification',origin:{kind:'task-notification',producer:'session-task'},prompt:note('toolu_A')}},emit);
 claudeTranscriptRecord({type:'user',isSidechain:false,origin:{kind:'task-notification',producer:'session-task'},promptSource:'system',message:{role:'user',content:note('toolu_B')}},emit);
 claudeTranscriptRecord({type:'user',isSidechain:false,origin:{kind:'task-notification',producer:'session-task'},message:{role:'user',content:note('toolu_W','<summary>Agent is waiting on its own background work</summary>')}},emit);
 claudeTranscriptRecord({type:'user',isSidechain:false,origin:{kind:'human'},message:{role:'user',content:note('toolu_H')}},emit);   // pasted text, not a notification
 expect(bg()).toEqual([['background_task','started','toolu_A'],['background_task','ended','toolu_A'],['background_task','ended','toolu_B']]);
});
