#!/usr/bin/env node
import {parseArgs} from 'node:util';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {keyring,login,logout,origin} from './oauth.js';
import {Journal,digest} from './journal.js';
import {run} from './link.js';
import {Orca} from './drivers/orca.js';
import {ensureStateDir,orcaCli,stateDir,windows} from './platform.js';
import {windowsVault} from './vault-windows.js';

process.umask(0o077);
async function main(){
  const {positionals,values}=parseArgs({allowPositionals:true,options:{
    hub:{type:'string'},agent:{type:'string',multiple:true}
  }});
  if(positionals.length!==1)throw Error('command');
  const hub=origin(values.hub);
  const dir=stateDir();
  ensureStateDir(dir);

  // Only one process may rotate this origin's single-use refresh token.
  const prefix=join(dir,digest(hub));
  const lock=new DatabaseSync(prefix+'.lock');
  try{
    lock.exec('BEGIN EXCLUSIVE');
    // Linux: the desktop Secret Service. Windows: a DPAPI-protected file beside the lock.
    const vault=windows()?windowsVault(hub,prefix+'.credential'):keyring(hub);
    if(positionals[0]==='logout')return await logout(hub,vault);
    const driver=new Orca({file:orcaCli()});
    if(positionals[0]==='login'){
      const targets=await driver.select(values.agent??[]);
      await login(hub,vault,targets,url=>console.log('Open this link to connect your agents.\n'+url));
      console.log('Connected.');
      return;
    }
    if(positionals[0]!=='run')throw Error('command');
    await driver.ready();
    const journal=new Journal(prefix+'.sqlite');
    try{await run(hub,vault,driver,journal);}
    finally{journal.close();}
  }finally{lock.close();}
}
main().catch(error=>{
  const messages=new Map([
    ['selection','Select at least one agent.'],
    ['keyring','Use your system keyring to store the connection.'],
    ['credential','Windows could not protect the saved connection. Run the bridge as your own Windows user.'],
    ['terminal','Run the bridge in an Orca terminal.']
  ]);
  console.error(messages.get(error.message)??'Connection failed. Check your Hub address and try again.');
  process.exitCode=1;
});
