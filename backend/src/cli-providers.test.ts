import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeAgent } from './agents.ts';
import { redact, geminiArgs, opencodeArgs, opencodeEnv, geminiStatus, opencodeStatus } from './cli-providers.ts';

const report = JSON.stringify({ outcome: 'pass', summary: 'done', evidence: ['e'], questions: [], conflicts: [] });
function stub(name: string, body: string) {
  const dir = mkdtempSync(join(tmpdir(), 'stub-'));
  writeFileSync(join(dir, name), `#!/usr/bin/env node\n${body}`); chmodSync(join(dir, name), 0o755);
  return dir;
}
async function withPath<T>(dir: string, env: Record<string, string>, fn: () => Promise<T>) {
  const saved = { PATH: process.env.PATH, ...Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]])) };
  process.env.PATH = `${dir}:${process.env.PATH}`; Object.assign(process.env, env);
  try { return await fn(); } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}
const base = (provider: string, logs: string[], extra: object = {}) => ({ role: 'implement' as const, provider, model: 'm1', prompt: 'do it', cwd: tmpdir(), signal: new AbortController().signal, log: (m: string) => logs.push(m), timeout: 10000, ...extra });

test('gemini headless run streams output, parses report and logs usage', async () => {
  const dir = stub('gemini', `
const args=process.argv.slice(2);let input='';process.stdin.on('data',d=>input+=d).on('end',()=>{
console.log(JSON.stringify({type:'init'}));
console.log(JSON.stringify({type:'message',role:'assistant',content:${JSON.stringify(report)}}));
console.log(JSON.stringify({type:'result',status:'success',stats:{input_tokens:3,output_tokens:4,total_tokens:7}}));
if(!args.includes('--model')||!args.includes('m1')||!args.includes('yolo')||!input.includes('do it'))process.exit(9);});`);
  const logs: string[] = [];
  const out = await withPath(dir, {}, () => executeAgent(base('gemini', logs)));
  assert.equal(out.outcome, 'pass'); assert.ok(logs.some(l => l.startsWith('usage: tokens in=3')));
});
test('gemini quota and auth errors are classified, never silent, and keys are redacted', async () => {
  const dir = stub('gemini', `console.log(JSON.stringify({type:'error',message:'429 quota exceeded for key sk-abcdefghijklmnop1234 SECRETKEY123'}));process.exit(1);`);
  const logs: string[] = [];
  const out = await withPath(dir, { GEMINI_API_KEY: 'SECRETKEY123' }, () => executeAgent(base('gemini', logs)));
  assert.equal(out.outcome, 'blocked'); assert.equal(out.errorType, 'quota');
  assert.ok(!out.summary.includes('SECRETKEY123') && !out.summary.includes('sk-abcdef'));
  assert.ok(!logs.join('\n').includes('SECRETKEY123'));
  const auth = stub('gemini', `console.error('Please login: unauthorized 401');process.exit(1);`);
  const a = await withPath(auth, {}, () => executeAgent(base('gemini', [])));
  assert.equal(a.errorType, 'auth');
});
test('unknown model yields model error without substituting another', async () => {
  const dir = stub('opencode', `console.log(JSON.stringify({type:'error',error:{data:{message:'Model not found: x/y'}}}));process.exit(1);`);
  const out = await withPath(dir, {}, () => executeAgent(base('opencode', [], { model: 'x/y' })));
  assert.equal(out.errorType, 'model'); assert.match(out.summary, /Model not found/);
});
test('opencode headless run passes model and permissions and parses text events', async () => {
  const dir = stub('opencode', `
const a=process.argv.slice(2);const perm=JSON.parse(process.env.OPENCODE_PERMISSION);
if(a[0]!=='run'||a[a.indexOf('--model')+1]!=='anthropic/x'||perm.edit!=='allow'||!a.at(-1).includes('do it'))process.exit(9);
console.log(JSON.stringify({type:'text',part:{text:${JSON.stringify(report)}}}));
console.log(JSON.stringify({type:'step_finish',part:{tokens:{input:5,output:6},cost:0.01}}));`);
  const logs: string[] = [];
  const out = await withPath(dir, {}, () => executeAgent(base('opencode', logs, { model: 'anthropic/x' })));
  assert.equal(out.outcome, 'pass'); assert.ok(logs.some(l => l.includes('usage: tokens in=5')));
});
test('read-only roles deny edits for opencode and are told so for gemini', async () => {
  assert.equal(JSON.parse(opencodeEnv('test').OPENCODE_PERMISSION!).edit, 'deny');
  const dir = stub('gemini', `let i='';process.stdin.on('data',d=>i+=d).on('end',()=>{console.log(JSON.stringify({type:'message',role:'assistant',content:i.includes('read-only')?${JSON.stringify(report)}:'no'}))});`);
  const out = await withPath(dir, {}, () => executeAgent(base('gemini', [], { role: 'review' })));
  assert.equal(out.outcome, 'pass');
});
test('timeout and cancellation stop the process', async () => {
  const dir = stub('gemini', `setInterval(()=>{},1000);`);
  const t = Date.now();
  const timed = await withPath(dir, {}, () => executeAgent(base('gemini', [], { timeout: 300 })));
  assert.equal(timed.outcome, 'blocked'); assert.ok(Date.now() - t < 8000);
  const c = new AbortController(); setTimeout(() => c.abort(), 200);
  const cancelled = await withPath(dir, {}, () => executeAgent(base('gemini', [], { signal: c.signal })));
  assert.match(cancelled.summary, /cancelled/);
});
test('missing executable is reported as prerequisite', async () => {
  const out = await withPath(mkdtempSync(join(tmpdir(), 'empty-')), { PATH: '/nonexistent' }, () => executeAgent(base('opencode', [])));
  assert.equal(out.errorType, 'prerequisite');
});
test('invalid report is not treated as success', async () => {
  const dir = stub('gemini', `console.log(JSON.stringify({type:'message',role:'assistant',content:'no json here'}));`);
  const out = await withPath(dir, {}, () => executeAgent(base('gemini', [])));
  assert.equal(out.outcome, 'blocked');
});
test('status: gemini auth via key or cached login; opencode models discovered dynamically', async () => {
  const home = mkdtempSync(join(tmpdir(), 'home-'));
  const run: any = async () => ({ code: 0, stdout: '0.1.0\n', stderr: '' });
  assert.equal((await geminiStatus({}, home, run)).authenticated, false);
  assert.equal((await geminiStatus({ GEMINI_API_KEY: 'k' }, home, run)).authenticated, true);
  mkdirSync(join(home, '.gemini')); writeFileSync(join(home, '.gemini', 'oauth_creds.json'), '{}');
  assert.equal((await geminiStatus({}, home, run)).authenticated, true);
  const oc: any = async (_b: string, args: string[]) => ({ code: 0, stdout: args[0] === 'models' ? 'anthropic/a\nopenai/b\n' : '1.0\n', stderr: '' });
  const s = await opencodeStatus({}, oc);
  assert.deepEqual(s.models, ['anthropic/a', 'openai/b']); assert.equal(s.authenticated, true);
});
test('redact and args helpers', () => {
  assert.equal(redact('x tok123456789 y', { MY_TOKEN: 'tok123456789' }), 'x [redacted] y');
  assert.deepEqual(geminiArgs({ model: '' }).includes('--model'), false);
  assert.deepEqual(opencodeArgs({ model: 'a/b', prompt: '' }), ['run', '--format', 'json', '--model', 'a/b']);
});
