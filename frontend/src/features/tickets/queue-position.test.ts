import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { queueEntryFor } from './queue-position.ts';
import { QueuePositionNotice } from './QueuePosition.tsx';
import type { QueueEntry, Run, Ticket } from '../../services/types.ts';

const entry: QueueEntry = {
  ticket_id: 7, project_id: 3, title: 'Waiting', status: 'todo', role: 'implement', agent: null,
  position: 2, run_id: null, job_id: null, job_title: null, reason: 'Agent is paused: quota', paused_until: null, version: 'v'
};
const ticket = (changes: object = {}) => ({ id: 7, project_id: 3, status: 'todo', flag: '', ...changes }) as Ticket;

test('only a ticket that still waits has a queue entry', () => {
  assert.equal(queueEntryFor([entry], ticket(), []), entry);
  assert.equal(queueEntryFor([entry], ticket({ flag: 'dependency' }), []), entry);
  assert.equal(queueEntryFor([], ticket(), []), null);
  assert.equal(queueEntryFor([entry], undefined, []), null);
  for (const status of ['progress', 'done', 'test']) assert.equal(queueEntryFor([entry], ticket({ status }), []), null);
  assert.equal(queueEntryFor([entry], ticket({ flag: 'blocked' }), []), null);
  assert.equal(queueEntryFor([entry], ticket(), [{ ticket_id: 7, status: 'running' } as Run]), null);
});

test('the notice shows position, group, role, reason and a link to the project queue', () => {
  const html = renderToStaticMarkup(createElement(QueuePositionNotice, { entry, onFollow: () => {} }));
  assert.match(html, /#2 in the Todo queue/);
  assert.match(html, /Implement/);
  assert.match(html, /Agent is paused: quota/);
  assert.match(html, /href="#\/runs\/queue\?project=3"/);
});
