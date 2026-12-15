import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

test('Claude login API keeps the waiting process and verifies credentials',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'darkfab-auth-'));
  const path=process.env.PATH;
  process.env.PATH=dir;
  process.env.DATA_DIR=dir;
  process.env.NODE_ENV='test';
  writeFileSync(join(dir,'claude'),`#!/bin/sh
credentials="$DATA_DIR/claude-test-credentials"
if [ "$1" = --version ]; then echo 'Claude Code fixture'; exit 0; fi
if [ "$1" = --print ]; then
  [ -f "$credentials" ] || exit 1
  echo '{"structured_output":{"outcome":"pass","summary":"Authenticated task","evidence":[],"questions":[],"conflicts":[]}}'
  exit 0
fi
if [ "$2" = status ]; then
  if [ -f "$credentials" ]; then echo '{"loggedIn":true}'; else echo '{"loggedIn":false}'; fi
  exit 0
fi
if [ "$AUTO" = yes ]; then : > "$credentials"; exit 0; fi
if [ "$AUTO" = unverified ]; then exit 0; fi
printf 'https://claude.ai/oauth/authorize?state='
/bin/sleep 0.05
echo 'abc&client_id=xyz'
printf 'Paste co' >&2
/bin/sleep 0.05
printf 'de here if prompted > ' >&2
read -r code || exit 1
if [ "$code" = partial ]; then
  echo "That doesn't look like the full code."
  read -r code || exit 1
fi
echo "token-secret $code"
if [ "$code" != 'valid#state' ]; then
  echo 'Invalid authorization code' >&2
  exit 1
fi
: > "$credentials"
`,{mode:0o700});
  const {app}=await import('./index.ts');
  const {executeAgent}=await import('./agents.ts');
  t.after(async()=>{await app.close();process.env.PATH=path;rmSync(dir,{recursive:true,force:true})});
  const post=async(route:string,code?:string)=>app.inject({method:'POST',url:'/api/login/'+route,payload:code===undefined?undefined:{code}});
  const start=async()=>(await post('claude')).json().id;
  async function wait(id:string,state:string){
    for(let i=0;i<150;i++){
      const res=await app.inject({method:'GET',url:'/api/login/'+id});
      assert.equal(res.headers['cache-control'],'no-store');
      assert.doesNotMatch(res.body,/token-secret|valid#state|bad-secret/);
      const status=res.json();
      assert.equal(status.id,id);
      if(state==='prompt'?status.acceptsCode:status.status===state)return status;
      await delay(20);
    }
    assert.fail('Timed out waiting for '+state);
  }
  const providers=async()=>(await app.inject('/api/providers')).json();
  assert.equal((await providers()).claude.authenticated,false);
  const first=await start();
  assert.equal((await wait(first,'prompt')).url,'https://claude.ai/oauth/authorize?state=abc&client_id=xyz');
  assert.equal(await start(),first);
  assert.equal((await post(first+'/code','two\nlines')).statusCode,400);
  assert.equal((await post(first+'/code','valid#state\n')).statusCode,400);
  await post(first+'/code','partial');
  assert.match((await wait(first,'prompt')).output,/entire code/);
  assert.equal((await post(first+'/code','valid#state')).statusCode,200);
  assert.equal((await post(first+'/code','valid#state')).statusCode,400);
  await wait(first,'complete');
  assert.equal((await providers()).claude.authenticated,true);
  const task=await executeAgent({provider:'claude',model:'',role:'implement',cwd:dir,prompt:'Run a task',timeout:3000,signal:t.signal,log:()=>{}});
  assert.equal(task.summary,'Authenticated task');

  const cancelled=await start();
  await wait(cancelled,'prompt');
  assert.equal((await post(cancelled+'/cancel')).json().status,'cancelled');
  const retry=await start();
  assert.notEqual(retry,cancelled);
  await wait(retry,'prompt');
  await wait(cancelled,'cancelled');
  assert.equal((await post(cancelled+'/code','valid#state')).statusCode,400);
  await post(retry+'/code','bad-secret');
  assert.match((await wait(retry,'failed')).output,/fresh authorization code/);

  rmSync(join(dir,'claude-test-credentials'));
  process.env.AUTO='unverified';
  await wait(await start(),'failed');
  process.env.AUTO='yes';
  await wait(await start(),'complete');

  writeFileSync(join(dir,'codex'),`#!/bin/sh
[ "$1 $2" = 'login --device-auth' ] || exit 1
echo 'Open your browser to continue'
`,{mode:0o700});
  const codex=(await post('codex')).json().id;
  assert.match((await wait(codex,'complete')).output,/Open your browser/);

  writeFileSync(join(dir,'gh'),`#!/bin/sh
if [ "$2" = status ]; then [ -f "$DATA_DIR/gh-auth" ]; exit $?; fi
if [ "$2" = setup-git ]; then exit 0; fi
printf '%s\n' "$*" > "$DATA_DIR/gh-args"
: > "$DATA_DIR/gh-auth"
echo 'Open GitHub to authorize the workflow scope'
`,{mode:0o700});
  const firstGithub=(await post('github')).json().id;
  await wait(firstGithub,'complete');
  assert.equal(readFileSync(join(dir,'gh-args'),'utf8').trim(),'auth login --web --git-protocol https --scopes workflow');
  const refreshedGithub=(await post('github')).json().id;
  await wait(refreshedGithub,'complete');
  assert.equal(readFileSync(join(dir,'gh-args'),'utf8').trim(),'auth refresh --hostname github.com --scopes workflow');
});
