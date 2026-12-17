import { spawn } from 'node:child_process';

/** One request against `codex app-server`; undefined when the CLI is missing, fails or does not answer in time. */
export function codexRequest(method:string,params?:unknown,timeout=8000):Promise<any> {
  return new Promise(resolve=>{
    const {DARKFAB_MCP_ADMIN_TOKEN:_adminToken,...env}=process.env;
    const child=spawn('codex',['app-server','--listen','stdio://'],{stdio:['pipe','pipe','pipe'],env});
    let finished=false,buffer='';
    const finish=(result?:unknown)=>{if(finished)return;finished=true;clearTimeout(timer);child.kill('SIGTERM');resolve(result)};
    const timer=setTimeout(()=>finish(),timeout);
    child.on('error',()=>finish());child.on('close',()=>finish());
    child.stdin.on('error',()=>finish());
    const send=(message:any)=>child.stdin.write(JSON.stringify(message)+'\n');
    child.stdout.on('data',chunk=>{
      buffer+=String(chunk);
      const lines=buffer.split('\n');buffer=lines.pop()||'';
      for(const line of lines) {
        try {
          const response=JSON.parse(line);
          if(response.id===1&&response.result) {
            send({method:'initialized',params:{}});
            send({id:2,method,params});
          } else if(response.id===2) finish(response.result);
        } catch { /* Ignore non-protocol output. */ }
      }
    });
    send({id:1,method:'initialize',params:{clientInfo:{name:'darkfab_manager',title:'DarkFab Manager',version:'0.1.0'}}});
  });
}

export async function codexModels():Promise<string[]> {
  const result=await codexRequest('model/list',{limit:100});
  const models=(result?.data||[]).filter((model:any)=>!model.hidden).map((model:any)=>String(model.model||model.id));
  return [...new Set<string>(models)];
}

/** Used when the live list is unavailable. Aliases always resolve to the newest model inside the Claude CLI. */
export const claudeFallbackModels=['claude-fable-5-2','claude-opus-5-5','claude-sonnet-5-5','claude-haiku-5-5','opus','sonnet','haiku'];
let claudeCache:{at:number;models:string[]}|undefined;

/**
 * Current Claude models from the Models API. The Claude CLI cannot list them and the app never uses paid
 * credentials on its own, so the list is only fetched when ANTHROPIC_API_KEY is set. Otherwise the fallback applies.
 */
export async function claudeModels(env=process.env,fetcher:typeof fetch=fetch):Promise<string[]> {
  if(!env.ANTHROPIC_API_KEY)return claudeFallbackModels;
  if(claudeCache&&Date.now()-claudeCache.at<3600000)return claudeCache.models;
  try {
    const response=await fetcher('https://api.anthropic.com/v1/models?limit=100',{headers:{'x-api-key':env.ANTHROPIC_API_KEY,'anthropic-version':'2023-06-01'},signal:AbortSignal.timeout(5000)});
    if(!response.ok)throw Error(`HTTP ${response.status}`);
    const ids=((await response.json() as any).data||[]).map((model:any)=>String(model.id)).filter((id:string)=>id.startsWith('claude-'));
    if(!ids.length)throw Error('empty list');
    const models=[...ids,'opus','sonnet','haiku'];
    claudeCache={at:Date.now(),models};
    return models;
  } catch { return claudeCache?.models||claudeFallbackModels; }
}
