import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

test('Claude login API keeps the waiting process and verifies credentials',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'darkfab-auth-'));
  const path=process.env.PATH;
  process.env.PATH=dir+':'+path;
  process.env.DATA_DIR=dir;
  process.env.NODE_ENV='test';
  writeFileSync(join(dir,'claude'),`#!/bin/sh
if [ "$2" = status ]; then
  echo "{\\"loggedIn\\":$LOGGED_IN}"
  exit 0
fi
if [ "$AUTO" = yes ]; then exit 0; fi
echo 'https://claude.ai/oauth/authorize?state=abc&client_id=xyz'
printf 'Paste co' >&2
sleep 0.05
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
`,{mode:0o700});
  const {app}=await import('./index.ts');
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
  process.env.LOGGED_IN='true';
  const first=await start();
  assert.equal((await wait(first,'prompt')).url,'https://claude.ai/oauth/authorize?state=abc&client_id=xyz');
  assert.equal(await start(),first);
  assert.equal((await post(first+'/code','two\nlines')).statusCode,400);
  await post(first+'/code','partial');
  assert.match((await wait(first,'prompt')).output,/entire code/);
  assert.equal((await post(first+'/code','valid#state')).statusCode,200);
  assert.equal((await post(first+'/code','valid#state')).statusCode,400);
  await wait(first,'complete');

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

  process.env.AUTO='yes';
  process.env.LOGGED_IN='false';
  await wait(await start(),'failed');
  process.env.LOGGED_IN='true';
  await wait(await start(),'complete');
});
