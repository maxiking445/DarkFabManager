import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TextField } from '../../components/ui/fields.tsx';

test('required ticket title fields expose browser and screen-reader required semantics', () => {
  const markup = renderToStaticMarkup(createElement(TextField, {
    label: 'Title', value: '', required: true, onChange() {}
  }));

  assert.match(markup, /<input[^>]*required=""/);
  assert.match(markup, /aria-required="true"/);
  assert.match(markup, /Title<span aria-hidden="true"> \*<\/span>/);
});
