import type { FastifyInstance } from 'fastify';
import { row, rows, run, json, parse, transaction, moveTicket } from '../db.ts';
import { manualMoveError, type BulkMoveResult } from '@darkfab/contract/ticket-status';
import { z } from 'zod';
import { preview, tick } from '../engine/index.ts';
import { bad, body, params } from '../http.ts';
import { resumableFlags, ticketSchema } from '../schemas.ts';
import { runView } from '../serializers.ts';

const bulkMoveSchema = z.object({
  ids: z.array(z.number().int().positive()).nonempty(),
  status: z.string(),
  comment: z.string().optional()
});

const ticket = (id: number) => row('SELECT * FROM tickets WHERE id=?', id);

const TICKET_COLUMNS = 'title=?,description=?,acceptance=?,instructions=?,test_instructions=?,priority=?,role_models=?,check_config=?,ticket_type=?,desired_behavior=?,unacceptable_behavior=?,agent_assignments=?,review_agents=?,required_capabilities=?';

/** Values for TICKET_COLUMNS in the same order. */
function ticketValues(b: ReturnType<typeof ticketSchema.parse>) {
  return [
    b.title.trim(), b.description || '', b.acceptance || '', b.instructions || '', b.test_instructions || '',
    Number(b.priority) || 2, json(b.role_models || {}), json(b.check_config || {}), b.ticket_type || 'story',
    b.desired_behavior || '', b.unacceptable_behavior || '', json(b.agent_assignments || {}),
    json(b.review_agents || []), json(b.required_capabilities || {})
  ] as (string | number)[];
}

export async function ticketRoutes(app: FastifyInstance) {
  app.post('/api/tickets', async (req: any, reply) => {
    const parsed = ticketSchema.safeParse(body(req));
    if (!parsed.success) return bad(reply, 'Title, desired behavior and unacceptable behavior are required');
    const b = parsed.data;
    if (!row('SELECT 1 FROM projects WHERE id=?', Number(b.project_id))) return bad(reply, 'Project required');
    const id = run(
      'INSERT INTO tickets(project_id,title,description,acceptance,instructions,test_instructions,priority,role_models,check_config,ticket_type,desired_behavior,unacceptable_behavior,agent_assignments,review_agents,required_capabilities) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      Number(b.project_id), ...ticketValues(b)
    ).lastInsertRowid;
    return reply.code(201).send({ id: Number(id) });
  });

  app.put('/api/tickets/:id', async (req: any, reply) => {
    const id = params(req), t = ticket(id), parsed = ticketSchema.safeParse(body(req));
    if (!t) return bad(reply, 'Ticket not found', 404);
    if (!parsed.success) return bad(reply, 'Title, desired behavior and unacceptable behavior are required');
    const b = parsed.data;
    if (t.status === 'done') return bad(reply, 'Merged ticket cannot be edited');
    if (!b.title?.trim()) return bad(reply, 'Title required');
    run(`UPDATE tickets SET ${TICKET_COLUMNS},revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?`, ...ticketValues(b), id);
    if (t.status !== 'draft') run("UPDATE tickets SET flag='stale',wait_reason='Requirements changed during work' WHERE id=?", id);
    return { ok: true };
  });

  app.get('/api/tickets/:id', async (req: any, reply) => {
    const id = params(req), t = ticket(id);
    if (!t) return bad(reply, 'Ticket not found', 404);
    return {
      ...t,
      role_models: parse(t.role_models, {}),
      check_config: parse(t.check_config, {}),
      agent_assignments: parse(t.agent_assignments, {}),
      review_agents: parse(t.review_agents, '[]'),
      required_capabilities: parse(t.required_capabilities, {}),
      dependencies: rows('SELECT depends_on FROM dependencies WHERE ticket_id=?', id).map(x => x.depends_on),
      comments: rows('SELECT * FROM comments WHERE ticket_id=? ORDER BY id', id),
      runs: rows('SELECT * FROM runs WHERE ticket_id=? ORDER BY id', id).map(runView),
      checks: rows('SELECT * FROM checks WHERE ticket_id=? ORDER BY id DESC', id)
    };
  });

  app.delete('/api/tickets/:id', async (req: any, reply) => {
    const id = params(req);
    if (!ticket(id)) return bad(reply, 'Ticket not found', 404);
    if (row("SELECT 1 FROM runs WHERE ticket_id=? AND status='running'", id)) return bad(reply, 'Cannot delete a running ticket');
    transaction(() => {
      run('DELETE FROM comments WHERE ticket_id=?', id);
      run('DELETE FROM dependencies WHERE ticket_id=? OR depends_on=?', id, id);
      run('DELETE FROM checks WHERE ticket_id=?', id);
      run('DELETE FROM runs WHERE ticket_id=?', id);
      run('DELETE FROM tickets WHERE id=?', id);
    });
    return { ok: true };
  });

  app.put('/api/tickets/:id/dependencies', async (req: any, reply) => {
    const id = params(req), ids = body(req).ids, current = ticket(id);
    if (!current || !Array.isArray(ids) || ids.some((v: any) => !Number.isInteger(v) || v === id || ticket(v)?.project_id !== current.project_id)) return bad(reply, 'Invalid dependencies');
    try {
      transaction(() => {
        run('DELETE FROM dependencies WHERE ticket_id=?', id);
        for (const dep of ids) run('INSERT INTO dependencies(ticket_id,depends_on) VALUES (?,?)', id, dep);
        const cycle = row(`WITH RECURSIVE reach(x) AS (SELECT depends_on FROM dependencies WHERE ticket_id=? UNION SELECT d.depends_on FROM dependencies d JOIN reach r ON d.ticket_id=r.x) SELECT 1 AS cycle FROM reach WHERE x=? LIMIT 1`, id, id);
        if (cycle) throw Error('Dependency cycle');
      });
    } catch (e) { return bad(reply, String(e)); }
    return { ok: true };
  });

  app.post('/api/tickets/:id/comments', async (req: any, reply) => {
    const id = params(req), b = body(req);
    if (!ticket(id) || !b.body?.trim()) return bad(reply, 'Ticket and comment required');
    run('INSERT INTO comments(ticket_id,author,body) VALUES (?,?,?)', id, 'User', b.body.trim());
    return reply.code(201).send({ ok: true });
  });

  app.post('/api/tickets/:id/move', async (req: any, reply) => {
    const t = ticket(params(req));
    const status = String(body(req).status || '');
    if (!t) return bad(reply, 'Invalid ticket move');
    const reason = manualMoveError(status);
    if (reason) return bad(reply, reason);
    moveTicket({ id: t.id, status: t.status }, status, String(body(req).comment || '').trim());
    void tick();
    return { ok: true };
  });

  app.post('/api/projects/:id/tickets/move', async (req: any, reply) => {
    const projectId = params(req);
    if (!row('SELECT 1 FROM projects WHERE id=?', projectId)) return bad(reply, 'Project not found', 404);
    const parsed = bulkMoveSchema.safeParse(req.body);
    if (!parsed.success) return bad(reply, 'Invalid ticket move');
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
        moveTicket(candidate, status, commentText);
        result.moved.push(id);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | null)?.code;
        const reason = code ? `Could not save the move (${code})` : 'Could not save the move';
        req.log.error({ err: error, ticketId: id }, 'Ticket move failed');
        result.failed.push({ id, reason });
      }
    }
    if (result.moved.length) void tick();
    return result;
  });

  app.post('/api/tickets/:id/approve', async (req: any, reply) => {
    const id = params(req), t = ticket(id);
    if (!t) return bad(reply, 'Ticket not found', 404);
    if (t.status !== 'draft') return bad(reply, 'Only draft tickets can enter Ready Check');
    run("UPDATE tickets SET status='ready_check',flag='',wait_reason='',repair_count=0,approved_revision=revision,approved_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=?", id);
    void tick();
    return { ok: true };
  });

  app.post('/api/tickets/:id/resume', async (req: any, reply) => {
    const id = params(req), t = ticket(id);
    if (!t) return bad(reply, 'Ticket not found', 404);
    if (!resumableFlags.includes(t.flag)) return bad(reply, 'Ticket is not resumable');
    run("UPDATE tickets SET status=CASE WHEN status='progress' THEN 'todo' ELSE status END,flag='',wait_reason='' WHERE id=?", id);
    void tick();
    return { ok: true };
  });

  app.post('/api/tickets/:id/pause', async (req: any, reply) => {
    const id = params(req);
    if (!ticket(id)) return bad(reply, 'Ticket not found', 404);
    run("UPDATE tickets SET flag='paused',wait_reason='Paused by user' WHERE id=?", id);
    return { ok: true };
  });

  app.get('/api/tickets/:id/instructions/:role', async (req: any, reply) => {
    try { return preview(params(req), req.params.role); } catch (e) { return bad(reply, String(e), 404); }
  });
}
