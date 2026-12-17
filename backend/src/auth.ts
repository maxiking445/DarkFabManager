import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { command as runCommand } from './process.ts';
import { clearUsage } from './services/provider-usage.ts';

type Session = {
  provider:string;
  status:'running'|'complete'|'failed'|'cancelled';
  output:string;
  url?:string;
  acceptsCode?:boolean;
  child?:ChildProcessWithoutNullStreams;
};
const sessions=new Map<string,Session>();
const commands:Record<string,[string,string[]]>={
  codex:['codex',['login','--device-auth']],
  claude:['claude',['auth','login']],
  github:['gh',['auth','login','--web','--git-protocol','https','--scopes','workflow']]
};
const retry='Sign in again and use a fresh authorization code.';
function finish(id:string,status:Exclude<Session['status'],'running'>,output:string) {
  const session=sessions.get(id);
  if(!session||session.status!=='running')return;
  sessions.set(id,{provider:session.provider,status,output});
  clearUsage(session.provider); // Another account may be signed in now.
  setTimeout(()=>sessions.delete(id),600000).unref();
  const child=session.child;
  if(child&&child.exitCode===null&&child.signalCode===null){
    child.kill();
    setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')},3000).unref();
  }
}

// Never publish Claude's terminal transcript. It can contain echoed credentials.
function watchClaude(id:string,session:Session) {
  let pending='';
  return (data:Buffer)=>{
    if(sessions.get(id)!==session)return;
    pending=(pending+data.toString()).slice(-16384);
    const text=stripVTControlCharacters(pending);
    if(session.acceptsCode===false&&/doesn't look like the full code/i.test(text)){
      pending='';
      session.acceptsCode=true;
      session.output='Incomplete code. Paste the entire code, including the # and everything after it.';
      return;
    }
    if(/code wasn’t accepted|code wasn't accepted|(?:invalid|expired|incorrect) (?:authorization )?code|code (?:is )?(?:invalid|expired)|invalid_grant/i.test(text)){
      pending='';
      finish(id,'failed','Invalid or expired code. '+retry);
      return;
    }
    if(session.acceptsCode===false){
      pending=text.slice(-128);
      return;
    }
    const link=!session.url&&text.match(/^https:\/\/(?:[\w-]+\.)*(?:claude\.ai|anthropic\.com)\/(?:oauth\/)?authorize\?[^\s<>"']+(?=\r?\n)/im);
    if(link){
      session.url=link[0];
      if(!session.acceptsCode)session.output='Complete sign-in in your browser.';
    }
    if(session.acceptsCode===undefined&&/(?:paste|enter|provide)[^\n]{0,60}\bcode\b/i.test(text)){
      session.acceptsCode=true;
      session.output='Complete sign-in in your browser. If Claude gives you a code, paste it below.';
      pending='';
    }else if(text.includes('\n'))pending=text.slice(text.lastIndexOf('\n')+1);
  };
}

export async function startLogin(provider:string) {
  if(!Object.hasOwn(commands,provider))throw Error('Unknown provider');
  const running=[...sessions.entries()].find(([,s])=>s.provider===provider&&s.status==='running');
  if(running)return running[0];
  let [bin,args]=commands[provider];
  if(provider==='github') {
    const status=await runCommand('gh',['auth','status','--hostname','github.com'],process.cwd(),10000).catch(()=>({code:1}));
    if(status.code===0) args=['auth','refresh','--hostname','github.com','--scopes','workflow'];
    const current=[...sessions.entries()].find(([,s])=>s.provider===provider&&s.status==='running');
    if(current)return current[0];
  }
  const {DARKFAB_MCP_ADMIN_TOKEN:_adminToken,...env}=process.env;
  const child=spawn(bin,args,{stdio:'pipe',env});
  const id=crypto.randomUUID(),session:Session={provider,status:'running',output:'',child};
  sessions.set(id,session);
  const append=(data:Buffer)=>{session.output=(session.output+stripVTControlCharacters(String(data))).slice(-5000)};
  for(const stream of [child.stdout,child.stderr]){
    stream.on('data',provider==='claude'?watchClaude(id,session):append);
  }
  child.stdin.on('error',()=>finish(id,'failed','Unable to send the code. '+retry));
  child.on('error',()=>finish(id,'failed','Could not start login. Check the CLI installation and retry.'));
  const timer=setTimeout(()=>finish(id,'failed','Login timed out. Please sign in again.'),600000).unref();
  child.on('close',async code=>{
    clearTimeout(timer);
    if(sessions.get(id)!==session)return;
    delete session.child;
    if(provider==='claude'){
      if(code!==0)return finish(id,'failed','Claude login failed. '+retry);
      session.output='Checking Claude authentication…';
      delete session.acceptsCode;
      delete session.url;
      try{
        const result=await runCommand('claude',['auth','status'],process.cwd(),10000);
        if(result.code===0&&JSON.parse(result.stdout).loggedIn===true){
          return finish(id,'complete','Signed in to Claude.');
        }
      }catch{/* Never expose status output or parse errors. */}
      return finish(id,'failed','Could not verify Claude sign-in. Please retry.');
    }
    if(code===0&&provider==='github') {
      try {const setup=await runCommand('gh',['auth','setup-git'],process.cwd(),15000);if(setup.code!==0)session.output+='\nGit credential setup failed: '+setup.stderr.slice(-500)}
      catch(error){session.output+='\nGit credential setup failed: '+String(error)}
    }
    finish(id,code===0?'complete':'failed',session.output);
  });
  return id;
}

export function loginStatus(id:string) {
  const session=sessions.get(id);
  if(!session)return;
  const {child,...status}=session;
  return {id,...status};
}

export function submitCode(id:string,code:unknown) {
  const session=sessions.get(id);
  if(!session?.acceptsCode||!session.child?.stdin.writable)throw Error('Login is no longer waiting for a code. Check the login status.');
  if(typeof code!=='string'||!code.length||code.length>4096||/[^!-~]/.test(code))throw Error('Paste a single authorization code without spaces.');
  session.acceptsCode=false;
  session.output='Verifying authorization code…';
  session.child.stdin.write(code+'\n');
}

export function cancelLogin(id:string) {
  finish(id,'cancelled','Login cancelled.');
}
