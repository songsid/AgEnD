import {homedir} from 'node:os';
import {dirname,posix,win32} from 'node:path';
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

// Orca's local userData directory, where orca-runtime.json publishes its local RPC socket and token.
export function orcaUserDataDir({platform=process.platform,env=process.env,home=homedir()}={}){
  if(env.ORCA_USER_DATA_PATH?.trim())return env.ORCA_USER_DATA_PATH.trim();
  if(platform==='darwin')return posix.join(home,'Library','Application Support','orca');
  if(windows(platform)){
    if(!env.APPDATA||!win32.isAbsolute(env.APPDATA))throw Error('runtime');
    return win32.join(env.APPDATA,'orca');
  }
  return posix.join(env.XDG_CONFIG_HOME||posix.join(home,'.config'),'orca');
}

// Herdr's local IPC socket path (HERDR_SOCKET_PATH -> HERDR_SESSION -> default config dir).
export function herdrSocketPath({platform=process.platform,env=process.env,home=homedir()}={}){
  if(env.HERDR_SOCKET_PATH?.trim())return env.HERDR_SOCKET_PATH.trim();
  const pathMod=windows(platform)?win32:posix;
  let base;
  if(env.HERDR_CONFIG_PATH?.trim()){
    base=dirname(env.HERDR_CONFIG_PATH.trim());
  }else if(windows(platform)){
    if(!env.APPDATA||!win32.isAbsolute(env.APPDATA))throw Error('socket');
    base=win32.join(env.APPDATA,'herdr');
  }else if(platform==='darwin'){
    base=posix.join(home,'Library','Application Support','herdr');
  }else{
    base=posix.join(env.XDG_CONFIG_HOME||posix.join(home,'.config'),'herdr');
  }
  const session=env.HERDR_SESSION?.trim();
  if(session){
    if(!/^[A-Za-z0-9._-]{1,64}$/.test(session)||session==='.'||session==='..')throw Error('socket');
    return pathMod.join(base,'sessions',session,'herdr.sock');
  }
  return pathMod.join(base,'herdr.sock');
}

// Bridge-owned local reply socket for drivers without a native mailbox (e.g. herdr).
export function replySocketEndpoint(dir,hubHash,{platform=process.platform,env=process.env}={}){
  if(env.AGENDHUB_REPLY_SOCKET?.trim())return env.AGENDHUB_REPLY_SOCKET.trim();
  const short=String(hubHash).slice(0,16);
  if(windows(platform))return '\\\\.\\pipe\\agendhub-bridge-reply-'+short;
  return posix.join(dir,'reply-'+short+'.sock');
}

// On POSIX, require a Unix socket owned by this user with no group/other permissions (0o600).
export function assertPrivateSocket(socketPath,{platform=process.platform,uid=process.getuid?.()}={}){
  if(windows(platform))return;
  const stat=lstatSync(socketPath);
  if(!stat.isSocket()||stat.isSymbolicLink()||stat.uid!==uid||(stat.mode&0o077))throw Error('socket');
}

// On POSIX, require a private directory owned by this user with 0o700 permissions (no group/other bits).
export function assertPrivateDir(dir,{platform=process.platform,uid=process.getuid?.()}={}){
  if(windows(platform))return;
  const stat=lstatSync(dir);
  if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==uid||(stat.mode&0o077))throw Error('socket');
}
