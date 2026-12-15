import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkAnswers, normalizeQuestions, formatAnswers, type StructuredQuestion } from './questions.ts';
import { valid } from './agents.ts';

const single = { id: 'q1', prompt: 'Choose', choices: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], mode: 'single', allowFreeText: true, required: true };
const multi = { id: 'q2', prompt: 'Pick', choices: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }], mode: 'multiple' };

test('questions accept legacy strings and structured objects with defaults', () => {
  const result = normalizeQuestions(['Plain?', multi])!;
  assert.equal(result[0], 'Plain?');
  assert.deepEqual({ ...(result[1] as StructuredQuestion) }, { ...multi, allowFreeText: false, required: true });
  assert.equal(valid({ outcome: 'blocked', summary: 's', evidence: [], questions: ['a', single], conflicts: [] }), true);
  assert.equal(valid({ outcome: 'blocked', summary: 's', evidence: [], questions: [{ id: 'q', prompt: 'p', choices: [], allowFreeText: false }], conflicts: [] }), false);
  assert.equal(normalizeQuestions([single, single]), undefined);
});

test('answers are validated for choices and cardinality', () => {
  const qs = normalizeQuestions([single, multi])!.filter(q => typeof q !== 'string') as StructuredQuestion[];
  assert.ok('error' in checkAnswers(qs, [{ id: 'q1', values: ['a', 'b'] }]));
  assert.ok('error' in checkAnswers(qs, [{ id: 'q1', values: ['zzz'] }]));
  assert.ok('error' in checkAnswers(qs, [{ id: 'nope', values: [] }]));
  assert.ok('error' in checkAnswers(qs, [{ id: 'q2', values: ['x'], text: 'free' }]));
  const ok = checkAnswers(qs, [{ id: 'q1', values: ['a'], text: ' more ' }, { id: 'q2', values: ['x', 'y'] }]);
  assert.ok('answers' in ok);
  assert.equal(formatAnswers(qs, (ok as any).answers), 'q1 | Choose | A | more\nq2 | Pick | X, Y');
});

test('answers endpoint stores comment and answers, and enforces run and required answers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-q-'));
  process.env.DATA_DIR = join(dir, 'data'); process.env.PROJECT_ROOT = join(dir, 'projects'); process.env.NODE_ENV = 'test';
  mkdirSync(process.env.PROJECT_ROOT);
  const { app } = await import('./index.ts');
  const { run, rows, json } = await import('./db.ts');
  try {
    const repo = join(dir, 'projects', 'p'); mkdirSync(repo, { recursive: true }); execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
    let r = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'P', repo_path: repo } });
    const projectId = r.json().id;
    r = await app.inject({ method: 'POST', url: '/api/tickets', payload: { project_id: projectId, title: 'T', desired_behavior: 'd', unacceptable_behavior: 'u' } });
    const id = r.json().id;
    const qs = normalizeQuestions([single, multi, 'Legacy?'])!;
    const runId = Number(run("INSERT INTO runs(ticket_id,role,provider,status,snapshot,result) VALUES (?,?,?,?,?,?)", id, 'clarify', 'claude', 'blocked', '{}', json({ outcome: 'blocked', questions: qs })).lastInsertRowid);
    const post = (payload: any) => app.inject({ method: 'POST', url: `/api/tickets/${id}/answers`, payload });
    assert.equal((await post({ runId, answers: [] })).statusCode, 409);
    run("UPDATE tickets SET status='draft',flag='question' WHERE id=?", id);
    let detail = (await app.inject({ method: 'GET', url: `/api/tickets/${id}` })).json();
    assert.equal(detail.question_set.run_id, runId); assert.equal(detail.question_set.questions.length, 2);
    assert.equal((await post({ runId: runId + 1, answers: [{ id: 'q1', values: ['a'] }] })).statusCode, 409);
    assert.equal((await post({ runId, answers: [{ id: 'q1', values: ['a', 'b'] }] })).statusCode, 400);
    assert.equal((await post({ runId, answers: [{ id: 'q1', values: ['a'] }], resubmit: 'yes' })).statusCode, 400);
    assert.equal((await post({ runId, answers: [{ id: 'q1', values: ['a'] }], resubmit: true })).statusCode, 400);
    assert.equal(rows('SELECT * FROM comments WHERE ticket_id=?', id).length, 0);
    assert.equal((await post({ runId, answers: [{ id: 'q1', values: ['b'], text: 'because' }] })).statusCode, 201);
    detail = (await app.inject({ method: 'GET', url: `/api/tickets/${id}` })).json();
    assert.deepEqual(detail.question_set.answers, [{ id: 'q1', values: ['b'], text: 'because' }]);
    assert.equal(detail.comments.at(-1).body, 'q1 | Choose | B | because');
    assert.equal(detail.comments.at(-1).author_kind, 'human');
    assert.equal(detail.flag, 'question');
    await app.inject({ method: 'PUT', url: '/api/settings', payload: { paused: true } });
    assert.equal((await post({ runId, answers: [{ id: 'q2', values: ['x', 'y'] }], resubmit: true })).statusCode, 201);
    detail = (await app.inject({ method: 'GET', url: `/api/tickets/${id}` })).json();
    assert.equal(detail.status, 'ready_check'); assert.equal(detail.question_set, null);
    assert.equal(detail.comments.at(-1).body, 'q2 | Pick | X, Y');
  } finally { await app.close(); }
});
