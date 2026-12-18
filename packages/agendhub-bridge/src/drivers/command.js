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
      try{
        // Status and terminal list are pretty-printed. Only check's
        // leading keepalives are standalone records before the result.
        const lines=out.trim().split(/\r?\n/);
        let first=0;
        while(first<lines.length-1&&lines[first].includes('"_keepalive"')){
          let record;
          try{record=JSON.parse(lines[first]);}catch{break;}
          if(record?._keepalive!==true)break;
          first++;
        }
        const result=JSON.parse(lines.slice(first).join('\n'));
        if(result?._keepalive===true)throw Error();
        resolve(result);
      }
      catch{reject(Error('json'));}
    });
    child.stdin.on('error',()=>reject(Error('input')));
    child.stdin.end(body);
  });
}
