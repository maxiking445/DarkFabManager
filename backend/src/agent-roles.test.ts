import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('agent roles follow the catalog and survive edits including clearing all roles', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-roles-'));
  process.env.DATA_DIR = dir;
  process.env.NODE_ENV = 'test';
  const { app } = await import('./index.ts');
  const { db } = await import('./db.ts');
  t.after(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const payload = { name: 'Worker', provider: 'codex', roles: ['implement', 'test', 'test'] };
  const created = await app.inject({ method: 'POST', url: '/api/agents', payload });
  assert.equal(created.statusCode, 201);
  const { id } = created.json();
  const state = async () => (await app.inject('/api/state')).json();
  const draft = { name: 'Unassigned', provider: 'codex', model: 'GPT-6 Astra', roles: [], permissions: {}, enabled: true };
  const result = await app.inject({ method: 'POST', url: '/api/agents', payload: draft });
  assert.equal(result.statusCode, 201);
  const unassigned = (await state()).agents.find((agent: any) => agent.id === result.json().id);
  assert.deepEqual(unassigned.roles, []);
  assert.equal(unassigned.role, '');
  const assigned = await app.inject({
    method: 'PUT', url: '/api/agents/' + unassigned.id, payload: { ...draft, roles: ['test'] }
  });
  assert.equal(assigned.statusCode, 200);
  const updated = (await state()).agents.find((agent: any) => agent.id === unassigned.id);
  assert.deepEqual(updated.roles, ['test']);
  const reload = async () => (await state()).agents.find((agent: any) => agent.id === id);
  assert.deepEqual((await reload()).roles, ['implement', 'test']);

  db.prepare("UPDATE agent_profiles SET roles='[]' WHERE id=?").run(id);
  assert.deepEqual((await reload()).roles, ['implement']);
  await app.inject({ method: 'POST', url: '/api/roles/catalog', payload: { key: 'docs', name: 'Technical writer' } });
  const catalog = (await state()).roleCatalog;
  for (const roles of [['implement', 'docs'], ['docs'], []]) {
    const saved = await app.inject({ method: 'PUT', url: '/api/agents/' + id, payload: { ...payload, roles } });
    assert.equal(saved.statusCode, 200);
    const agent = await reload();
    assert.deepEqual(agent.roles, roles);
    assert.equal(agent.role, roles[0] || '');
    assert.ok(catalog.some((role: any) => role.name === 'Technical writer'));
  }
});

test('Claude agents get a shell to build and test; an old stored default does not take it away',async t=>{
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { executeAgent } = await import('./agents.ts');
  const dir=mkdtempSync(join(tmpdir(),'darkfab-claude-'));
  const path=process.env.PATH;
  process.env.PATH=dir+':'+path;
  t.after(()=>{process.env.PATH=path;rmSync(dir,{recursive:true,force:true})});
  writeFileSync(join(dir,'claude'),`#!/bin/sh\ncat >/dev/null\necho "$@" > "${dir}/args"\necho '{"structured_output":{"outcome":"pass","summary":"ok","evidence":[],"questions":[],"conflicts":[]}}'\n`,{mode:0o700});
  const toolsFor=async(role:any,claudeAllowedTools?:string)=>{
    await executeAgent({provider:'claude',model:'',role,cwd:dir,prompt:'x',timeout:5000,signal:t.signal,log:()=>{},permissions:{claudeAllowedTools}});
    return readFileSync(join(dir,'args'),'utf8').match(/--tools (\S+) --allowedTools (\S+)/)!.slice(1);
  };
  assert.deepEqual(await toolsFor('implement','Read,Glob,Grep,Edit,Write'),['Read,Glob,Grep,Edit,Write,Bash','Read,Glob,Grep,Edit,Write,Bash']);
  assert.deepEqual(await toolsFor('review'),['Read,Glob,Grep,Bash','Read,Glob,Grep,Bash']);
  assert.deepEqual(await toolsFor('test'),['Read,Glob,Grep,Edit,Write,Bash','Read,Glob,Grep,Edit,Write,Bash']);
  assert.deepEqual(await toolsFor('implement','Read,Edit'),['Read,Edit','Read,Edit']);
});
