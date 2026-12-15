import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentTile } from './AgentTile.tsx';

const tile = (roles: string[]) => renderToStaticMarkup(createElement(AgentTile, {
  agent: { name: 'Worker', roles, provider: 'codex', model: 'GPT-6 Astra', capabilities: '' },
  catalog: [{ key: 'test', name: 'Tester' }], glyph: '🦊', onEdit() {}
}));

test('an agent without roles is marked broken, and the mark clears once a role is assigned', () => {
  assert.match(tile([]), /title="Broken agent. Missing role"/);
  assert.match(tile([]), /class="agent-warning"/);
  assert.doesNotMatch(tile(['test']), /Broken agent|agent-warning/);
});
