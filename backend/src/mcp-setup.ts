import { existsSync } from 'node:fs';
import { command } from './process.ts';

export async function setupMcp(provider: 'codex'|'claude', execute = command, env = process.env) {
  const url=`http://127.0.0.1:${env.PORT||3000}/mcp`;
  const args=provider==='claude'
    ? ['mcp','add','--scope','user','--transport','http','darkfab-manager',url]
    : ['mcp','add','darkfab-manager','--url',url];
  const base={provider,url,command:`${provider} ${args.join(' ')}`};
  const targetEnv=provider==='codex'&&env.MCP_CODEX_HOME?{...env,CODEX_HOME:env.MCP_CODEX_HOME}:env;
  try {
    if(provider==='codex'&&existsSync('/.dockerenv')&&!env.MCP_CODEX_HOME)
      throw Error('Host Codex configuration is not mounted. Set MCP_CODEX_HOME to its mounted directory.');
    const run=(commandArgs:string[])=>execute(provider,commandArgs,process.cwd(),30000,undefined,undefined,undefined,targetEnv);
    let added=await run(args);
    if(added.code!==0&&/already exists/i.test(added.stderr+added.stdout)) {
      // An earlier setup left an entry behind (possibly with another URL): replace it so setup is repeatable.
      const removed=await run(provider==='claude'?['mcp','remove','--scope','user','darkfab-manager']:['mcp','remove','darkfab-manager']);
      if(removed.code!==0)throw Error(removed.stderr||removed.stdout||'Could not replace the existing MCP registration');
      added=await run(args);
    }
    if(added.code!==0)throw Error(added.stderr||added.stdout||'MCP registration failed');
    const checked=await execute(provider,['mcp','get','darkfab-manager',...(provider==='codex'?['--json']:[])],process.cwd(),30000,undefined,undefined,undefined,targetEnv);
    if(checked.code!==0)throw Error(checked.stderr||checked.stdout||'Could not verify MCP registration');
    if(provider==='codex') {
      const saved=JSON.parse(checked.stdout);
      if(saved.enabled===false||saved.transport?.url!==url)throw Error('Saved MCP configuration does not match the application URL.');
    }
    return {...base,configured:true,output:checked.stdout.trim(),message:provider==='claude'&&existsSync('/.dockerenv')
      ? 'Registered for Claude inside the container. Run the command below on your computer to register desktop Claude too.'
      : 'MCP registration verified. Restart Codex or Claude to load the server and its tools in existing sessions.'};
  } catch(error) {
    return {...base,configured:false,output:String(error),message:`MCP setup failed: ${String(error)}. Run the command below on your computer if needed.`};
  }
}
