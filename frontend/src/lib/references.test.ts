import test from 'node:test';
import assert from 'node:assert/strict';
import { createResolver, splitReferences } from './references.ts';
import type { Project, Ticket } from '../services/types.ts';

const projects = [
  { id: 1, name: 'DarkFab', key: 'DF', key_aliases: ['OLD'] },
  { id: 2, name: 'Other', key: 'OT', key_aliases: [] }
] as unknown as Project[];
const tickets = [
  { id: 10, project_id: 1, title: 'Ten', status: 'todo' },
  { id: 11, project_id: 2, title: 'Eleven', status: 'done' }
] as unknown as Ticket[];
const resolve = createResolver(projects, tickets);
const refs = (text: string) => splitReferences(text, resolve).filter(s => 'reference' in s).map(s => s.text);
const joined = (text: string) => splitReferences(text, resolve).map(s => s.text).join('');

test('links several references, including other projects and case-insensitive keys', () => {
  assert.deepEqual(refs('See DF-10, ot-11 and (DF-10).'), ['DF-10', 'ot-11', 'DF-10']);
});

test('old keys keep resolving through their alias', () => {
  assert.deepEqual(refs('Was OLD-10'), ['OLD-10']);
  const [segment] = splitReferences('OLD-10', resolve).filter(s => 'reference' in s) as any[];
  assert.equal(segment.reference.key, 'DF');
});

test('unknown ids, keys and mismatched projects stay plain text', () => {
  assert.deepEqual(refs('DF-99 XX-10 OT-10 DF-11 DF-0 DF-010'), []);
});

test('token boundaries', () => {
  assert.deepEqual(refs('XDF-10 DF-100 DF-10x DF-10_ DF-10-3 DF-10.5 foo/DF-10 @DF-10'), []);
  assert.deepEqual(refs('DF-10. DF-10! "DF-10"'), ['DF-10', 'DF-10', 'DF-10']);
});

test('code, links and URLs are left alone', () => {
  const text = 'a `DF-10` b ```\nDF-10\nx ``` c [DF-10](https://x.test/DF-10) d https://x.test/DF-10 e www.x.test/DF-10 <https://x.test/DF-10> f DF-10';
  assert.deepEqual(refs(text), ['DF-10']);
  assert.equal(joined(text), text);
});

test('an unclosed code fence protects the rest of the text', () => {
  for (const text of ['```\nDF-10', 'x\n~~~\nDF-10', '> ```\n> DF-10', '- ~~~\n  DF-10']) assert.deepEqual(refs(text), [], text);
});

test('fence characters in the middle of a line do not hide later references', () => {
  for (const text of ['Intro ~~~ emphasis ~~~ DF-10', 'x ~~~\nDF-10', 'x ```\nDF-10', 'a ``` b\n\nDF-10', '> quote ~~~ DF-10', '- item ~~~\n- DF-10']) {
    assert.deepEqual(refs(text), ['DF-10'], text);
    assert.equal(joined(text), text);
  }
});

test('display text is never altered', () => {
  const text = 'Line\n  DF-10\tand\nOT-11 `x`\n';
  assert.equal(joined(text), text);
});

test('tilde fences and reference-style links stay untouched', () => {
  for (const text of ['~~~\nDF-10\n~~~', 'a\n~~~js\nDF-10\n~~~\nb', '[DF-10][issue]', '[DF-10][]', '[issue]: https://x.test/DF-10']) {
    assert.deepEqual(refs(text), [], text);
    assert.equal(joined(text), text);
  }
  assert.deepEqual(refs('~~~\nx\n~~~\nDF-10'), ['DF-10']);
});

test('longer fences, indented code and shortcut reference links stay untouched', () => {
  assert.deepEqual(refs('````\n```\nDF-10\n```\nDF-10\n````\nafter'), []);
  assert.deepEqual(refs('para\n\n    DF-10\n\nDF-10'), ['DF-10']);
  assert.deepEqual(refs('See [DF-10] here\n\n[DF-10]: https://example.com'), []);
  assert.deepEqual(refs('[DF-10][] and [x]\n\n[df-10]: https://example.com'), []);
  assert.deepEqual(refs('Not defined [DF-10] and DF-10'), ['DF-10', 'DF-10']);
  assert.equal(joined('````\n```\nDF-10\n```\n````\n    DF-10\n[DF-10]\n[DF-10]: x'), '````\n```\nDF-10\n```\n````\n    DF-10\n[DF-10]\n[DF-10]: x');
});

test('fences inside blockquotes and lists and nested-bracket links stay untouched', () => {
  for (const text of ['> ~~~\n> DF-10\n> ~~~', '- ~~~\n  DF-10\n  ~~~', '1. ```\n   DF-10\n   ```', '> - ~~~\n>   DF-10\n>   ~~~', '[see [DF-10]](https://example.com)', '![a [DF-10]](x.png)']) {
    assert.deepEqual(refs(text), [], text);
    assert.equal(joined(text), text);
  }
  assert.deepEqual(refs('> ~~~\n> x\n> ~~~\n> DF-10'), ['DF-10']);
  assert.deepEqual(refs('[a](u) DF-10'), ['DF-10']);
});

test('double-backtick code and nested links stay untouched', () => {
  for (const text of ['``code ` DF-10``', '``\nDF-10 ` x\n``', '[see [nested [DF-10]]](https://example.com)', '[a [b [c DF-10]]](u)']) {
    assert.deepEqual(refs(text), [], text);
    assert.equal(joined(text), text);
  }
  assert.deepEqual(refs('``a ` b`` DF-10 and \\`DF-10'), ['DF-10', 'DF-10']);
});

test('references inside URLs of any scheme or form stay untouched', () => {
  for (const text of [
    'ftp://example.com/?ticket=DF-10', 'FTP://example.com/?ticket=DF-10', 'ssh://host/x?a=1&b=DF-10', 'git+ssh://host?DF-10',
    'file:///tmp/a?b=DF-10', 'mailto:a@b.test?subject=DF-10', 'urn:ticket:DF-10', 'example.com/?ticket=DF-10',
    'example.com?ticket=DF-10', 'localhost:3000/x#a=DF-10', '127.0.0.1:80/?t=DF-10', '//host.test/?t=DF-10',
    '/search?q=DF-10', '(../a?q=DF-10)', '#/board?q=DF-10'
  ]) {
    assert.deepEqual(refs(text), [], text);
    assert.equal(joined(text), text);
  }
  assert.deepEqual(refs('ftp://example.com/x DF-10, ref:DF-10 and/or DF-10? Yes.DF-11'), ['DF-10', 'DF-10', 'DF-10']);
});

test('web addresses that browsers normalize stay untouched', () => {
  for (const text of [
    'https:example?ticket=DF-10', 'HTTP:example?ticket=DF-10', 'https:/example?ticket=DF-10', 'https:\\\\example?ticket=DF-10',
    'ftp:example?ticket=DF-10', 'ws:example?ticket=DF-10', 'wss:example#DF-10'
  ]) {
    assert.deepEqual(refs(text), [], text);
    assert.equal(joined(text), text);
  }
  assert.deepEqual(refs('https: DF-10'), ['DF-10']);
});
