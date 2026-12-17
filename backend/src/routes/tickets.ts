import type { FastifyInstance } from 'fastify';
import { commentAuthorDisplay, row, rows, run, json, parse, transaction, moveTicket } from '../db.ts';
import { manualMoveError, type BulkMoveResult } from '@darkfab/contract/ticket-status';
import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { preview, publish, tick } from '../engine/index.ts';
import { activeTicketRun, assignManually, assigneeView, resumeFlag, syncAssignee } from '../engine/assignees.ts';
import { update } from '../engine/events.ts';
import { canMoveToTop, moveToTop } from '../engine/move-to-top.ts';
import { bad, body, params } from '../http.ts';
import { resumableFlags, ticketSchema } from '../schemas.ts';
import { runView } from '../serializers.ts';
import { checkAnswers, formatAnswers, isAnswered, isStructured, normalizeQuestions, type AnswerInput, type StructuredQuestion } from '../questions.ts';
import { attachmentView, removeTicketAttachments } from '../services/attachments.ts';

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

/**
 * Structured questions of the latest run, with the answers saved so far. Older runs are never considered.
 * A draft stays open after an unsuccessful clarification even if its flag changed, for example by pausing.
 */
function questionSet(t: Record<string, any>) {
  const latest = row('SELECT id,role,status,result FROM runs WHERE ticket_id=? ORDER BY id DESC LIMIT 1', t.id);
  if (!latest) return null;
  const unclarified = t.status === 'draft' && latest.role === 'clarify' && latest.status !== 'pass';
  if (t.flag !== 'question' && !unclarified) return null;
  const questions = (normalizeQuestions(parse<any>(latest.result, {}).questions) ?? []).filter(isStructured);
  if (!questions.length) return null;
  const answers: AnswerInput[] = rows('SELECT question_id,answer_values,answer_text FROM ticket_answers WHERE run_id=?', latest.id)
    .map(a => ({ id: a.question_id, values: parse<string[]>(a.answer_values, []), text: a.answer_text }));
  return { run_id: latest.id as number, role: latest.role as string, questions, answers };
}

/** IDs of required questions without an answer. */
function missingAnswers(questions: StructuredQuestion[], answers: AnswerInput[]) {
  return questions.filter(q => q.required && !isAnswered(answers.find(a => a.id === q.id))).map(q => q.id);
}

/** Why a draft may not enter Ready Check yet: its clarification still waits for required answers. */
function readyCheckBlock(t: Record<string, any>) {
  if (t.status !== 'draft') return;
  const set = questionSet(t);
  const missing = set ? missingAnswers(set.questions, set.answers) : [];
  if (missing.length) return `Answer required questions first: ${missing.join(', ')}`;
}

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

export async function ticketRoutes(app: FastifyInstance) {
  app.post('/api/tickets', async (req: any, reply) => {
    const parsed = ticketSchema.safeParse(body(req));
    if (!parsed.success) return bad(reply, 'Title, desired behavior and unacceptable behavior are required');
    const b = parsed.data;
    if (!row('SELECT 1 FROM projects WHERE id=?', Number(b.project_id))) return bad(reply, 'Project required');
    const id = run(
      'INSERT INTO tickets(project_id,title,description,acceptance,instructions,test_instructions,role_models,check_config,ticket_type,desired_behavior,unacceptable_behavior,agent_assignments,review_agents,required_capabilities) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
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
    if (activeTicketRun(id) && (!isDeepStrictEqual(b.agent_assignments || {}, parse(t.agent_assignments, {})) ||
        !isDeepStrictEqual(b.review_agents || [], parse(t.review_agents, [])))) {
      return bad(reply, 'Assignment cannot change while a run is active', 409);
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
  });

  app.get('/api/tickets/:id', async (req: any, reply) => {
    const id = params(req), t = ticket(id);
    if (!t) return bad(reply, 'Ticket not found', 404);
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
      question_set: questionSet(t),
      comments: commentViews(id),
      assignment_activity: rows('SELECT id,description,created_at FROM assignment_activity WHERE ticket_id=? ORDER BY id DESC', id),
      runs: rows('SELECT * FROM runs WHERE ticket_id=? ORDER BY id', id).map(runView),
      checks: rows('SELECT * FROM checks WHERE ticket_id=? ORDER BY id DESC', id)
    };
  });

  app.put('/api/tickets/:id/assignee', async (req, reply) => {
    const id = params(req), t = ticket(id);
    if (!t) return bad(reply, 'Ticket not found', 404);
    if (activeTicketRun(id)) return bad(reply, 'Assignment cannot change while a run is active', 409);
    const parsed = assigneeSchema.safeParse(body(req));
    if (!parsed.success) return bad(reply, 'Invalid assignee');
    const error = assignManually(t, parsed.data);
    if (error) return bad(reply, error);
    publish('ticket', { ticketId: id });
    return { ok: true };
  });

  app.delete('/api/tickets/:id', async (req: any, reply) => {
    const id = params(req);
    if (!ticket(id)) return bad(reply, 'Ticket not found', 404);
    if (row("SELECT 1 FROM runs WHERE ticket_id=? AND status='running'", id)) return bad(reply, 'Cannot delete a running ticket');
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
    await removeTicketAttachments(id).catch(error => req.log.error({ err: error, ticketId: id }, 'Could not remove attachment files'));
    publish('ticket', { ticketId: id });
    return { ok: true };
  });

  // Ticket links are informational only: they never touch the `dependencies` table.
  app.get('/api/tickets/search', async (req: any) => {
    const query = String(req.query?.q || '').trim(), projectFilter = Number(req.query?.project_id) || 0, current = Number(req.query?.current_project_id) || 0;
    if (!query) return [];
    const escape = (s: string) => s.replace(/[\\%_]/g, '\\$&');
    const like = `%${escape(query)}%`, idQuery = query.replace(/^DF-/i, ''), idLike = `%${escape(idQuery)}%`;
    return rows(`SELECT t.id,t.project_id,t.title,t.status,p.name AS project_name FROM tickets t JOIN projects p ON p.id=t.project_id
      WHERE (?=0 OR t.project_id=?) AND (CAST(t.id AS TEXT) LIKE ? ESCAPE '\\' OR t.title LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\')
      ORDER BY CASE WHEN t.project_id=? THEN 0 ELSE 1 END, CASE WHEN CAST(t.id AS TEXT)=? THEN 0 ELSE 1 END, p.name,t.id LIMIT 30`,
    projectFilter, projectFilter, idLike, like, like, current, idQuery);
  });

  app.post('/api/tickets/:id/links', async (req: any, reply) => {
    const id = params(req), other = Number(body(req).ticket_id);
    if (!ticket(id) || !Number.isInteger(other) || other <= 0 || !ticket(other)) return bad(reply, 'Ticket not found', 404);
    if (id === other) return bad(reply, 'A ticket cannot link to itself');
    run('INSERT OR IGNORE INTO ticket_links(ticket_low,ticket_high) VALUES (?,?)', Math.min(id, other), Math.max(id, other));
    return reply.code(201).send({ ok: true });
  });

  app.delete('/api/tickets/:id/links/:otherId', async (req: any, reply) => {
    const id = params(req), other = Number(req.params.otherId);
    if (!ticket(id) || !Number.isInteger(other) || !ticket(other)) return bad(reply, 'Ticket not found', 404);
    run('DELETE FROM ticket_links WHERE ticket_low=? AND ticket_high=?', Math.min(id, other), Math.max(id, other));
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

  app.post('/api/tickets/:id/answers', async (req: any, reply) => {
    const id = params(req), t = ticket(id), b = body(req);
    if (!t) return bad(reply, 'Ticket not found', 404);
    if (typeof b.resubmit !== 'undefined' && typeof b.resubmit !== 'boolean') return bad(reply, 'resubmit must be a boolean');
    const resubmit = b.resubmit === true;
    const set = questionSet(t);
    if (!set) return bad(reply, 'Ticket has no open structured questions', 409);
    if (b.runId !== set.run_id) return bad(reply, 'Questions belong to a different run', 409);
    const checked = checkAnswers(set.questions, b.answers);
    if ('error' in checked) return bad(reply, checked.error);
    const merged = new Map(set.answers.map(a => [a.id, a]));
    for (const a of checked.answers) merged.set(a.id, a);
    if (resubmit) {
      const missing = missingAnswers(set.questions, [...merged.values()]);
      if (missing.length) return bad(reply, `Answer required questions first: ${missing.join(', ')}`);
      if (set.role === 'clarify' ? t.status !== 'draft' : t.status === 'draft') return bad(reply, 'Ticket cannot be resubmitted from its current status', 409);
    }
    const lines = formatAnswers(set.questions, checked.answers);
    if (!lines) return bad(reply, 'Provide at least one answer');
    transaction(() => {
      for (const a of checked.answers) {
        if (isAnswered(a)) run("INSERT INTO ticket_answers(ticket_id,run_id,question_id,answer_values,answer_text) VALUES (?,?,?,?,?) ON CONFLICT(run_id,question_id) DO UPDATE SET answer_values=excluded.answer_values,answer_text=excluded.answer_text,updated_at=CURRENT_TIMESTAMP", id, set.run_id, a.id, json(a.values), a.text);
        else run('DELETE FROM ticket_answers WHERE run_id=? AND question_id=?', set.run_id, a.id);
      }
      run("INSERT INTO comments(ticket_id,author,body,author_kind) VALUES (?,?,?,'human')", id, 'User', lines);
    });
    publish('ticket', { ticketId: id });
    if (resubmit) {
      if (set.role === 'clarify') {
        transaction(() => {
          run("UPDATE tickets SET status='ready_check',flag='',wait_reason='',repair_count=0,approved_revision=revision,approved_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=?", id);
          syncAssignee(id);
        });
        publish('ticket', { ticketId: id });
      } else update(id, t.status === 'progress' ? 'todo' : t.status, resumeFlag(t));
      void tick();
    }
    return reply.code(201).send({ ok: true });
  });

  app.post('/api/tickets/:id/move', async (req: any, reply) => {
    const t = ticket(params(req));
    const status = String(body(req).status || '');
    if (!t) return bad(reply, 'Invalid ticket move');
    const reason = manualMoveError(status);
    if (reason) return bad(reply, reason);
    const unanswered = status === 'ready_check' ? readyCheckBlock(t) : undefined;
    if (unanswered) return bad(reply, unanswered, 409);
    moveTicket({ id: t.id, status: t.status }, status, String(body(req).comment || '').trim(), () => syncAssignee(t.id));
    publish('ticket', { ticketId: t.id });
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
        const unanswered = status === 'ready_check' ? readyCheckBlock(t) : undefined;
        if (unanswered) result.failed.push({ id, reason: unanswered });
        else candidates.push({ id, status: t.status });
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
        req.log.error({ err: error, ticketId: id }, 'Ticket move failed');
        result.failed.push({ id, reason });
      }
    }
    if (result.moved.length) {
      publish('ticket', { ticketIds: result.moved });
      void tick();
    }
    return result;
  });

  app.post('/api/tickets/:id/approve', async (req: any, reply) => {
    const id = params(req), t = ticket(id);
    if (!t) return bad(reply, 'Ticket not found', 404);
    if (t.status !== 'draft') return bad(reply, 'Only draft tickets can enter Ready Check');
    const unanswered = readyCheckBlock(t);
    if (unanswered) return bad(reply, unanswered, 409);
    transaction(() => {
      run("UPDATE tickets SET status='ready_check',flag='',wait_reason='',retry_at='',retry_count=0,repair_count=0,approved_revision=revision,approved_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=?", id);
      syncAssignee(id);
    });
    publish('ticket', { ticketId: id });
    void tick();
    return { ok: true };
  });

  app.post('/api/tickets/:id/move-to-top', async (req: any, reply) => {
    const id = params(req), t = ticket(id);
    if (!t) return bad(reply, 'Ticket not found', 404);
    const result = moveToTop(t);
    if (result === 'not_waiting') return bad(reply, 'Only tickets waiting in Ready Check, Todo or Test can be moved; running, blocked and paused tickets cannot', 409);
    if (result === 'moved') publish('ticket', { ticketId: id });
    return { ok: true, moved: result === 'moved' };
  });

  app.post('/api/tickets/:id/resume', async (req: any, reply) => {
    const id = params(req), t = ticket(id);
    if (!t) return bad(reply, 'Ticket not found', 404);
    if (!resumableFlags.includes(t.flag) && !(['question', 'needs_human'].includes(t.flag) && t.status !== 'draft')) return bad(reply, 'Ticket is not resumable');
    // A human stepped in: the automatic retries and repair rounds start over.
    run('UPDATE tickets SET retry_count=0,repair_count=0 WHERE id=?', id);
    update(id, t.status === 'progress' ? 'todo' : t.status, resumeFlag(t));
    void tick();
    return { ok: true };
  });

  app.post('/api/tickets/:id/pause', async (req: any, reply) => {
    const id = params(req);
    const t = ticket(id);
    if (!t) return bad(reply, 'Ticket not found', 404);
    update(id, t.status, 'paused', 'Paused by user');
    return { ok: true };
  });

  app.get('/api/tickets/:id/instructions/:role', async (req: any, reply) => {
    try { return preview(params(req), req.params.role); } catch (e) { return bad(reply, String(e), 404); }
  });
}
