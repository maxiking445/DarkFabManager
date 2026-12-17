import { existsSync } from 'node:fs';
import { command } from './process.ts';
import { CLIENT_TOKEN_VARIABLE } from './services/mcp-auth.ts';

export type McpTarget='internal'|'host';
export const inDocker=()=>existsSync('/.dockerenv');

/**
 * Registers this manager as an MCP server.
 * internal: for the agents the manager starts itself (the CLI config of the running process).
 * host: for the user's own CLI. Inside a container only Codex can reach it, through the mounted config directory.
 */
export async function setupMcp(provider: 'codex'|'claude', execute = command, env = process.env, target: McpTarget = 'host') {
  const url=`http://127.0.0.1:${env.PORT||3000}/mcp`;
  // Only a reference to the variable is stored: both CLIs read the token from their environment.
  const header=`Authorization: Bearer \${${CLIENT_TOKEN_VARIABLE}}`;
  const args=provider==='claude'
    ? ['mcp','add','--scope','user','--transport','http','darkfab-manager',url,'--header',header]
    : ['mcp','add','darkfab-manager','--url',url,'--bearer-token-env-var',CLIENT_TOKEN_VARIABLE];
  const base={provider,url,command:`${provider} ${args.map(arg=>arg===header?`'${header}'`:arg).join(' ')}`};
  const targetEnv=target==='host'&&provider==='codex'&&env.MCP_CODEX_HOME?{...env,CODEX_HOME:env.MCP_CODEX_HOME}:env;
  if(target==='host'&&provider==='claude'&&inDocker())
    return {...base,target,configured:false,output:'',message:'The app runs in a container and cannot change your computer. Run the command below in your own terminal.'};
  try {
    if(target==='host'&&provider==='codex'&&inDocker()&&!env.MCP_CODEX_HOME)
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
      if(saved.enabled===false||saved.transport?.url!==url||saved.transport?.bearer_token_env_var!==CLIENT_TOKEN_VARIABLE)throw Error('Saved MCP configuration does not match the application URL.');
    }
    return {...base,target,configured:true,output:checked.stdout.trim(),message:target==='internal'
      ? 'Registered for the agents DarkFab starts.'
      : `MCP registration verified. Set ${CLIENT_TOKEN_VARIABLE} to the manager's value in the environment of Codex or Claude, then restart it.`};
  } catch(error) {
    return {...base,target,configured:false,output:String(error),message:`MCP setup failed: ${String(error)}. Run the command below on your computer if needed.`};
  }
}

export type InternalMcpStatus=Record<'codex'|'claude',{configured:boolean;message:string}>;
const internal:InternalMcpStatus={codex:{configured:false,message:'Not checked yet'},claude:{configured:false,message:'Not checked yet'}};
export const internalMcpStatus=()=>internal;
/** Called at startup: every installed provider CLI gets the manager's MCP server for the agents it runs. */
export async function ensureInternalMcp(execute = command, env = process.env) {
  for(const provider of ['claude','codex'] as const) {
    try {
      const present=await execute(provider,['--version'],process.cwd(),10000);
      if(present.code!==0){internal[provider]={configured:false,message:`${provider} CLI not available`};continue;}
      const result=await setupMcp(provider,execute,env,'internal');
      internal[provider]={configured:result.configured,message:result.configured?result.message:result.output};
    } catch(error) { internal[provider]={configured:false,message:`${provider} CLI not available: ${String(error)}`}; }
  }
}
