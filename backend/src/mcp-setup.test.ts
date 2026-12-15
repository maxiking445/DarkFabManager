import test from 'node:test';
import assert from 'node:assert/strict';
import { setupMcp } from './mcp-setup.ts';

test('Codex setup writes and verifies the host configuration with an isolated environment',async()=>{
  const calls:any[]=[];
  const env={HOME:'/data/home',MCP_CODEX_HOME:'/host-codex'};
  const result=await setupMcp('codex',async(...args)=>{
    calls.push(args);
    return {code:0,stderr:'',stdout:args[1].includes('get')?JSON.stringify({enabled:true,transport:{url:'http://127.0.0.1:3000/mcp'}}):'Added'};
  },env);
  assert.equal(result.configured,true);
  assert.equal(calls.length,2);
  assert.equal(calls[0][7].CODEX_HOME,'/host-codex');
  assert.equal(calls[1][7].CODEX_HOME,'/host-codex');
  assert.deepEqual(env,{HOME:'/data/home',MCP_CODEX_HOME:'/host-codex'});
});

test('setup never reports success after a failed command or mismatched saved URL',async()=>{
  for(const mode of ['failure','mismatch','missing']) {
    const result=await setupMcp('codex',async()=>{
      if(mode==='missing')throw Error('spawn codex ENOENT');
      return {code:mode==='failure'?1:0,stderr:'permission denied',stdout:JSON.stringify({transport:{url:'http://wrong/mcp'}})};
    },{MCP_CODEX_HOME:'/host-codex'});
    assert.equal(result.configured,false);
    assert.match(result.message,/MCP setup failed/);
  }
});

test('an existing registration is replaced instead of failing the setup',async()=>{
  const calls:string[][]=[];
  let registered=true;
  const result=await setupMcp('claude',async(_bin,args)=>{
    calls.push(args);
    if(args[1]==='add'&&registered)return {code:1,stderr:'MCP server darkfab-manager already exists in user config',stdout:''};
    if(args[1]==='remove'){registered=false;return {code:0,stderr:'',stdout:'Removed'};}
    if(args[1]==='add'){registered=true;return {code:0,stderr:'',stdout:'Added'};}
    return {code:0,stderr:'',stdout:'darkfab-manager: http://127.0.0.1:3000/mcp'};
  },{});
  assert.equal(result.configured,true);
  assert.deepEqual(calls.map(args=>args[1]),['add','remove','add','get']);
  assert.deepEqual(calls[1],['mcp','remove','--scope','user','darkfab-manager']);
});
