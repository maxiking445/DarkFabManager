// Ticket operations and their workflow guards, shared by the HTTP routes and the MCP tools.
import { commentAuthorDisplay, row, rows, run, json, parse, transaction, moveTicket } from '../db.ts';
import { manualMoveError, type BulkMoveResult } from '@darkfab/contract/ticket-status';
import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { preview, publish, tick } from '../engine/index.ts';
import { activeTicketRun, assignManually, assigneeView, resumeFlag, syncAssignee } from '../engine/assignees.ts';
import { update } from '../engine/events.ts';
import { canMoveToTop, moveToTop } from '../engine/move-to-top.ts';
import { isResumable, ticketSchema } from '../schemas.ts';
import { runView } from '../serializers.ts';
import { attachmentView, removeTicketAttachments } from './attachments.ts';
import { fail, type Logger } from './errors.ts';

const bulkMoveSchema = z.object({
  ids: z.array(z.number().int().positive()).nonempty(),
  status: z.string(),
  comment: z.string().optional()
});
const assigneeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('unassigned') }),
  z.strictObject({ kind: z.literal('human') }),
  z.strictObject({ kind: z.literal('agent'), agent_id: z.int().positive(), role: z.string().min(1).max(40).optional() })
]);

const ticket = (id: number) => row('SELECT * FROM tickets WHERE id=?', id);

const TICKET_COLUMNS = 'title=?,description=?,acceptance=?,instructions=?,test_instructions=?,role_models=?,check_config=?,ticket_type=?,desired_behavior=?,unacceptable_behavior=?,agent_assignments=?,review_agents=?,required_capabilities=?';

/** Values for TICKET_COLUMNS in the same order. */
function ticketValues(b: ReturnType<typeof ticketSchema.parse>) {
  return [
    b.title.trim(), b.description || '', b.acceptance || '', b.instructions || '', b.test_instructions || '',
    json(b.role_models || {}), json(b.check_config || {}), b.ticket_type || 'story',
    b.desired_behavior || '', b.unacceptable_behavior || '', json(b.agent_assignments || {}),
    json(b.review_agents || []), json(b.required_capabilities || {})
  ];
}

function commentViews(ticketId: number) {
  const attachments = new Map(rows('SELECT * FROM attachments WHERE ticket_id=?', ticketId).map(a => [a.comment_id, attachmentView(a)]));
  return rows('SELECT * FROM comments WHERE ticket_id=? ORDER BY id', ticketId)
    .map(c => ({ ...c, author_display: commentAuthorDisplay(c), attachment: attachments.get(c.id) ?? null }));
}

const requireTicket = (id: number) => ticket(id) ?? fail('Ticket not found', 404);
const INVALID_TICKET = 'Title, desired behavior and unacceptable behavior are required';

export function createTicket(input: unknown) {
  const parsed = ticketSchema.safeParse(input);
  if (!parsed.success) fail(INVALID_TICKET);
  const b = parsed.data;
  if (!row('SELECT 1 FROM projects WHERE id=?', Number(b.project_id))) fail('Project required');
  const id = run(
    'INSERT INTO tickets(project_id,title,description,acceptance,instructions,test_instructions,role_models,check_config,ticket_type,desired_behavior,unacceptable_behavior,agent_assignments,review_agents,required_capabilities) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    Number(b.project_id), ...ticketValues(b)
  ).lastInsertRowid;
  return { id: Number(id) };
}

export function updateTicket(id: number, input: unknown) {
  const t = requireTicket(id), parsed = ticketSchema.safeParse(input);
  if (!parsed.success) fail(INVALID_TICKET);
  const b = parsed.data;
  if (t.status === 'done') fail('Merged ticket cannot be edited');
  if (!b.title?.trim()) fail('Title required');
  if (activeTicketRun(id) && (!isDeepStrictEqual(b.agent_assignments || {}, parse(t.agent_assignments, {})) ||
      !isDeepStrictEqual(b.review_agents || [], parse(t.review_agents, [])))) {
    fail('Assignment cannot change while a run is active', 409);
  }
  transaction(() => {
    run(`UPDATE tickets SET ${TICKET_COLUMNS},revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?`, ...ticketValues(b), id);
    if (t.status !== 'draft') {
      run("UPDATE tickets SET flag='stale',wait_reason='Requirements changed during work',retry_at='' WHERE id=?", id);
      syncAssignee(id, undefined, t);
    }
  });
  publish('ticket', { ticketId: id });
  return { ok: true };
}

/** Partial update: the supplied fields are merged into the current ticket, which is then validated as a whole. */
export function patchTicket(id: number, patch: Record<string, unknown>) {
  const current = getTicket(id) as Record<string, any>;
  const editable = Object.keys(ticketSchema.shape).filter(key => key !== 'project_id');
  return updateTicket(id, { ...Object.fromEntries(editable.map(key => [key, current[key]])), ...patch });
}

export function getTicket(id: number) {
  const t = requireTicket(id);
  return {
    ...t,
    ...assigneeView(t),
    can_move_to_top: canMoveToTop(t),
    role_models: parse(t.role_models, {}),
    check_config: parse(t.check_config, {}),
    agent_assignments: parse(t.agent_assignments, {}),
    review_agents: parse(t.review_agents, '[]'),
    required_capabilities: parse(t.required_capabilities, {}),
    dependencies: rows('SELECT depends_on FROM dependencies WHERE ticket_id=?', id).map(x => x.depends_on),
    links: rows(`SELECT t.id,t.project_id,t.title,t.status,p.name AS project_name FROM ticket_links l JOIN tickets t ON t.id=CASE WHEN l.ticket_low=? THEN l.ticket_high ELSE l.ticket_low END JOIN projects p ON p.id=t.project_id WHERE l.ticket_low=? OR l.ticket_high=? ORDER BY p.name,t.id`, id, id, id),
    comments: commentViews(id),
    assignment_activity: rows('SELECT id,description,created_at FROM assignment_activity WHERE ticket_id=? ORDER BY id DESC', id),
    runs: rows('SELECT * FROM runs WHERE ticket_id=? ORDER BY id', id).map(runView),
    checks: rows('SELECT * FROM checks WHERE ticket_id=? ORDER BY id DESC', id)
  };
}

/** A comment written by a person, or by an MCP client that is not allowed to speak as the person. */
export function addComment(id: number, text: unknown, author: 'User' | 'MCP client' = 'User') {
  if (!ticket(id) || typeof text !== 'string' || !text.trim()) fail('Ticket and comment required');
  run('INSERT INTO comments(ticket_id,author,body,author_kind) VALUES (?,?,?,?)', id, author, text.trim(), author === 'User' ? 'human' : 'system');
  publish('ticket', { ticketId: id });
  return { ok: true };
}

export function setAssignee(id: number, input: unknown) {
  const t = requireTicket(id);
  if (activeTicketRun(id)) fail('Assignment cannot change while a run is active', 409);
  const parsed = assigneeSchema.safeParse(input);
  if (!parsed.success) fail('Invalid assignee');
  const error = assignManually(t, parsed.data);
  if (error) fail(error);
  publish('ticket', { ticketId: id });
  return { ok: true };
}

export async function deleteTicket(id: number, log: Logger) {
  requireTicket(id);
  if (row("SELECT 1 FROM runs WHERE ticket_id=? AND status='running'", id)) fail('Cannot delete a running ticket');
  transaction(() => {
    run('DELETE FROM attachments WHERE ticket_id=?', id);
    run('DELETE FROM comments WHERE ticket_id=?', id);
    run('DELETE FROM dependencies WHERE ticket_id=? OR depends_on=?', id, id);
    run('DELETE FROM checks WHERE ticket_id=?', id);
    run('DELETE FROM runs WHERE ticket_id=?', id);
    run('DELETE FROM ticket_links WHERE ticket_low=? OR ticket_high=?', id, id);
    run('DELETE FROM assignment_activity WHERE ticket_id=?', id);
    run('DELETE FROM ticket_next_agents WHERE ticket_id=?', id);
    run('DELETE FROM ticket_assignees WHERE ticket_id=?', id);
    run('DELETE FROM queue_order WHERE ticket_id=?', id);
    run('DELETE FROM tickets WHERE id=?', id);
  });
  // Ticket ids can be reused, but leftover files are unreachable without their rows.
  await removeTicketAttachments(id).catch(error => log.error({ err: error, ticketId: id }, 'Could not remove attachment files'));
  publish('ticket', { ticketId: id });
  return { ok: true };
}

// Ticket links are informational only: they never touch the `dependencies` table.
export function searchTickets(search: string, projectFilter: number, current: number) {
  const query = search.trim();
  if (!query) return [];
  const escape = (s: string) => s.replace(/[\\%_]/g, '\\$&');
  const like = `%${escape(query)}%`, idQuery = query.replace(/^DF-/i, ''), idLike = `%${escape(idQuery)}%`;
  return rows(`SELECT t.id,t.project_id,t.title,t.status,p.name AS project_name FROM tickets t JOIN projects p ON p.id=t.project_id
    WHERE (?=0 OR t.project_id=?) AND (CAST(t.id AS TEXT) LIKE ? ESCAPE '\\' OR t.title LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\')
    ORDER BY CASE WHEN t.project_id=? THEN 0 ELSE 1 END, CASE WHEN CAST(t.id AS TEXT)=? THEN 0 ELSE 1 END, p.name,t.id LIMIT 30`,
  projectFilter, projectFilter, idLike, like, like, current, idQuery);
}

export function addLink(id: number, other: number) {
  if (!ticket(id) || !Number.isInteger(other) || other <= 0 || !ticket(other)) fail('Ticket not found', 404);
  if (id === other) fail('A ticket cannot link to itself');
  run('INSERT OR IGNORE INTO ticket_links(ticket_low,ticket_high) VALUES (?,?)', Math.min(id, other), Math.max(id, other));
  return { ok: true };
}

export function removeLink(id: number, other: number) {
  if (!ticket(id) || !Number.isInteger(other) || !ticket(other)) fail('Ticket not found', 404);
  run('DELETE FROM ticket_links WHERE ticket_low=? AND ticket_high=?', Math.min(id, other), Math.max(id, other));
  return { ok: true };
}

export function setDependencies(id: number, ids: any) {
  const current = ticket(id);
  if (!current || !Array.isArray(ids) || ids.some((v: any) => !Number.isInteger(v) || v === id || ticket(v)?.project_id !== current.project_id)) fail('Invalid dependencies');
  try {
    transaction(() => {
      run('DELETE FROM dependencies WHERE ticket_id=?', id);
      for (const dep of ids) run('INSERT INTO dependencies(ticket_id,depends_on) VALUES (?,?)', id, dep);
      const cycle = row(`WITH RECURSIVE reach(x) AS (SELECT depends_on FROM dependencies WHERE ticket_id=? UNION SELECT d.depends_on FROM dependencies d JOIN reach r ON d.ticket_id=r.x) SELECT 1 AS cycle FROM reach WHERE x=? LIMIT 1`, id, id);
      if (cycle) throw Error('Dependency cycle');
    });
  } catch (e) { fail(String(e)); }
  return { ok: true };
}

export function manualMove(id: number, input: { status?: unknown; comment?: unknown }) {
  const t = ticket(id);
  const status = String(input.status || '');
  if (!t) fail('Invalid ticket move');
  const reason = manualMoveError(status);
  if (reason) fail(reason);
  moveTicket({ id: t.id, status: t.status }, status, String(input.comment || '').trim(), () => syncAssignee(t.id));
  publish('ticket', { ticketId: t.id });
  void tick();
  return { ok: true };
}

export function bulkMove(projectId: number, input: unknown, log: Logger) {
  if (!row('SELECT 1 FROM projects WHERE id=?', projectId)) fail('Project not found', 404);
  const parsed = bulkMoveSchema.safeParse(input);
  if (!parsed.success) fail('Invalid ticket move');
  const { ids, status, comment } = parsed.data;
  const result: BulkMoveResult = { moved: [], unchanged: [], failed: [] };
  const destinationError = manualMoveError(status);
  const candidates: { id: number; status: string }[] = [];
  for (const id of new Set(ids)) {
    const t = ticket(id);
    if (t?.project_id !== projectId) {
      result.failed.push({ id, reason: 'Ticket is unavailable on this board' });
    } else if (destinationError) {
      result.failed.push({ id, reason: destinationError });
    } else {
      candidates.push({ id, status: t.status });
    }
  }
  if (result.failed.length) return result;

  const commentText = comment?.trim() ?? '';
  for (const candidate of candidates) {
    const { id } = candidate;
    if (candidate.status === status) {
      result.unchanged.push(id);
      continue;
    }
    try {
      moveTicket(candidate, status, commentText, () => syncAssignee(id));
      result.moved.push(id);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      const reason = code ? `Could not save the move (${code})` : 'Could not save the move';
      log.error({ err: error, ticketId: id }, 'Ticket move failed');
      result.failed.push({ id, reason });
    }
  }
  if (result.moved.length) {
    publish('ticket', { ticketIds: result.moved });
    void tick();
  }
  return result;
}

export function approveTicket(id: number) {
  const t = requireTicket(id);
  if (t.status !== 'draft') fail('Only draft tickets can enter Ready Check');
  transaction(() => {
    run("UPDATE tickets SET status='ready_check',flag='',wait_reason='',retry_at='',retry_count=0,repair_count=0,approved_revision=revision,approved_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=?", id);
    syncAssignee(id);
  });
  publish('ticket', { ticketId: id });
  void tick();
  return { ok: true };
}

export function moveTicketToTop(id: number) {
  const result = moveToTop(requireTicket(id));
  if (result === 'not_waiting') fail('Only tickets waiting in Ready Check, Todo or Test can be moved; running, blocked and paused tickets cannot', 409);
  if (result === 'moved') publish('ticket', { ticketId: id });
  return { ok: true, moved: result === 'moved' };
}

function requireResumable(id: number) {
  const t = requireTicket(id);
  if (!isResumable(t)) fail('Ticket is not resumable');
  return t;
}

export function resumeTicket(id: number) {
  const t = requireResumable(id);
  // A human stepped in: the automatic retries and repair rounds start over.
  run('UPDATE tickets SET retry_count=0,repair_count=0 WHERE id=?', id);
  update(id, t.status === 'progress' ? 'todo' : t.status, resumeFlag(t));
  void tick();
  return { ok: true };
}

/** Adds the answer and resumes; a ticket that cannot resume does not keep a half-applied answer. */
export function answerTicket(id: number, text: string) {
  requireResumable(id);
  addComment(id, text);
  return resumeTicket(id);
}

export function pauseTicket(id: number) {
  const t = requireTicket(id);
  update(id, t.status, 'paused', 'Paused by user');
  return { ok: true };
}

export function ticketInstructions(id: number, role: string) {
  try { return preview(id, role as Parameters<typeof preview>[1]); } catch (e) { return fail(String(e), 404); }
}
