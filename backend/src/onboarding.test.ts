import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'darkfab-onboarding-'));
Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
const { app } = await import('./app.ts');
const { db } = await import('./db.ts');
after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

const state = async () => (await app.inject('/api/state')).json().onboarding;
const save = (payload: object) => app.inject({ method: 'PUT', url: '/api/onboarding', payload });
/** Starts the database again, as a server restart does, and reads the saved status. */
const restartedStatus = () => execFileSync(process.execPath, ['--import', 'tsx', '-e',
  "import('./backend/src/onboarding.ts').then(m => process.stdout.write(m.onboarding().status))"
], { cwd: new URL('../..', import.meta.url), env: process.env, encoding: 'utf8' });

test('a fresh installation opens the guide and keeps its progress across restarts', async () => {
  assert.deepEqual(await state(), { status: 'pending', step: 'provider', skipped: [], project_id: 0 });
  assert.equal((await save({ step: 'team', skipped: ['provider', 'project', 'project'] })).statusCode, 200);
  assert.deepEqual(await state(), { status: 'pending', step: 'team', skipped: ['provider', 'project'], project_id: 0 });
  assert.equal(restartedStatus(), 'pending');
  await save({ status: 'completed' });
  assert.equal(restartedStatus(), 'completed');
});

test('invalid progress is rejected and unknown projects are not reported', async () => {
  assert.equal((await save({ step: 'nowhere' })).statusCode, 400);
  assert.equal((await save({ unknown: true })).statusCode, 400);
  await save({ project_id: 999 });
  assert.equal((await state()).project_id, 0);
});

test('an installation from before the guide does not open it', () => {
  db.exec('DROP TABLE onboarding');
  assert.equal(restartedStatus(), 'dismissed');
});
