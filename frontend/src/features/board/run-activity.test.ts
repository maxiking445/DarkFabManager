import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RunActivity } from './RunActivity.tsx';

const catalog = [{ key: 'implement', name: 'Developer' }];
const render = (runs: [number, string, string][]) => renderToStaticMarkup(createElement(RunActivity, {
  ticketId: 7, catalog, runs: runs.map(([ticket_id, role, status]) => ({ ticket_id, role, status: status as 'running' }))
}));

test('a running run shows an indeterminate progress bar with the role name', () => {
  const html = render([[7, 'implement', 'running']]);
  assert.match(html, /Running: Developer/);
  assert.match(html, /role="progressbar" aria-label="DF-7 Running: Developer"/);
  assert.doesNotMatch(html, /aria-valuenow|%/);
});

test('queued, finished and other tickets’ runs show nothing', () => {
  assert.equal(render([[7, 'implement', 'queued'], [7, 'implement', 'pass'], [7, 'test', 'interrupted'], [8, 'implement', 'running']]), '');
});

test('concurrent runs share one indicator with roles and count, falling back to the role key', () => {
  const html = render([[7, 'implement', 'running'], [7, 'audit', 'running']]);
  assert.match(html, /Running \(2\): Developer, audit/);
  assert.equal(html.match(/role="progressbar"/g)?.length, 1);
});
