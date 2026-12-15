import test from 'node:test';
import assert from 'node:assert/strict';
import { href, parseRoute, settingsTabs } from '../src/navigation.ts';

test('workspace links retain the chosen project on direct entry', () => {
  for (const view of ['board','runs','decisions','projects','settings'] as const) {
    const route = parseRoute(href(view, 8));
    assert.equal(route.view, view);
    assert.equal(route.project, 8);
  }
});

test('detail links select only the requested item', () => {
  assert.equal(parseRoute(href('ticket', 8, 22)).selected, 22);
  assert.equal(parseRoute(href('runs', 8, 4)).selectedRun, 4);
  assert.equal(parseRoute('#/runs/4').selected, 0);
  assert.equal(parseRoute('#/ticket/22').selectedRun, 0);
  for (const tab of settingsTabs) {
    assert.equal(parseRoute(href('settings', 8, tab)).tab, tab);
  }
});

test('missing and invalid destinations fall back safely', () => {
  for (const hash of ['', '#/unknown', '#/ticket', '#/ticket/-1']) {
    assert.equal(parseRoute(hash).view, 'board');
  }
  assert.equal(parseRoute('#/settings/unknown').tab, 'providers');
});
