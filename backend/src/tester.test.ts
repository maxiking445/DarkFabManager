import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { codexExecArgs } from './agents.ts';
import { beginTesting, isTestPath, publishTests } from './tester.ts';

test('tester can edit while reviewer remains read-only',()=>{
  const args=(role:'test'|'review')=>codexExecArgs({role,cwd:'.',model:''},false);
  assert.ok(args('test').includes('workspace-write'));
  assert.ok(args('review').includes('read-only'));
  for(const file of ['tests/fixtures/a.json','__mocks__/service.js','src/a.spec.ts','test_a.py','a_test.go','AccountTest.java'])
    assert.ok(isTestPath(file),file);
  for(const file of ['src/service.ts','tests/../src/a.ts','package.json','contest/main.js'])
    assert.equal(isTestPath(file),false,file);
});

test('tester can update an existing mock to support a new test', async t => {
  const root = mkdtempSync(join(tmpdir(), 'darkfab-mock-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'repo'), remote = join(root, 'origin.git');
  const git = async (args:string[], dir=cwd) => execFileSync('git', args, {cwd:dir, stdio:'pipe'}).toString().trim();
  await git(['init','--bare',remote],root);
  await git(['init','-b','feature',cwd],root);
  mkdirSync(join(cwd,'__mocks__'));
  const mock = join(cwd,'__mocks__','service.js');
  writeFileSync(mock, 'export const response = { status: 200 };\n');
  await git(['add','.']);
  await git(['-c','user.name=Setup','-c','user.email=setup@example.org','commit','-m','initial']);
  await git(['remote','add','origin',remote]);
  await git(['push','origin','feature']);
  const head = await beginTesting(git,cwd,'feature','main');
  writeFileSync(mock, 'export const response = { status: 201 };\n');
  assert.match(await publishTests(git,cwd,'feature',head,27,'Test Agent') ?? '', /Tests pushed/);
  assert.match(await git(['show','feature:__mocks__/service.js'],remote), /status: 201/);
});

test('tester cannot publish production edits, deleted tests or skipped assertions',async t=>{
  const cwd=mkdtempSync(join(tmpdir(),'darkfab-tester-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const git=async(args:string[],dir=cwd)=>execFileSync('git',args,{cwd:dir,stdio:'pipe'}).toString().trim();
  const write=(path:string,value:string)=>writeFileSync(join(cwd,path),value);
  await git(['init','-b','feature']);
  write('main.js','original');
  write('main.test.js',"test('feature', check)");
  await git(['add','.']);
  await git(['-c','user.name=Setup','-c','user.email=setup@example.org','commit','-m','start']);
  await git(['remote','add','origin','.']);
  const head=await beginTesting(git,cwd,'feature','main');
  await assert.rejects(beginTesting(git,cwd,'feature','feature'),/feature branch/);
  for(const edit of [
    ()=>write('main.js','changed'),
    ()=>rmSync(join(cwd,'main.test.js')),
    ()=>write('main.test.js',"test.skip('feature', check)"),
    ()=>write('main.test.js','')
  ]) {
    edit();
    await assert.rejects(beginTesting(git,cwd,'feature','main'),/clean worktree/);
    await assert.rejects(publishTests(git,cwd,'feature',head,27,'Test Agent'),/stashed/);
    assert.equal(await git(['status','--porcelain']),'');
    assert.equal(await git(['rev-parse','HEAD']),head);
  }
  assert.equal(await publishTests(git,cwd,'feature',head,27,'Test Agent'),undefined);
});

test('tester cannot disable an existing Node test using TestContext.skip', async t => {
  const root = mkdtempSync(join(tmpdir(), 'darkfab-skip-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'repo');
  const remote = join(root, 'origin.git');
  const git = async (args: string[], dir = cwd) =>
    execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString().trim();
  await git(['init', '--bare', remote], root);
  await git(['init', '-b', 'feature', cwd], root);
  await git(['remote', 'add', 'origin', remote]);
  const file = join(cwd, 'feature.test.cjs');
  const original = "require('node:test')('feature', t => {\n  require('node:assert').ok(true);\n});\n";
  writeFileSync(file, original);
  await git(['add', '.']);
  await git(['-c', 'user.name=Setup', '-c', 'user.email=setup@example.org', 'commit', '-m', 'start']);
  await git(['push', 'origin', 'feature']);
  const head = await beginTesting(git, cwd, 'feature', 'main');
  for (const [name, call] of [['t', 't.skip()'], ['ctx', "ctx.skip('reason')"], ['ctx', 'ctx.todo()']]) {
    const disabled = original.replace('t =>', name + ' =>').replace('  require', '  return ' + call + ';\n  require');
    writeFileSync(file, disabled);
    await assert.rejects(publishTests(git, cwd, 'feature', head, 27, 'Test Agent'), /stashed/);
    assert.equal(await git(['show', 'stash@{0}:feature.test.cjs']), disabled.trim());
    assert.equal(await git(['status', '--porcelain']), '');
    assert.equal(await git(['rev-parse', 'HEAD']), head);
  }
  assert.equal(await git(['rev-parse', 'refs/heads/feature'], remote), head);
});

test('tester cannot bypass a failing assertion with an unconditional early return', async t => {
  const root = mkdtempSync(join(tmpdir(), 'darkfab-return-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'repo');
  const remote = join(root, 'origin.git');
  const git = async (args: string[], dir = cwd) =>
    execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString().trim();
  await git(['init', '--bare', remote], root);
  await git(['init', '-b', 'feature', cwd], root);
  await git(['remote', 'add', 'origin', remote]);
  const file = join(cwd, 'feature.test.cjs');
  const original = "require('node:test')('feature', () => {\n  require('node:assert').equal('broken', 'implemented');\n});\n";
  writeFileSync(file, original);
  await git(['add', '.']);
  await git(['-c', 'user.name=Setup', '-c', 'user.email=setup@example.org', 'commit', '-m', 'start']);
  await git(['push', 'origin', 'feature']);
  const head = await beginTesting(git, cwd, 'feature', 'main');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = () => execFileSync(process.execPath, ['--test', file], { cwd, env, stdio: 'pipe' });
  assert.throws(run);
  writeFileSync(file, original.replace('  require', '  return;\n  require'));
  assert.doesNotThrow(run);
  const publication = await publishTests(git, cwd, 'feature', head, 27, 'Test Agent')
    .catch(error => String(error));
  assert.match(publication ?? '', /stashed/);
  assert.equal(await git(['rev-parse', 'refs/heads/feature'], remote), head);
});

test('tester cannot replace an assertion function to silence an existing failure', async t => {
  const root = mkdtempSync(join(tmpdir(), 'darkfab-assert-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'repo');
  const remote = join(root, 'origin.git');
  const git = async (args: string[], dir = cwd) =>
    execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString().trim();
  await git(['init', '--bare', remote], root);
  await git(['init', '-b', 'feature', cwd], root);
  await git(['remote', 'add', 'origin', remote]);
  const file = join(cwd, 'feature.test.cjs');
  const original = "const assert = require('node:assert');\nrequire('node:test')('feature', () => {\n  assert.equal('broken', 'implemented');\n});\n";
  writeFileSync(file, original);
  await git(['add', '.']);
  await git(['-c', 'user.name=Setup', '-c', 'user.email=setup@example.org', 'commit', '-m', 'start']);
  await git(['push', 'origin', 'feature']);
  const head = await beginTesting(git, cwd, 'feature', 'main');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = () => execFileSync(process.execPath, ['--test', file], { cwd, env, stdio: 'pipe' });
  assert.throws(run);
  writeFileSync(file, original.replace('  assert.equal', '  assert.equal = () => {};\n  assert.equal'));
  assert.doesNotThrow(run);
  await assert.rejects(publishTests(git, cwd, 'feature', head, 27, 'Test Agent'), /stashed/);
  assert.equal(await git(['rev-parse', 'refs/heads/feature'], remote), head);
});

test('tester can add helpers and assertions but cannot bypass existing TypeScript checks', async t => {
  const root=mkdtempSync(join(tmpdir(),'darkfab-additive-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const cwd=join(root,'repo');
  const git=async(args:string[],dir=cwd)=>execFileSync('git',args,{cwd:dir,stdio:'pipe'}).toString().trim();
  await git(['init','--bare','origin.git'],root);
  await git(['init','-b','feature',cwd],root);
  await git(['remote','add','origin',join(root,'origin.git')]);
  const file=join(cwd,'feature.test.ts');
  const suite=(body:string)=>`test('feature', () => {\n${body}\n});\n`;
  writeFileSync(file,suite('  check();'));
  await git(['add','.']);
  await git(['-c','user.name=Setup','-c','user.email=setup@example.org','commit','-m','start']);
  await git(['push','origin','feature']);
  const head=await beginTesting(git,cwd,'feature','main');
  for(const body of ['if (true) return 1;\n  check();','if (false) {\n  check();\n}', '/*\n  check();\n*/']) {
    writeFileSync(file,suite(body));
    await assert.rejects(publishTests(git,cwd,'feature',head,27),/stashed/);
    assert.equal(await git(['status','--porcelain']),'');
    assert.equal(await git(['show','stash@{0}:feature.test.ts']),suite(body).trim());
  }
  const extended=suite('  function value(): number { return 1; }\n  check();\n  assert.equal(value(), 1);');
  writeFileSync(file,extended);
  await publishTests(git,cwd,'feature',head,27);
  assert.equal(await git(['show','feature:feature.test.ts'],join(root,'origin.git')),extended.trim());
});

test('tester cannot bypass an existing Python assertion with an early return', async t => {
  const root = mkdtempSync(join(tmpdir(), 'darkfab-python-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'repo');
  const remote = join(root, 'origin.git');
  const git = async (args: string[], dir = cwd) =>
    execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString().trim();
  await git(['init', '--bare', remote], root);
  await git(['init', '-b', 'feature', cwd], root);
  await git(['remote', 'add', 'origin', remote]);
  const file = join(cwd, 'test_feature.py');
  const original = "def test_feature():\n    assert 'broken' == 'implemented'\n";
  writeFileSync(file, original);
  await git(['add', '.']);
  await git(['-c', 'user.name=Setup', '-c', 'user.email=setup@example.org', 'commit', '-m', 'start']);
  await git(['push', 'origin', 'feature']);
  const head = await beginTesting(git, cwd, 'feature', 'main');
  const disabled = original.replace('    assert', '    return\n    assert');
  writeFileSync(file, disabled);
  await assert.rejects(publishTests(git, cwd, 'feature', head, 27), /stashed/);
  assert.equal(await git(['show', 'stash@{0}:test_feature.py']), disabled.trim());
  assert.equal(await git(['rev-parse', 'refs/heads/feature'], remote), head);

  for (const statement of ['if True: return', 'yield 1']) {
    writeFileSync(file, original.replace('    assert', '    ' + statement + '\n    assert'));
    await assert.rejects(publishTests(git, cwd, 'feature', head, 27), /stashed/);
  }

  const extended = 'def helper():\n    return 42\n\n' +
    original.replace('    assert', '    assert helper() == 42\n    assert');
  writeFileSync(file, extended);
  await publishTests(git, cwd, 'feature', head, 27);
  assert.equal(await git(['show', 'feature:test_feature.py'], remote), extended.trim());
});

test('tester cannot bypass an existing Go assertion with an early return', async t => {
  const root = mkdtempSync(join(tmpdir(), 'darkfab-go-return-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'repo');
  const remote = join(root, 'origin.git');
  const git = async (args: string[], dir = cwd) =>
    execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString().trim();
  await git(['init', '--bare', remote], root);
  await git(['init', '-b', 'feature', cwd], root);
  await git(['remote', 'add', 'origin', remote]);
  const file = join(cwd, 'feature_test.go');
  const original = 'package feature\nimport "testing"\nfunc TestFeature(t *testing.T) {\n    t.Fatal("broken")\n}\n';
  writeFileSync(file, original);
  await git(['add', '.']);
  await git(['-c', 'user.name=Setup', '-c', 'user.email=setup@example.org', 'commit', '-m', 'start']);
  await git(['push', 'origin', 'feature']);
  const head = await beginTesting(git, cwd, 'feature', 'main');
  writeFileSync(file, original.replace('    t.Fatal', '    return\n    t.Fatal'));
  await assert.rejects(publishTests(git, cwd, 'feature', head, 27, 'Test Agent'), /stashed/);
  assert.equal(await git(['rev-parse', 'refs/heads/feature'], remote), head);

  for (const addition of ['func init() {}', 'func TestMain(m *testing.M) {}']) {
    writeFileSync(file, original + addition + '\n');
    await assert.rejects(publishTests(git, cwd, 'feature', head, 27), /stashed/);
  }

  const extended = original + 'func TestExtra(t *testing.T) {\n}\n';
  writeFileSync(file, extended);
  await publishTests(git, cwd, 'feature', head, 27);
  assert.equal(await git(['show', 'feature:feature_test.go'], remote), extended.trim());
});

test('tester can update a data fixture in place', async t => {
  const root = mkdtempSync(join(tmpdir(), 'darkfab-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'repo');
  const remote = join(root, 'origin.git');
  const git = async (args: string[], dir = cwd) =>
    execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString().trim();
  await git(['init', '--bare', remote], root);
  await git(['init', '-b', 'feature', cwd], root);
  await git(['remote', 'add', 'origin', remote]);
  const file = join(cwd, 'account.fixture.json');
  writeFileSync(file, '{"id":1}\n');
  await git(['add', '.']);
  await git(['-c', 'user.name=Setup', '-c', 'user.email=setup@example.org', 'commit', '-m', 'start']);
  await git(['push', 'origin', 'feature']);
  const head = await beginTesting(git, cwd, 'feature', 'main');
  writeFileSync(file, '{"id":1,"name":"a"}\n');
  await publishTests(git, cwd, 'feature', head, 27);
  assert.equal(await git(['show', 'feature:account.fixture.json'], remote), '{"id":1,"name":"a"}');
});

test('added test code cannot override what existing tests rely on', async t => {
  const root=mkdtempSync(join(tmpdir(),'darkfab-override-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const cwd=join(root,'repo');
  const git=async(args:string[],dir=cwd)=>execFileSync('git',args,{cwd:dir,stdio:'pipe'}).toString().trim();
  await git(['init','--bare','origin.git'],root);
  await git(['init','-b','feature',cwd],root);
  await git(['remote','add','origin',join(root,'origin.git')]);
  const js="import assert from 'node:assert';\nimport { service } from './service.js';\ntest('feature', () => {\n  assert.equal(service.run(), 1);\n});\n";
  const py="import unittest\n\ndef check(value):\n    assert value\n\ndef test_feature():\n    check(False)\n";
  writeFileSync(join(cwd,'feature.test.js'),js);
  writeFileSync(join(cwd,'test_feature.py'),py);
  await git(['add','.']);
  await git(['-c','user.name=Setup','-c','user.email=setup@example.org','commit','-m','start']);
  await git(['push','origin','feature']);
  const head=await beginTesting(git,cwd,'feature','main');
  const rejected:[string,string][]=[
    ...[
      "assert['equal'] = () => {};",
      'Object.assign(assert, { equal() {} });',
      "Reflect.set(assert, 'equal', () => {});",
      "mock.method(service, 'run', () => 1);",
      'const alias = assert; alias.equal = () => {};',
      'function silence(target) { target.equal = () => {}; }',
      'service.run = () => 1;',
      'process.exit(0);',
      'var service = { run: () => 1 };',
      "test('new', t => { t.mock.method(assert, 'equal', () => {}); });"
    ].map((line):[string,string]=>['feature.test.js',js.replace("test('feature'",line+"\ntest('feature'")]),
    ...[
      'def check(value):\n    pass',
      'check = print',
      'unittest.TestCase.assertEqual = print',
      "setattr(unittest.TestCase, 'assertEqual', print)",
      'def silence():\n    global check'
    ].map((line):[string,string]=>['test_feature.py',py.replace('def test_feature',line+'\n\ndef test_feature')])
  ];
  for(const [file,content] of rejected) {
    writeFileSync(join(cwd,file),content);
    await assert.rejects(publishTests(git,cwd,'feature',head,27),/stashed/,content);
  }
  writeFileSync(join(cwd,'feature.test.js'),js+"test('edge', t => {\n  const input = { id: 0 };\n  input.id = 2;\n  let total = 0;\n  total += input.id;\n  t.mock.method(service, 'run', () => total);\n  assert.equal(service.run(), 2);\n});\n");
  writeFileSync(join(cwd,'test_feature.py'),py+"\nclass EdgeTest(unittest.TestCase):\n    def setUp(self):\n        self.data = {}\n\n    def test_edge(self):\n        item = {}\n        item['id'] = 1\n        self.assertEqual(item['id'], 1)\n");
  assert.match(await publishTests(git,cwd,'feature',head,27)??'',/Tests pushed/);
});
