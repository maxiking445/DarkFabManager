import { redact, stderrTail } from './redact.ts';
import { command, classify } from './process.ts';
import { codexModels, claudeModels, claudeFallbackModels } from './models.ts';
import { readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { resolve, relative, isAbsolute, dirname } from 'node:path';
import { mkdirSync } from 'node:fs';

export type Role = 'clarify'|'implement'|'test'|'review';
export type AgentOutput = { outcome:'pass'|'fail'|'blocked'; summary:string; evidence:string[]; questions:string[]; conflicts:string[]; errorType?: string; diagnostics?: string; related?:number[]; specConflicts?:string[]; overrides?:SpecOverride[] };
export type SpecOverride = { ticket_id:number; previous:string; new_behavior:string; scope:string; reason:string; unchanged:string };
export function redactOutput(output:AgentOutput,env?:NodeJS.ProcessEnv):AgentOutput {
  const clean=(text:string)=>redact(text,env);
  // Specification fields arrive unvalidated from the agent, so only their strings are rewritten.
  const deep=(value:any):any=>typeof value==='string'?clean(value):Array.isArray(value)?value.map(deep):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([key,entry])=>[key,deep(entry)])):value;
  return {...output,summary:clean(output.summary),evidence:output.evidence.map(clean),questions:output.questions.map(clean),conflicts:output.conflicts.map(clean),...(output.diagnostics?{diagnostics:clean(output.diagnostics)}:{}),...(output.specConflicts?{specConflicts:deep(output.specConflicts)}:{}),...(output.overrides?{overrides:deep(output.overrides)}:{})};
}
export type AgentInput = { role:Role; provider:string; model:string; prompt:string; cwd:string; signal:AbortSignal; log:(message:string)=>void; timeout:number; permissions?:{codexApproval?:string;claudeMode?:string;claudeAllowedTools?:string;thinkingLevel?:string}; env?:NodeJS.ProcessEnv; /** MCP server names this run must not use. */ blockedTools?:string[] };
export function codexExecArgs(input:Pick<AgentInput,'role'|'cwd'|'model'|'permissions'>,externalSandbox:boolean) {
  const approval=input.permissions?.codexApproval||'never';
  if(approval==='on-request')throw Error('Human approval is unavailable in non-interactive Codex runs. Choose Never prompt or Automatic review.');
  if(externalSandbox&&approval==='auto-review')throw Error('Automatic review needs the Codex sandbox, which cannot start inside this Docker container. Choose Never prompt.');
  const args=externalSandbox
    ? ['exec','--dangerously-bypass-approvals-and-sandbox']
    : approval==='auto-review'&&input.role==='implement'
      ? ['exec','--approve-for-me']
      : ['--ask-for-approval','never','exec','--sandbox',input.role==='implement'?'workspace-write':'read-only'];
  args.push('--json','-C',input.cwd);
  const thinking=input.permissions?.thinkingLevel;
  if(thinking&&['low','medium','high','xhigh'].includes(thinking))args.push('--config',`model_reasoning_effort=${thinking}`);
  if(input.model)args.push('--model',input.model);
  args.push('-');
  return args;
}
/** CLI arguments that keep a disabled tool away from a run, even if a registration is still present. */
export function disabledToolArgs(provider:'codex'|'claude',servers:string[]=[],env:NodeJS.ProcessEnv=process.env) {
  return servers.flatMap(server=>provider==='claude'
    ? ['--disallowedTools',`mcp__${server}`]
    : ['--config',`mcp_servers.${server}={url="http://127.0.0.1:${env.PORT||3000}/mcp",enabled=false}`]);
}
const schema = { type:'object', properties:{outcome:{type:'string',enum:['pass','fail','blocked']},summary:{type:'string'},evidence:{type:'array',items:{type:'string'}},questions:{type:'array',items:{type:'string'}},conflicts:{type:'array',items:{type:'string'}},related:{type:'array',items:{type:'integer'}},specConflicts:{type:'array',items:{type:'string'}},overrides:{type:'array',items:{type:'object',properties:{ticket_id:{type:'integer'},previous:{type:'string'},new_behavior:{type:'string'},scope:{type:'string'},reason:{type:'string'},unchanged:{type:'string'}},required:['ticket_id','previous','new_behavior','scope','reason','unchanged'],additionalProperties:false}}},required:['outcome','summary','evidence','questions','conflicts'],additionalProperties:false };
export function valid(value: any): value is AgentOutput { return value && ['pass','fail','blocked'].includes(value.outcome) && typeof value.summary==='string' && ['evidence','questions','conflicts'].every(k=>Array.isArray(value[k])&&value[k].every((x:any)=>typeof x==='string')); }
function parseOutput(text: string): AgentOutput | undefined { const match=text.match(/\{[\s\S]*\}/); if(!match) return; try { const obj=JSON.parse(match[0]); return valid(obj)?obj:undefined; } catch { return; } }
export async function availability() {
  const result: Record<string,{available:boolean; authenticated?:boolean; detail:string; models:string[]; enabled?:boolean; paused?:{model:string;until:string;reason:string;attempts:number;unverified:boolean}[]}> = {};
  for (const [name,args] of Object.entries({codex:['--version'],claude:['--version']})) {
    try { const r=await command(name,args,process.cwd(),10000); result[name]={available:r.code===0,detail:(r.stdout||r.stderr).trim().split('\n')[0],models:[]};
      if(r.code===0) { const status=await command(name,name==='codex'?['login','status']:['auth','status'],process.cwd(),10000);
        result[name].authenticated=name==='codex'?status.code===0:status.code===0&&Boolean(JSON.parse(status.stdout).loggedIn);
      }
    }
    catch(e) { result[name]={available:false,detail:String(e),models:[]}; }
  }
  // Keep a useful, curated fallback when a CLI cannot expose its model catalog.
  const codexFallback=['gpt-6.3-astra','gpt-6.2-sol','gpt-6.1-terra','gpt-6-luna','gpt-5.6-luna'];
  if(result.codex) result.codex.models=[...new Set([...codexFallback,...result.codex.models])];
  if(result.claude) result.claude.models=result.claude.available?await claudeModels():claudeFallbackModels;
  try { const response=await fetch(`${process.env.OLLAMA_URL||'http://127.0.0.1:11434'}/api/tags`,{signal:AbortSignal.timeout(3000)}); const body=await response.json() as any; result.ollama={available:response.ok,detail:response.ok?'Connected':`HTTP ${response.status}`,models:(body.models||[]).map((m:any)=>m.name)}; }
  catch(e) { result.ollama={available:false,detail:String(e),models:[]}; }
  try { const gh=await command('gh',['auth','status'],process.cwd(),10000); result.github={available:gh.code===0,authenticated:gh.code===0,detail:gh.code===0?'Authenticated':'Login required',models:[]}; }
  catch { result.github={available:false,authenticated:false,detail:'GitHub CLI unavailable',models:[]}; }
  if(result.codex?.available) result.codex.models=[...new Set([...codexFallback,...await codexModels()])];
  return result;
}
function inside(root:string, path:string, writing=false) { const canonicalRoot=realpathSync(root),full=resolve(root,path); const rel=relative(root,full); if(rel.startsWith('..')||isAbsolute(rel)) throw Error('Path outside worktree');
  let probe=existsSync(full)?full:dirname(full); while(!existsSync(probe)) probe=dirname(probe);
  const actual=realpathSync(probe),actualRel=relative(canonicalRoot,actual); if(actualRel.startsWith('..')||isAbsolute(actualRel)) throw Error('Symlink escapes worktree');
  if(!writing&&!existsSync(full)) throw Error('File not found'); return full; }
async function ollama(input:AgentInput): Promise<AgentOutput> {
  if(!input.model) throw Error('Model unavailable: Ollama requires a model name');
  const url=process.env.OLLAMA_URL||'http://127.0.0.1:11434';
  const messages:any[]=[{role:'system',content:'You are a software agent. Use tools as needed. End with a JSON object with outcome, summary, evidence, questions and conflicts. Never access paths outside the workspace.'},{role:'user',content:input.prompt}];
  const tools=[
    {type:'function',function:{name:'read_file',description:'Read a UTF-8 file in workspace',parameters:{type:'object',properties:{path:{type:'string'}},required:['path']}}},
    {type:'function',function:{name:'write_file',description:'Write a UTF-8 file in workspace',parameters:{type:'object',properties:{path:{type:'string'},content:{type:'string'}},required:['path','content']}}},
    {type:'function',function:{name:'run_command',description:'Run a command in workspace without shell',parameters:{type:'object',properties:{program:{type:'string'},args:{type:'array',items:{type:'string'}}},required:['program','args']}}}
  ];
  for(let turn=0;turn<20;turn++) {
    const response=await fetch(`${url}/api/chat`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({model:input.model,messages,tools,stream:false}),signal:input.signal})
      .catch(error=>{ throw Error(`Ollama request failed: POST ${url}/api/chat`,{cause:error}); });
    if(!response.ok) throw Error(`Ollama HTTP ${response.status} POST ${new URL(`${url}/api/chat`).origin}/api/chat: ${await response.text()}`);
    const data=await response.json() as any; const msg=data.message; messages.push(msg); if(msg.content) input.log(msg.content);
    if(!msg.tool_calls?.length) { const result=parseOutput(msg.content||''); if(result) return result; messages.push({role:'user',content:'Return the required JSON object now.'}); continue; }
    for(const call of msg.tool_calls) {
      const {name,arguments:args}=call.function; let output='';
      try {
        if(name==='read_file') output=readFileSync(inside(input.cwd,args.path),'utf8').slice(0,100000);
        else if(name==='write_file') { if(input.role!=='implement') throw Error('Read-only role'); const path=inside(input.cwd,args.path,true); mkdirSync(dirname(path),{recursive:true}); writeFileSync(path,String(args.content)); output='Written'; }
        else if(name==='run_command') { if(!/^[a-zA-Z0-9._/-]+$/.test(args.program)||!Array.isArray(args.args)) throw Error('Invalid command'); const argv=args.args.map(String).map((a:string)=>a==='$DARKFAB_SCREENSHOT'&&input.env?.DARKFAB_SCREENSHOT||a); const r=await command(args.program,argv,input.cwd,60000,undefined,undefined,input.signal,input.env); output=`exit=${r.code}\n${r.stdout.slice(-10000)}\n${r.stderr.slice(-5000)}`; }
        else throw Error('Unknown tool');
      } catch(e) { output=String(e); }
      input.log(`${name}: ${redact(output,input.env).slice(0,500)}`); messages.push({role:'tool',content:output});
    }
  }
  return {outcome:'blocked',summary:'Tool cycle limit reached',evidence:[],questions:[],conflicts:[]};
}
/** Runs an agent. Everything it reports is redacted here, before callers store or stream it. */
export async function executeAgent(input: AgentInput): Promise<AgentOutput> {
  return redactOutput(await runProvider({...input,log:message=>input.log(redact(message,input.env))}),input.env);
}
async function runProvider(input: AgentInput): Promise<AgentOutput> {
  if(input.provider==='ollama') return ollama(input);
  const prompt=`${input.prompt}\n\nReturn ONLY a JSON object with keys outcome (pass, fail or blocked), summary (string), evidence (string array), questions (string array), conflicts (string array). Clarification may also include related (array of ticket numbers), specConflicts (string array) and overrides (array of objects with ticket_id, previous, new_behavior, scope, reason, unchanged).`;
  let result;
  if(input.provider==='codex') {
    let args:string[];
    try { args=codexExecArgs(input,process.env.CODEX_EXEC_EXTERNAL_SANDBOX==='1'&&existsSync('/.dockerenv')); }
    catch(error) { return {outcome:'blocked',summary:String(error),evidence:[],questions:[],conflicts:[],errorType:'approval_needed'}; }
    args.splice(-1,0,...disabledToolArgs('codex',input.blockedTools));
    result=await command('codex',args,input.cwd,input.timeout,prompt,line=>{ try { const event=JSON.parse(line); if(event.type==='item.completed' && event.item?.text) input.log(event.item.text); else if(event.type==='error') input.log(JSON.stringify(event)); } catch { input.log(line); } },input.signal,input.env);
    const lines=result.stdout.trim().split('\n'); const messages=lines.map(line=>{try{return JSON.parse(line)}catch{return null}}).filter(Boolean).filter(e=>e.type==='item.completed'&&e.item?.type==='agent_message').map(e=>e.item.text);
    const parsed=parseOutput(messages.at(-1)||''); if(parsed) return parsed;
  } else if(input.provider==='claude') {
    // Agents must run builds and tests, so every role gets a shell. The container is the sandbox.
    // The first release stored a tool list without Bash as the default; it counts as "not customised".
    const custom=input.permissions?.claudeAllowedTools;
    const allowed=input.role==='implement'?(custom&&custom!=='Read,Glob,Grep,Edit,Write'?custom:'Read,Glob,Grep,Edit,Write,Bash'):'Read,Glob,Grep,Bash';
    const mode=['manual','acceptEdits','auto'].includes(input.permissions?.claudeMode||'')?input.permissions!.claudeMode!:'acceptEdits';
    const args=['--print','--output-format','json','--json-schema',JSON.stringify(schema),'--permission-mode',mode,'--tools',allowed,'--allowedTools',allowed,'--permission-prompts','none',...disabledToolArgs('claude',input.blockedTools)]; if(input.model) args.push('--model',input.model);
    result=await command('claude',args,input.cwd,input.timeout,prompt,undefined,input.signal,input.env);
    try { const response=JSON.parse(result.stdout); const parsed=response.structured_output&&valid(response.structured_output)?response.structured_output:parseOutput(response.result||''); if(parsed) return parsed; } catch { /* classified below */ }
  } else throw Error(`Unknown provider: ${input.provider}`);
  const raw=result.stderr||result.stdout, message=redact(raw).slice(-2000);
  const diagnostics=`exit code: ${result.code}\nstderr (last lines):\n${stderrTail(result.stderr)||'(empty)'}`;
  return {outcome:'blocked',summary:result.code===0?'Agent returned an invalid result':message||'Agent failed',evidence:[],questions:[],conflicts:[],errorType:classify(raw.slice(-2000)),diagnostics};
}
