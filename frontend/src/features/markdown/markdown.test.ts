import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { createResolver } from '../../lib/references.ts';
import type { Project, Ticket } from '../../services/types.ts';
import { imageMarkdown, insertBlock, plainPreview, remarkTicketLinks, safeImageUrl, safeLinkUrl } from './rules.ts';

const image = '/api/attachments/0b6f1c2e-1111-4222-8333-944455556666.png';
const resolve = createResolver(
  [{ id: 2, key: 'DF', key_aliases: [] }, { id: 3, key: 'OT', key_aliases: ['OLD'] }] as unknown as Project[],
  [{ id: 23, project_id: 2, title: 'T', status: 'todo' }, { id: 24, project_id: 3, title: 'U', status: 'done' }] as unknown as Ticket[]);
const render = (source: string) => renderToStaticMarkup(createElement(ReactMarkdown, {
  remarkPlugins: [remarkGfm, remarkTicketLinks(resolve)],
  urlTransform: (url: string, key: string) => key === 'src' ? safeImageUrl(url) : safeLinkUrl(url),
  children: source
}));

test('raw HTML is escaped and unsafe URLs are dropped', () => {
  const html = render('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[a](javascript:alert(1)) [b](data:text/html,x) [c](//evil.test) ![d](https://evil.test/p.png)');
  assert.doesNotMatch(html, /<script|<img src=x|javascript:|data:|evil\.test/);
  assert.match(html, /&lt;script&gt;/);
});

test('only HTTP(S), internal links and DarkFab attachment images survive', () => {
  for (const url of ['https://example.com', 'http://example.com', '#/board', '/api/state']) assert.equal(safeLinkUrl(url), url);
  for (const url of ['javascript:x', 'mailto:a@b.c', '//x', '/\\x', 'relative']) assert.equal(safeLinkUrl(url), '');
  assert.equal(safeImageUrl(image), image);
  for (const url of ['https://x.test' + image, '/api/state', image + '?x']) assert.equal(safeImageUrl(url), '');
  assert.match(render(`![shot](${image})`), new RegExp(`<img src="${image}" alt="shot"`));
});

test('DF references link globally, but not inside code, links or other words', () => {
  assert.match(render('See DF-23.'), /<a href="#\/ticket\/23\?project=2"[^>]*>DF-23<\/a>\./);
  assert.match(render('- **DF-23**'), /href="#\/ticket\/23/);
  for (const source of ['`DF-23`', '```\nDF-23\n```', 'XDF-23', 'DF-230', 'DF-99', 'DF-23-b'])
    assert.doesNotMatch(render(source), /href/, source);
  assert.doesNotMatch(render('[DF-23](https://example.com) https://example.com/DF-23'), /#\/ticket/);
});

test('other project keys and aliases link; mismatched keys and nested or inline code do not', () => {
  assert.match(render('ot-24 OLD-24'), /ticket\/24.*ticket\/24/);
  for (const source of ['DF-24', 'OT-23', '``code ` DF-23``', '[see [nested [DF-23]]](https://example.com)', '> ~~~\n> DF-23\n> ~~~'])
    assert.doesNotMatch(render(source), /#\/ticket/, source);
});

test('GitHub-flavored blocks render', () => {
  const html = render('# H\n\n| a |\n| - |\n| 1 |\n\n- [x] done\n\n```js\nx\n```');
  for (const tag of ['<h1>', '<table>', 'type="checkbox"', '<pre>']) assert.ok(html.includes(tag), tag);
});

test('image insertion keeps the surrounding text', () => {
  const block = imageMarkdown('my [shot].png', image);
  assert.equal(block, `![my  shot](${image})`);
  assert.equal(insertBlock('', 0, block), block + '\n');
  assert.equal(insertBlock('ab', 1, block), `a\n\n${block}\n\nb`);
  assert.equal(plainPreview(`Intro ${block}`), 'Intro my  shot');
});

test('rendered Markdown leaves URLs and unresolved link syntax untouched', () => {
  for (const source of [
    'ftp://example.com/?ticket=DF-23', 'ftp://example.com/_a_?ticket=DF-23', 'ftp://example.com/**a**&t=DF-23',
    'example.com/?ticket=DF-23', 'mailto:?subject=DF-23', '/search?q=DF-23', '[DF-23][issue]', '[DF-23](not a url)',
    '| a |\n| - |\n| ssh://h?t=DF-23 |'
  ]) assert.doesNotMatch(render(source), /#\/ticket/, source);
  assert.match(render('ftp://example.com/x\nDF-23'), /ticket\/23/);
  assert.match(render('- ftp://example.com/x\n- **DF-23**\n\n| /a | DF-23 |\n| - | - |'), /ticket\/23.*ticket\/23/s);
});
