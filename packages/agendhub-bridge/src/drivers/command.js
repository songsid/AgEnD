import {execFile} from 'node:child_process';

// JSON is the only output contract. Never include child output or argv in errors.
// Body text is passed on stdin, so neither files nor process listings retain it.
export function invoke(file,args,{signal,body='',timeout=15000}={}){
  return new Promise((resolve,reject)=>{
    const child=execFile(file,args,{
      signal,timeout,encoding:'utf8',maxBuffer:1024*1024,windowsHide:true,
      killSignal:'SIGKILL'
    },(err,out)=>{
      if(err){reject(Error('command'));return;}
      try{resolve(JSON.parse(out));}
      catch{reject(Error('json'));}
    });
    child.stdin.on('error',()=>reject(Error('input')));
    child.stdin.end(body);
  });
}
