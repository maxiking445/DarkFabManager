import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ModelField } from '../shared/ModelField.tsx';

const field = (provider: string, value = '', options: string[] = []) => renderToStaticMarkup(createElement(ModelField, {
  label: 'Model', provider, value, options, placeholder: 'Choose a model', onChange() {}
}));

test('gemini and opencode accept a typed model ID, with discovered models as suggestions', () => {
  assert.match(field('gemini', 'my-model'), /<input[^>]*value="my-model"/);
  assert.match(field('opencode', '', ['a/b']), /<datalist[^>]*><option value="a\/b">/);
  assert.doesNotMatch(field('opencode'), /<select/);
});
test('existing providers keep the select', () => {
  assert.match(field('codex', '', ['m']), /<select/);
});
