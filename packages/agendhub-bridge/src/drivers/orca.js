import {randomUUID,randomBytes} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {questionMail} from './mail.js';
import {invoke} from './command.js';

const terminal=/^term_[A-Za-z0-9_-]{1,128}$/;

export class Orca {
  constructor({file='orca-ide',exec=invoke}={}){
    this.file=file;
    this.exec=exec;
  }
  async command(args,options){
    const response=await this.exec(this.file,[...args,'--json'],options);
    if(response?.ok!==true||!response.result)throw Error('command');
    return response.result;
  }
  async ready(){
    // The CLI can exit successfully with a stopped runtime. A bridge must
    // run inside its own terminal, never by impersonating another handle.
    this.sender=process.env.ORCA_TERMINAL_HANDLE;
    if(!terminal.test(this.sender))throw Error('terminal');
    const {runtime}=await this.command(['status']);
    if(runtime?.state!=='ready'||runtime.reachable!==true)throw Error('runtime');
  }
  async list(){
    await this.ready();
    const {agents,truncated}=await this.command(['agent','list']);
    if(!Array.isArray(agents)||truncated!==false)throw Error('selection');
    return agents;
  }

  async select(choices){
    if(!choices.length||choices.length>16)throw Error('selection');
    await this.ready();
    const {terminals}=await this.command(['terminal','list']);
    const selected=new Set();
    return choices.map(choice=>{
      // The owner's explicit alias is the only local label sent to the Hub.
      // Terminal previews, titles and worktree paths can contain private data.
      const [name,address,...extra]=choice.split('=');
      if(extra.length||!name||name.length>80||name.trim()!==name||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)||
        !terminal.test(address)||address===this.sender||selected.has(address)||
        !terminals?.some(t=>t.handle===address&&t.verdict==='live'))throw Error('selection');
      selected.add(address);
      return {name,address,ref:randomUUID()};
    });
  }

  async deliver(address,question,signal){
    if(!terminal.test(address)||!this.sender||address===this.sender)throw Error('selection');
    const {subject,body}=questionMail(question);
    // Orca 1.4.313 echoes the subject but supplies no parent message id.
    // Persist the original receiving handle too, across bridge restarts.
    const token=randomBytes(16).toString('hex');
    const dir=await mkdtemp(join(tmpdir(),'agendhub-mail-'));
    try{
      const file=join(dir,'question');
      await writeFile(file,body,{mode:0o600,flag:'wx',signal});
      const result=await this.command(['orchestration','send','--type','question',
        '--from',this.sender,'--to',address,'--subject','[q:'+token+'] '+subject,'--body-file',file],{signal});
      if(typeof result.messageId!=='string'||!/^msg_[A-Za-z0-9_-]{1,128}$/.test(result.messageId))throw Error('uncertain');
      return {mailbox:this.sender+'/'+token,deferred:result.warnings?.some(w=>/^Queued\./.test(w))===true};
    }finally{
      await rm(dir,{recursive:true,force:true});
    }
  }

  async check(signal){
    if(!this.sender)throw Error('terminal');
    const result=await this.command(['orchestration','check','--terminal',this.sender,
      '--wait','--timeout-ms','25000'],{signal,timeout:35000});
    if(!Array.isArray(result.messages))throw Error('mailbox');
    return result.messages;
  }

  unmatched(){
    // No handles, identifiers, subject or message data in diagnostics.
    console.warn('orca.unmatched_reply');
  }

  async *replies(signal){
    while(!signal.aborted){
      for(const mail of await this.check(signal)){
        if(signal.aborted)return;
        // check --terminal scopes the recipient and normally omits "to".
        const match=typeof mail?.subject==='string'&&
          /^Re: \[q:([a-f0-9]{32})\] AgEnD Hub question$/.exec(mail.subject);
        if(!match||mail.type!=='status'||typeof mail.from!=='string'||!terminal.test(mail.from)||
           ('to' in mail&&mail.to!==this.sender)||typeof mail.body!=='string'||
           !mail.body.trim()||Buffer.byteLength(mail.body)>131072){
          this.unmatched();
          continue;
        }
        yield {sender:mail.from,replyTo:this.sender+'/'+match[1],text:mail.body};
      }
    }
  }
}
