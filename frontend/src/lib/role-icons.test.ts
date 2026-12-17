import test from 'node:test';
import assert from 'node:assert/strict';
import { faCircleQuestion } from '@fortawesome/free-solid-svg-icons';
import { roleIconChoices, roleIconDefinition, roleIconLabel } from './role-icons.ts';

test('offers 20 distinct Font Awesome Free Solid icons matching their stored names', () => {
  assert.equal(roleIconChoices.length, 20);
  assert.equal(new Set(roleIconChoices.map(choice => choice.name)).size, 20);
  assert.equal(new Set(roleIconChoices.map(choice => choice.icon.iconName)).size, 20);
  for (const choice of roleIconChoices) {
    assert.equal(choice.icon.prefix, 'fas');
    assert.equal(choice.icon.iconName, choice.name);
    assert.ok(choice.label);
  }
});

test('legacy characters and missing values render the fixed fallback icon', () => {
  for (const stored of ['✦', '⚒', 'R', 'faUser', '', undefined]) {
    assert.equal(roleIconDefinition(stored), faCircleQuestion);
    assert.equal(roleIconLabel(stored), 'Icon not set');
  }
  assert.equal(roleIconDefinition('user-tie').iconName, 'user-tie');
});
