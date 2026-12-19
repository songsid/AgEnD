import {homedir} from 'node:os';
import {posix,win32} from 'node:path';
import {lstatSync,mkdirSync} from 'node:fs';

export const windows=(platform=process.platform)=>platform==='win32';

// State (the lock, the journal and, on Windows, the protected credential). Linux: ~/.agendhub-bridge, 0700 and
// owned by this user. Windows: %LOCALAPPDATA%\agendhub-bridge, inside the user's own profile, whose ACL already
// limits it to this user; never a link or junction.
export function stateDir({platform=process.platform,env=process.env,home=homedir()}={}){
  if(!windows(platform))return posix.join(home,'.agendhub-bridge');
  if(!env.LOCALAPPDATA||!win32.isAbsolute(env.LOCALAPPDATA))throw Error('directory');
  return win32.join(env.LOCALAPPDATA,'agendhub-bridge');
}
export function ensureStateDir(dir,{platform=process.platform}={}){
  mkdirSync(dir,{mode:0o700,recursive:true});
  const stat=lstatSync(dir);
  if(windows(platform)){
    if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('directory');
    return;
  }
  if(!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o077))throw Error('directory');
}

// The Orca CLI. Linux: orca-ide. Windows: the native orca.exe, because orca.cmd refuses orchestration send and
// reply (cmd.exe cannot pass a message body safely), or the executable Orca exported for this session when it is
// an .exe. Never a .cmd or .bat: those need a shell.
export function orcaCli({platform=process.platform,env=process.env}={}){
  if(!windows(platform))return 'orca-ide';
  const given=env.ORCA_CLI_COMMAND?.trim();
  return given&&/\.exe$/i.test(given)?given:'orca.exe';
}
