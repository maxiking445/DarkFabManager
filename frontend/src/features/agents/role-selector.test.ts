import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RoleSelector, roleNames } from './RoleSelector.tsx';

const catalog = [
  { key: 'implement', name: 'Implement' },
  { key: 'test', name: 'Tester' },
  { key: 'docs', name: 'Technical writer' }
];

test('the selector lists every catalog role and checks the selected ones', () => {
  for (const selected of [['implement', 'docs'], ['docs'], []]) {
    const markup = renderToStaticMarkup(createElement(RoleSelector, { catalog, selected, onChange() {} }));
    assert.equal(markup.match(/type="checkbox"/g)?.length, catalog.length);
    assert.equal(markup.match(/checked=""/g)?.length ?? 0, selected.length);
    assert.match(markup, /Technical writer/);
  }
});

test('role names follow the catalog and fall back to the key or a placeholder', () => {
  assert.equal(roleNames(catalog, ['implement', 'docs']), 'Implement, Technical writer');
  assert.equal(roleNames(catalog, ['unknown']), 'unknown');
  assert.equal(roleNames(catalog, []), 'No roles selected');
});
