import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classify } from './process.ts';
import { valid } from './agents.ts';

test('agent results require the complete decision shape', () => {
  assert.equal(valid({outcome:'pass',summary:'verified',evidence:['test output'],questions:[],conflicts:[]}),true);
  assert.equal(valid({outcome:'pass',summary:'looks okay'}),false);
  assert.equal(valid({outcome:'approved',summary:'verified',evidence:[],questions:[],conflicts:[]}),false);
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
  const {db,row,run,transaction}=await import('./db.ts');
  try {
    assert.equal(Number(row('SELECT MAX(version) AS version FROM schema_migrations')?.version),3);
    const repo=join(dir,'repo');
    const project=run('INSERT INTO projects(name,repo_path) VALUES (?,?)','Test',repo).lastInsertRowid;
    assert.throws(()=>transaction(()=>{run('INSERT INTO tickets(project_id,title) VALUES (?,?)',Number(project),'Draft');throw Error('abort')}));
    assert.equal(Number(row('SELECT COUNT(*) AS count FROM tickets')?.count),0);
    transaction(()=>run('INSERT INTO tickets(project_id,title) VALUES (?,?)',Number(project),'Draft'));
    assert.equal(row('SELECT status FROM tickets')?.status,'draft');
    assert.equal(existsSync(join(repo,'.darkfab','tickets','DF-1.json')),true);
    assert.equal(row("SELECT name FROM sqlite_master WHERE type='table' AND name='tickets'"),undefined);
  } finally { db.close(); rmSync(dir,{recursive:true,force:true}); }
});
