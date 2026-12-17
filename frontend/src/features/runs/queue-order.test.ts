import test from 'node:test';
import assert from 'node:assert/strict';
import { moveItem } from './queue-order.ts';

test('moveItem moves one item without changing the original list', () => {
  const items = ['a', 'b', 'c'];
  assert.deepEqual(moveItem(items, 2, 0), ['c', 'a', 'b']);
  assert.deepEqual(moveItem(items, 0, 1), ['b', 'a', 'c']);
  assert.deepEqual(items, ['a', 'b', 'c']);
});
