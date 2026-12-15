import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { classify } from './process.ts';
import { valid, codexExecArgs } from './agents.ts';

test('agent results require the complete decision shape', () => {
  assert.equal(valid({outcome:'pass',summary:'verified',evidence:['test output'],questions:[],conflicts:[]}),true);
  assert.equal(valid({outcome:'pass',summary:'looks okay'}),false);
  assert.equal(valid({outcome:'approved',summary:'verified',evidence:[],questions:[],conflicts:[]}),false);
});

test('container Codex runs skip the inner sandbox and cannot request interactive approval', () => {
  const input={role:'implement' as const,cwd:'/data/worktrees/ticket-1',model:'',permissions:{codexApproval:'never'}};
  const args=codexExecArgs(input,true);
  assert.deepEqual(args.slice(0,4),['exec','--dangerously-bypass-approvals-and-sandbox','--json','-C']);
  assert.equal(args.includes('--sandbox'),false);
  assert.throws(()=>codexExecArgs({...input,permissions:{codexApproval:'on-request'}},true),/non-interactive/);
  assert.throws(()=>codexExecArgs({...input,permissions:{codexApproval:'auto-review'}},true),/cannot start inside this Docker container/);
  const hostArgs=codexExecArgs(input,false);
  assert.equal(hostArgs.includes('workspace-write'),true);
  assert.equal(hostArgs.includes('--dangerously-bypass-approvals-and-sandbox'),false);
});

test('infrastructure errors are distinguished from implementation failures', () => {
  assert.equal(classify('HTTP 429 usage limit'), 'quota');
  assert.equal(classify('authentication required'), 'auth');
  assert.equal(classify('ECONNREFUSED'), 'environment');
  assert.equal(classify('model is unavailable'), 'model');
  assert.equal(classify('assertion failed'), 'failure');
});

test('SQLite migration and transactional reservation primitives persist and roll back', async () => {
  const dir=mkdtempSync(join(tmpdir(),'darkfab-test-'));
  process.env.DATA_DIR=dir;
  const {db,row,run,transaction,importProjectTickets}=await import('./db.ts');
  try {
    assert.equal(Number(row('SELECT MAX(version) AS version FROM schema_migrations')?.version),4);
    const repo=join(dir,'repo');
    const project=run('INSERT INTO projects(name,repo_path) VALUES (?,?)','Test',repo).lastInsertRowid;
    assert.throws(()=>transaction(()=>{run('INSERT INTO tickets(project_id,title) VALUES (?,?)',Number(project),'Draft');throw Error('abort')}));
    assert.equal(Number(row('SELECT COUNT(*) AS count FROM tickets')?.count),0);
    transaction(()=>run('INSERT INTO tickets(project_id,title) VALUES (?,?)',Number(project),'Draft'));
    assert.equal(row('SELECT status FROM tickets')?.status,'draft');
    assert.equal(existsSync(join(repo,'.darkfab','tickets','DF-1.json')),true);
    assert.equal(row("SELECT name FROM sqlite_master WHERE type='table' AND name='tickets'"),undefined);
    execFileSync('git',['init','-b','main'],{cwd:repo});
    execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid','add','.darkfab/tickets/DF-1.json'],{cwd:repo});
    execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','Completed ticket'],{cwd:repo});
    const original=readFileSync(join(repo,'.darkfab','tickets','DF-1.json'),'utf8');
    run('DELETE FROM tickets WHERE id=?',1);
    rmSync(join(dir,'ticket-state','DF-1.json'));
    assert.equal(importProjectTickets(Number(project)),1);
    assert.equal(row('SELECT title FROM tickets WHERE id=?',1)?.title,'Draft');
    assert.equal(row('SELECT status FROM tickets WHERE id=?',1)?.status,'done');
    run("UPDATE tickets SET wait_reason='Imported' WHERE id=?",1);
    assert.equal(readFileSync(join(repo,'.darkfab','tickets','DF-1.json'),'utf8'),original);
  } finally { db.close(); rmSync(dir,{recursive:true,force:true}); }
});

test('Claude models come from the Models API when a key is set and fall back otherwise',async()=>{
  const { claudeModels, claudeFallbackModels } = await import('./models.ts');
  assert.deepEqual(await claudeModels({}),claudeFallbackModels);
  const ok=async()=>new Response(JSON.stringify({data:[{id:'claude-sonnet-9-9'},{id:'other'}]}));
  assert.deepEqual(await claudeModels({ANTHROPIC_API_KEY:'k'},ok as any),['claude-sonnet-9-9','opus','sonnet','haiku']);
});
