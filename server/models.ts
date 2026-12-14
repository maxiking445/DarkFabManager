import { spawn } from 'node:child_process';

export function codexModels():Promise<string[]> {
  return new Promise(resolve=>{
    const child=spawn('codex',['app-server','--listen','stdio://'],{stdio:['pipe','pipe','pipe'],env:process.env});
    let finished=false,buffer='';
    const finish=(models:string[]=[])=>{if(finished)return;finished=true;clearTimeout(timer);child.kill('SIGTERM');resolve(models)};
    const timer=setTimeout(()=>finish(),8000);
    child.on('error',()=>finish());child.on('close',()=>finish());
    const send=(message:any)=>child.stdin.write(JSON.stringify(message)+'\n');
    child.stdout.on('data',chunk=>{
      buffer+=String(chunk);
      const lines=buffer.split('\n');buffer=lines.pop()||'';
      for(const line of lines) {
        try {
          const response=JSON.parse(line);
          if(response.id===1&&response.result) {
            send({method:'initialized',params:{}});
            send({id:2,method:'model/list',params:{limit:100}});
          } else if(response.id===2) {
            const models=(response.result?.data||[]).filter((model:any)=>!model.hidden).map((model:any)=>String(model.model||model.id));
            finish([...new Set<string>(models)]);
          }
        } catch { /* Ignore non-protocol output. */ }
      }
    });
    send({id:1,method:'initialize',params:{clientInfo:{name:'darkfab_manager',title:'DarkFab Manager',version:'0.1.0'}}});
  });
}
