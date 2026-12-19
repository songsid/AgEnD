import {execFileSync} from 'node:child_process';
import {readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {win32} from 'node:path';

// The refresh credential on Windows: protected with DPAPI for the current user (only this Windows user, on this
// computer, can unprotect it), with the Hub origin as extra entropy, in a file under the bridge's state folder.
// Never plain text. The script is fixed; the secret and the protected bytes travel only on stdin and stdout, never as
// a command-line argument. Windows PowerShell 5.1 ships with Windows: no native module or build step.
export const SCRIPT=`$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
[Console]::InputEncoding=New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding $false
$mode,$hub,$data=[Console]::In.ReadToEnd() -split "\`n",3
$entropy=[Text.Encoding]::UTF8.GetBytes('agendhub-bridge '+$hub)
$scope=[Security.Cryptography.DataProtectionScope]::CurrentUser
if($mode -eq 'protect'){[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($data),$entropy,$scope)))}
elseif($mode -eq 'unprotect'){[Console]::Out.Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($data),$entropy,$scope)))}
else{exit 2}`;

export function windowsVault(hub,file,{exec=execFileSync,env=process.env}={}){
  // An absolute path: never whatever "powershell" the PATH finds first.
  const powershell=win32.join(env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const encoded=Buffer.from(SCRIPT,'utf16le').toString('base64');
  const run=(mode,data)=>{
    try{
      return exec(powershell,['-NoProfile','-NonInteractive','-EncodedCommand',encoded],
        {input:mode+'\n'+hub+'\n'+data,encoding:'utf8',stdio:['pipe','pipe','ignore'],timeout:30000,windowsHide:true});
    }catch{throw Error('credential')}
  };
  return {
    save:value=>{
      const protectedText=run('protect',JSON.stringify(value)).trim();
      if(!/^[A-Za-z0-9+/]+={0,2}$/.test(protectedText))throw Error('credential');
      const temp=file+'.new';
      try{writeFileSync(temp,protectedText,{mode:0o600,flag:'w'});renameSync(temp,file);}
      catch{rmSync(temp,{force:true});throw Error('credential');}
    },
    read:()=>{
      let protectedText;
      try{protectedText=readFileSync(file,'utf8').trim();}catch{throw Error('credential')}
      return JSON.parse(run('unprotect',protectedText));
    },
    clear:()=>{try{rmSync(file);}catch{throw Error('credential')}}
  };
}
