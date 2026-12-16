import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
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
if(a[0]!=='run'||a[a.indexOf('--model')+1]!=='anthropic/x'||perm.edit!=='allow'||!require('fs').readFileSync(0,'utf8').includes('do it'))process.exit(9);
console.log(JSON.stringify({type:'text',part:{text:${JSON.stringify(report)}}}));
console.log(JSON.stringify({type:'step_finish',part:{tokens:{input:5,output:6},cost:0.01}}));`);
  const logs: string[] = [];
  const out = await withPath(dir, {}, () => executeAgent(base('opencode', logs, { model: 'anthropic/x' })));
  assert.equal(out.outcome, 'pass'); assert.ok(logs.some(l => l.includes('usage: tokens in=5')));
});
test('read-only roles deny edits for opencode and are told so for gemini', async () => {
  assert.equal(JSON.parse(opencodeEnv('test').OPENCODE_PERMISSION!).edit, 'deny');
  const dir = stub('gemini', `let i='';process.stdin.on('data',d=>i+=d).on('end',()=>{console.log(JSON.stringify({type:'message',role:'assistant',content:i.includes('read-only')?${JSON.stringify(report)}:'no'}))});`);
  const out = await withPath(dir, {}, () => executeAgent(base('gemini', [], { role: 'review', cwd: repo() })));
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
  assert.equal((await geminiStatus({ GEMINI_API_KEY: 'k' }, home, run, async () => new Response('{}'))).authenticated, true);
  mkdirSync(join(home, '.gemini')); writeFileSync(join(home, '.gemini', 'oauth_creds.json'), '{}');
  assert.equal((await geminiStatus({}, home, run)).authenticated, true);
  const oc: any = async (_b: string, args: string[]) => ({ code: 0, stdout: args[0] === 'models' ? 'anthropic/a\nopenai/b\n' : '1.0\n', stderr: '' });
  const s = await opencodeStatus({}, oc);
  assert.deepEqual(s.models, ['anthropic/a', 'openai/b']); assert.equal(s.authenticated, true);
});
test('redact and args helpers', () => {
  assert.equal(redact('x tok123456789 y', { MY_TOKEN: 'tok123456789' }), 'x [redacted] y');
  assert.deepEqual(geminiArgs({ model: '', role: 'implement' }).includes('--model'), false);
  assert.deepEqual(opencodeArgs({ model: 'a/b' }), ['run', '--format', 'json', '--model', 'a/b']);
});

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd });
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'repo-'));
  git(dir, 'init', '-q'); writeFileSync(join(dir, 'a.txt'), 'one'); git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'init');
  return dir;
}
const reply = (provider: string, text: string) => `console.log(JSON.stringify(${provider === 'gemini'
  ? `{type:'message',role:'assistant',content:${JSON.stringify(text)}}` : `{type:'text',part:{text:${JSON.stringify(text)}}}`}));`;

for (const provider of ['gemini', 'opencode']) {
  test(`${provider}: a read-only role that writes through the shell is rejected`, async () => {
    const dir = stub(provider, `if(process.argv[2]==='models')process.exit(1);
require('fs').writeFileSync('a.txt','changed');${reply(provider, report)}`);
    const cwd = repo();
    const out = await withPath(dir, {}, () => executeAgent(base(provider, [], { role: 'review', cwd })));
    assert.equal(out.outcome, 'blocked'); assert.match(out.summary, /read-only review role changed files/);
    assert.equal(readFileSync(join(cwd, 'a.txt'), 'utf8'), 'one');
    const writer = await withPath(dir, {}, () => executeAgent(base(provider, [], { cwd: repo() })));
    assert.equal(writer.outcome, 'pass');
  });
  test(`${provider}: credentials are redacted from successful reports`, async () => {
    const secret = 'SECRETKEY123';
    const leak = JSON.stringify({ outcome: 'pass', summary: secret, evidence: [secret], questions: [secret], conflicts: [`stored-oauth-value-1 ${secret}`] });
    const home = mkdtempSync(join(tmpdir(), 'home-'));
    mkdirSync(join(home, '.gemini')); writeFileSync(join(home, '.gemini', 'oauth_creds.json'), '{"access_token":"stored-oauth-value-1"}');
    const dir = stub(provider, `if(process.argv[2]==='models')process.exit(1);${reply(provider, leak)}`);
    const logs: string[] = [];
    const out = await withPath(dir, { GEMINI_API_KEY: secret, HOME: home }, () => executeAgent(base(provider, logs)));
    assert.equal(out.outcome, 'pass');
    assert.ok(!(JSON.stringify(out) + logs.join('\n')).match(/SECRETKEY123|stored-oauth/));
  });
}
test('gemini: read-only roles get the deny policy, split fragments are joined and redacted', async () => {
  assert.ok(geminiArgs({ model: '', role: 'test' }).includes('--admin-policy'));
  assert.ok(!geminiArgs({ model: '', role: 'implement' }).includes('--admin-policy'));
  assert.ok(geminiArgs({ model: '', role: 'implement' }).includes('--skip-trust'));
  const part = (content: string) => `console.log(JSON.stringify({type:'message',role:'assistant',delta:true,content:${JSON.stringify(content)}}));`;
  const dir = stub('gemini', `console.log(JSON.stringify({type:'error',severity:'warning',message:'loop'}));
${part('key SECRET')}${part('KEY123\n')}console.log(JSON.stringify({type:'tool_use',tool_name:'x'}));${part(report.slice(0, 20))}${part(report.slice(20))}`);
  const logs: string[] = [];
  const out = await withPath(dir, { GEMINI_API_KEY: 'SECRETKEY123' }, () => executeAgent(base('gemini', logs)));
  assert.equal(out.outcome, 'pass'); assert.ok(logs.includes('key [redacted]'));
});
test('real CLI authentication messages are classified as auth', async () => {
  for (const message of ['[API Error: API key not valid. Please pass a valid API key.]', 'Please set an Auth method in your settings.json']) {
    const dir = stub('gemini', `console.error(${JSON.stringify(message)});process.exit(41);`);
    assert.equal((await withPath(dir, {}, () => executeAgent(base('gemini', [])))).errorType, 'auth');
  }
});
test('opencode: a typed model that is not listed fails explicitly', async () => {
  const dir = stub('opencode', `if(process.argv[2]==='models')console.log('a/b');else process.exit(9);`);
  const out = await withPath(dir, {}, () => executeAgent(base('opencode', [], { model: 'a/missing' })));
  assert.equal(out.errorType, 'model'); assert.match(out.summary, /Model unavailable: a\/missing/);
});
test('gemini: models are discovered with an API key', async () => {
  const run: any = async () => ({ code: 0, stdout: '1\n', stderr: '' });
  const request: any = async () => new Response(JSON.stringify({ models: [{ name: 'models/gemini-x', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-embed', supportedGenerationMethods: ['embedContent'] }] }));
  assert.deepEqual((await geminiStatus({ GEMINI_API_KEY: 'k' }, tmpdir(), run, request)).models, ['gemini-x']);
});

for (const provider of ['gemini', 'opencode']) {
  test(`${provider}: a read-only role cannot modify untracked files or move refs of a linked worktree`, async () => {
    const main = repo(), cwd = join(mkdtempSync(join(tmpdir(), 'linked-')), 'wt');
    git(main, 'worktree', 'add', '-q', '-b', 'ticket', cwd);
    writeFileSync(join(cwd, 'new.txt'), 'before');
    const head = () => String(git(main, 'rev-parse', 'ticket'));
    const start = head();
    const run = (script: string) => withPath(stub(provider, `if(process.argv[2]==='models')process.exit(1);${script}${reply(provider, report)}`), {},
      () => executeAgent(base(provider, [], { role: 'review', cwd })));
    for (const script of [`require('fs').writeFileSync('new.txt','after');`,
      `require('child_process').execSync('git -c user.name=t -c user.email=t@t commit -q --allow-empty -m x');`]) {
      const out = await run(script);
      assert.equal(out.outcome, 'blocked'); assert.match(out.summary, /disposable copy and discarded/);
      assert.equal(readFileSync(join(cwd, 'new.txt'), 'utf8'), 'before'); assert.equal(head(), start);
    }
    // The copy carries uncommitted work and the worktree's branch, so reviews see the real state.
    const seen = await run(`const x=require('child_process');if(require('fs').readFileSync('new.txt','utf8')!=='before'||String(x.execSync('git branch --show-current')).trim()!=='ticket'||process.cwd()===${JSON.stringify(cwd)})process.exit(9);`);
    assert.equal(seen.outcome, 'pass');
    const absolute = await run(`require('fs').writeFileSync(${JSON.stringify(join(cwd, 'new.txt'))},'after');`);
    assert.equal(absolute.outcome, 'blocked'); assert.match(absolute.summary, /worktree changed during/);
  });
}

for (const provider of ['gemini', 'opencode']) {
  test(`${provider}: a read-only role cannot touch ignored files of the original worktree`, async () => {
    const cwd = repo(), ignored = join(cwd, 'deps', 'cache.txt');
    writeFileSync(join(cwd, '.gitignore'), 'deps/\n'); git(cwd, 'add', '.'); git(cwd, 'commit', '-qm', 'ignore');
    mkdirSync(join(cwd, 'deps')); writeFileSync(ignored, 'before');
    const run = (script: string) => withPath(stub(provider, `if(process.argv[2]==='models')process.exit(1);const fs=require('fs'),p=${JSON.stringify(ignored)};${script}${reply(provider, report)}`), {},
      () => executeAgent(base(provider, [], { role: 'review', cwd })));
    // Writing ignored files inside the disposable copy (build output, caches) stays allowed.
    assert.equal((await run(`fs.writeFileSync('deps/cache.txt','built');`)).outcome, 'pass');
    assert.equal(readFileSync(ignored, 'utf8'), 'before');
    for (const script of [
      `fs.writeFileSync(p,'after!');`,
      // Same size and restored mtime.
      `const s=fs.statSync(p);fs.writeFileSync(p,'AFTER!');fs.utimesSync(p,s.atime,s.mtime);`,
      `fs.writeFileSync(p+'.new','x');`,
      `fs.unlinkSync(p);`,
      // A write to both places must not be reported as discarded.
      `fs.writeFileSync('a.txt','changed');fs.writeFileSync(p,'again');`,
    ]) {
      const out = await run(script);
      assert.equal(out.outcome, 'blocked'); assert.match(out.summary, /worktree changed during.*deps\/cache\.txt/);
    }
  });
}
