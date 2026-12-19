import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,rmSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ensureStateDir,orcaCli,stateDir} from '../src/platform.js';
import {SCRIPT,windowsVault} from '../src/vault-windows.js';

const HUB='https://hub.example.org';
const SECRET={client_id:'c',refresh_token:'never-in-plain-text',agents:[{name:'Helper',address:'term_a',ref:'r',id:'i'}]};

test('Windows state lives under %LOCALAPPDATA%; Linux keeps ~/.agendhub-bridge',()=>{
  assert.equal(stateDir({platform:'win32',env:{LOCALAPPDATA:'C:\\Users\\dev\\AppData\\Local'}}),'C:\\Users\\dev\\AppData\\Local\\agendhub-bridge');
  for(const env of [{},{LOCALAPPDATA:'relative\\path'}])assert.throws(()=>stateDir({platform:'win32',env}),/directory/);
  assert.equal(stateDir({platform:'linux',env:{LOCALAPPDATA:'C:\\x'},home:'/home/dev'}),'/home/dev/.agendhub-bridge');
});

test('the Windows state folder must be a real folder, never a link or junction',t=>{
  const root=mkdtempSync(join(tmpdir(),'bridge-win-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const real=join(root,'real'),link=join(root,'link');
  ensureStateDir(real,{platform:'win32'});
  assert.ok(existsSync(real));
  mkdirSync(join(root,'target'));
  symlinkSync(join(root,'target'),link,'junction');
  assert.throws(()=>ensureStateDir(link,{platform:'win32'}),/directory/);
});

test('Orca CLI: orca-ide on Linux; on Windows the native orca.exe or Orca\'s exported .exe, never a .cmd',()=>{
  assert.equal(orcaCli({platform:'linux',env:{ORCA_CLI_COMMAND:'C:\\x\\orca.exe'}}),'orca-ide');
  assert.equal(orcaCli({platform:'win32',env:{}}),'orca.exe');
  const exe='C:\\Users\\dev\\AppData\\Local\\Programs\\Orca\\resources\\bin\\orca.exe';
  assert.equal(orcaCli({platform:'win32',env:{ORCA_CLI_COMMAND:exe}}),exe);
  for(const other of ['orca.cmd','C:\\x\\orca.bat','orca'])assert.equal(orcaCli({platform:'win32',env:{ORCA_CLI_COMMAND:other}}),'orca.exe');
});

// A stand-in for Windows PowerShell: "protects" by reversing and base64, and records every call.
function fakePowershell(){
  const calls=[];
  const exec=(file,args,options)=>{
    calls.push({file,args,options});
    const [mode,hub,data]=options.input.split('\n');
    assert.equal(hub,HUB);
    if(mode==='protect')return Buffer.from([...data].reverse().join('')).toString('base64');
    if(mode==='unprotect')return [...Buffer.from(data,'base64').toString()].reverse().join('');
    throw Error('mode');
  };
  return {calls,exec};
}

test('the Windows credential: protected on disk, the secret never in an argument, cleared on logout',t=>{
  const root=mkdtempSync(join(tmpdir(),'bridge-vault-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'hub.credential'),ps=fakePowershell();
  const vault=windowsVault(HUB,file,{exec:ps.exec,env:{SystemRoot:'C:\\Windows'}});
  vault.save(SECRET);
  const onDisk=readFileSync(file,'utf8');
  assert.doesNotMatch(onDisk,/never-in-plain-text|refresh_token|Helper/);
  assert.ok(!existsSync(file+'.new'));
  assert.deepEqual(vault.read(),SECRET);
  for(const call of ps.calls){
    assert.equal(call.file,'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    assert.deepEqual(call.args.slice(0,3),['-NoProfile','-NonInteractive','-EncodedCommand']);
    assert.equal(Buffer.from(call.args[3],'base64').toString('utf16le'),SCRIPT);
    assert.equal(call.args.some(a=>a.includes('never-in-plain-text')),false);
    assert.equal(call.options.windowsHide,true);
  }
  assert.deepEqual(ps.calls.map(c=>c.options.input.split('\n')[0]),['protect','unprotect']);
  vault.clear();
  assert.ok(!existsSync(file));
  assert.throws(()=>vault.read(),/credential/);
  assert.throws(()=>vault.clear(),/credential/);
});

test('a failing or odd PowerShell answer leaves no credential behind',t=>{
  const root=mkdtempSync(join(tmpdir(),'bridge-vault-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'hub.credential');
  const failing=windowsVault(HUB,file,{exec:()=>{throw Error('exit 1');}});
  assert.throws(()=>failing.save(SECRET),/credential/);
  const odd=windowsVault(HUB,file,{exec:()=>'not base64 {json}'});
  assert.throws(()=>odd.save(SECRET),/credential/);
  assert.ok(!existsSync(file)&&!existsSync(file+'.new'));
});

// The real thing, on a Windows runner: DPAPI for the current user, bound to the Hub origin.
test('DPAPI round trip on Windows',{skip:process.platform!=='win32'},t=>{
  const root=mkdtempSync(join(tmpdir(),'bridge-dpapi-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'hub.credential');
  const vault=windowsVault(HUB,file);
  vault.save(SECRET);
  assert.doesNotMatch(readFileSync(file,'utf8'),/never-in-plain-text/);
  assert.deepEqual(vault.read(),SECRET);
  // Another Hub's origin is other entropy: it cannot read this one.
  assert.throws(()=>windowsVault('https://other.example.org',file).read(),/credential/);
  vault.clear();
  assert.ok(!existsSync(file));
});
