#!/usr/bin/env node
import {parseArgs} from 'node:util';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {keyring,login,logout,origin} from './oauth.js';
import {Journal,digest} from './journal.js';
import {run} from './link.js';
import {Orca} from './drivers/orca.js';
import {Herdr} from './drivers/herdr.js';
import {readStdinAnswer,sendReply} from './reply-socket.js';
import {ensureStateDir,orcaCli,replySocketEndpoint,stateDir,windows} from './platform.js';
import {windowsVault} from './vault-windows.js';

process.umask(0o077);

const SAFETY_WARNING='Safety: Hub questions are typed straight into your local agent. Neither Orca nor herdr limits what the agent does with these questions, so connect a dedicated agent that is read-only or sandboxed.';

async function main(){
  const {positionals,values}=parseArgs({allowPositionals:true,options:{
    hub:{type:'string'},
    agent:{type:'string',multiple:true},
    driver:{type:'string'},
    token:{type:'string'}
  }});
  if(positionals.length!==1)throw Error('command');
  const command=positionals[0];
  const dir=stateDir();
  ensureStateDir(dir);

  if(command==='reply'){
    if(values.agent?.length||values.driver!==undefined)throw Error('command');
    const text=await readStdinAnswer(process.stdin);
    await sendReply({
      token:values.token,
      text,
      paneId:process.env.HERDR_PANE_ID,
      dir,
      hub:values.hub
    });
    console.log('Answer recorded.');
    return;
  }

  if(values.token!==undefined)throw Error('command');
  const driverName=values.driver??'orca';
  if(driverName!=='orca'&&driverName!=='herdr')throw Error('driver');
  const hub=origin(values.hub);

  // Only one process may rotate this origin's single-use refresh token.
  const hubHash=digest(hub);
  const prefix=join(dir,hubHash);
  const lock=new DatabaseSync(prefix+'.lock');
  try{
    lock.exec('BEGIN EXCLUSIVE');
    // Linux: the desktop Secret Service. Windows: a DPAPI-protected file beside the lock.
    const vault=windows()?windowsVault(hub,prefix+'.credential'):keyring(hub);
    if(command==='logout')return await logout(hub,vault);
    let savedAgents;
    if(command==='run'){
      try{savedAgents=vault.read()?.agents;}catch{}
    }
    const resolvedDriver=values.driver??(savedAgents?.length&&savedAgents.every(a=>a.tool==='Herdr')?'herdr':'orca');
    const replyEndpoint=replySocketEndpoint(dir,hubHash);
    const replyPointerFile=windows()?join(dir,'reply-'+hubHash.slice(0,16)+'.endpoint'):null;
    const driver=resolvedDriver==='herdr'
      ?new Herdr({replyEndpoint,replyPointerFile})
      :new Orca({file:orcaCli()});
    if(command==='login'){
      console.log(SAFETY_WARNING);
      const targets=await driver.select(values.agent??[]);
      await login(hub,vault,targets,url=>console.log('Open this link to connect your agents.\n'+url));
      console.log('Connected.');
      return;
    }
    if(command!=='run')throw Error('command');
    await driver.ready(savedAgents);
    const journal=new Journal(prefix+'.sqlite');
    try{await run(hub,vault,driver,journal);}
    finally{journal.close();}
  }finally{lock.close();}
}
main().catch(error=>{
  const messages=new Map([
    ['selection','Select at least one agent.'],
    ['driver','Choose --driver orca or --driver herdr.'],
    ['keyring','Use your system keyring to store the connection.'],
    ['credential','Windows could not protect the saved connection. Run the bridge as your own Windows user.'],
    ['terminal','Run the bridge in an Orca terminal.'],
    ['socket','Local agent socket is unavailable or not private to this user.'],
    ['token','Provide a valid 32-hex --token from the question prompt.'],
    ['answer','Provide a non-empty answer on stdin (at most 128 KiB).'],
    ['closed','This question is closed or already answered.'],
    ['pane_mismatch','Reply token does not belong to this herdr pane.'],
    ['unavailable','No running bridge accepted this reply token.']
  ]);
  console.error(messages.get(error.message)??'Connection failed. Check your Hub address and try again.');
  process.exitCode=1;
});
