import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('the app links to a public SVG favicon', () => {
  const html = readFileSync('index.html', 'utf8');
  const icon = html.match(/<link\b[^>]*rel="icon"[^>]*>/)?.[0];
  assert.ok(icon);
  assert.match(icon, /\btype="image\/svg\+xml"/);
  const href = icon.match(/href="(\/[^"]+\.svg)"/)?.[1];
  assert.ok(href);
  assert.match(readFileSync('public' + href, 'utf8'), /<svg\b/);
});
