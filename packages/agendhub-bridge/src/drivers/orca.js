import {invoke} from './command.js';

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
    if(!process.env.ORCA_TERMINAL_HANDLE?.trim())throw Error('terminal');
    const {runtime}=await this.command(['status']);
    if(runtime?.state!=='ready'||runtime.reachable!==true)throw Error('runtime');
  }
  async list(){
    await this.ready();
    const {agents,truncated}=await this.command(['agent','list']);
    if(!Array.isArray(agents)||truncated!==false)throw Error('selection');
    return agents;
  }
}
