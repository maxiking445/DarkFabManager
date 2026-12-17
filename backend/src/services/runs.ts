// Queue and run operations, shared by the HTTP routes and the MCP tools.
import { row, rows } from '../db.ts';
import { cancel, publish, queue } from '../engine/index.ts';
import { QUEUE_GROUPS, reorderQueue } from '../engine/queue-order.ts';
import { fail } from './errors.ts';

export const getRun = (id: number) =>
  row('SELECT id,ticket_id,role,provider,model,status FROM runs WHERE id=?', id) ?? fail('Run unavailable', 404);

export const getRunEvents = (id: number) => rows('SELECT * FROM events WHERE run_id=? ORDER BY id', id);

export const getQueue = () => queue();

export function reorder(group: string, input: { ids?: unknown; version?: unknown }) {
  const status = QUEUE_GROUPS.find(([name]) => name === group)?.[0];
  const { ids, version } = input;
  if (!status) fail('Unknown queue', 404);
  if (!Array.isArray(ids) || !ids.every(Number.isInteger) || typeof version !== 'string') fail('ids and version are required');
  if (!reorderQueue(status, ids, version)) fail('The queue changed in the meantime. Reorder the updated list.', 409);
  publish('ticket', {});
  return queue();
}

export function cancelRun(id: number) {
  if (!cancel(id)) fail('Run is not active', 404);
  return { ok: true };
}
