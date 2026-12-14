import { spawn } from 'node:child_process';
import { command as runCommand } from './process.ts';

type Session={provider:string;status:'running'|'complete'|'failed';output:string;started:number};
const sessions=new Map<string,Session>();
const commands:Record<string,[string,string[]]>={
  codex:['codex',['login','--device-auth']],
  claude:['claude',['auth','login']],
  github:['gh',['auth','login','--web','--git-protocol','https','--skip-ssh-key']]
};
export function startLogin(provider:string) {
  const command=commands[provider]; if(!command)throw Error('Unknown provider');
  const running=[...sessions.entries()].find(([,s])=>s.provider===provider&&s.status==='running');
  if(running)return running[0];
  const id=crypto.randomUUID(),session:Session={provider,status:'running',output:'',started:Date.now()}; sessions.set(id,session);
  const child=spawn(command[0],command[1],{env:process.env,stdio:['pipe','pipe','pipe']});
  const append=(data:Buffer)=>{session.output=(session.output+String(data).replace(/\x1b\[[0-9;]*m/g,'')).slice(-5000)};
  child.stdout.on('data',append); child.stderr.on('data',append);
  child.on('error',error=>{session.status='failed';session.output+=`\n${error.message}`});
  child.on('close',async code=>{
    if(code===0&&provider==='github') {
      try {const setup=await runCommand('gh',['auth','setup-git'],process.cwd(),15000);if(setup.code!==0)session.output+='\nGit credential setup failed: '+setup.stderr.slice(-500)}
      catch(error){session.output+='\nGit credential setup failed: '+String(error)}
    }
    session.status=code===0?'complete':'failed';
  });
  const timer=setTimeout(()=>{if(session.status==='running'){child.kill('SIGTERM');session.status='failed';session.output+='\nLogin timed out.'}},10*60*1000);
  child.on('close',()=>clearTimeout(timer));
  return id;
}
export function loginStatus(id:string) { const session=sessions.get(id);if(!session)return;return {provider:session.provider,status:session.status,output:session.output}; }
