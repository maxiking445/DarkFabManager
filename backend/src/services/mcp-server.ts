// Minimal MCP (JSON-RPC over HTTP) server that exposes the manager to agents.
import { row, rows, run } from '../db.ts';
import { z } from 'zod';
import { jobError, jobSchema, ticketSchema } from '../schemas.ts';
import { publish } from '../engine/events.ts';
import { nextRun } from '../engine/cron-jobs.ts';
import { ProfileError } from '../profiles.ts';
import { profileToolDefinitions, profileTools } from '../profile-tools.ts';
import type { Actor } from './actor.ts';

const text = (value: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

const ticketId = z.coerce.number().int().positive();
const draftUpdate = z.strictObject({
  id: ticketId,
  title: z.string().trim().min(1).optional(),
  description: z.string().optional(),
  desired_behavior: z.string().trim().min(1).optional(),
  unacceptable_behavior: z.string().trim().min(1).optional(),
  acceptance: z.string().optional()
});

/** Ticket id per chat request, so an uncertain write can be verified exactly. Lives as long as the previews do. */
const createdByRequest = new Map<string, number>();

const tools = [
  { name: 'list_projects', description: 'List DarkFab projects', inputSchema: { type: 'object', properties: {} } },
  { name: 'list_tickets', description: 'List tickets, optionally by project', inputSchema: { type: 'object', properties: { project_id: { type: 'number' } } } },
  {
    name: 'create_ticket', description: 'Create a draft ticket for an existing project',
    inputSchema: {
      type: 'object', required: ['project_id', 'title', 'desired_behavior', 'unacceptable_behavior'],
      properties: { project_id: { type: 'number' }, title: { type: 'string' }, description: { type: 'string' }, desired_behavior: { type: 'string' }, unacceptable_behavior: { type: 'string' }, acceptance: { type: 'string' } }
    }
  },
  {
    name: 'get_ticket', description: 'Read the content and status of one ticket',
    inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'number' } } }
  },
  {
    name: 'update_ticket', description: 'Edit the content of a draft ticket. Only the supplied fields change; tickets past draft are rejected.',
    inputSchema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'number' }, title: { type: 'string' }, description: { type: 'string' }, desired_behavior: { type: 'string' }, unacceptable_behavior: { type: 'string' }, acceptance: { type: 'string' } }
    }
  },
  {
    name: 'create_schedule', description: 'Create a project or global scheduled runner job',
    inputSchema: {
      type: 'object', required: ['title', 'instructions'],
      properties: { project_id: { type: 'number' }, scope: { type: 'string', enum: ['project', 'global'] }, title: { type: 'string' }, instructions: { type: 'string' }, utc_time: { type: 'string', description: 'Daily time HH:mm; required without cron' }, cron: { type: 'string', description: 'Five-field cron expression; replaces utc_time' }, timezone: { type: 'string' } }
    }
  },
  ...profileToolDefinitions
];

function callTool(name: string, rawArgs: any, actor?: Actor, requestId?: string) {
  if (actor && !actor.tools.includes(name)) throw Error('Not permitted');
  const profileTool = profileTools.get(name);
  if (profileTool) return text(profileTool.call(rawArgs === undefined ? {} : rawArgs));
  const args = rawArgs || {};
  if (name === 'list_projects') return text(rows('SELECT id,name,repo_path,github_repo,target_branch FROM projects'));
  if (name === 'list_tickets') {
    return text(args.project_id
      ? rows('SELECT id,project_id,title,status,flag FROM tickets WHERE project_id=?', Number(args.project_id))
      : rows('SELECT id,project_id,title,status,flag FROM tickets'));
  }
  if (name === 'create_ticket') {
    const parsed = ticketSchema.safeParse({ ...args, project_id: Number(args.project_id) });
    if (!parsed.success) throw Error('Invalid ticket fields');
    const t = parsed.data;
    if (!row('SELECT 1 FROM projects WHERE id=?', Number(t.project_id))) throw Error('Project not found');
    // Scoped to the identity: one user can never look up another user's write.
    const key = actor && requestId ? `${actor.userId}:${requestId}` : '';
    const exists = (id: number) => !!row('SELECT 1 FROM tickets WHERE id=?', id);
    const saved = createdByRequest.get(key);
    if (saved && exists(saved)) return text({ id: saved, status: 'draft' });
    // The id is chosen and remembered first: the insert can be stored even if a later step of it throws.
    const id = Number(row('SELECT COALESCE(MAX(id),0)+1 AS id FROM tickets')!.id);
    if (key) createdByRequest.set(key, id);
    try {
      run('INSERT INTO tickets(id,project_id,title,description,desired_behavior,unacceptable_behavior,acceptance) VALUES (?,?,?,?,?,?,?)', id, Number(t.project_id), t.title, t.description || '', t.desired_behavior, t.unacceptable_behavior, t.acceptance || '');
    } catch (error) {
      if (!exists(id)) createdByRequest.delete(key);
      throw error;
    }
    publish('ticket', { ticketId: id });
    return text({ id, status: 'draft' });
  }
  if (name === 'get_ticket') {
    const found = row('SELECT id,project_id,title,description,desired_behavior,unacceptable_behavior,acceptance,status,flag,revision FROM tickets WHERE id=?', ticketId.parse(args.id));
    if (!found) throw Error('Ticket not found');
    return text(found);
  }
  if (name === 'update_ticket') {
    const parsed = draftUpdate.safeParse(args);
    if (!parsed.success) throw Error('Invalid ticket fields');
    const { id, ...changes } = parsed.data;
    const current = row('SELECT * FROM tickets WHERE id=?', id);
    if (!current) throw Error('Ticket not found');
    if (current.status !== 'draft') throw Error('Only draft tickets can be edited through MCP');
    const next: Record<string, any> = { ...current, ...changes };
    run('UPDATE tickets SET title=?,description=?,desired_behavior=?,unacceptable_behavior=?,acceptance=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?',
      next.title, next.description, next.desired_behavior, next.unacceptable_behavior, next.acceptance, id);
    publish('ticket', { ticketId: id });
    return text({ id, status: 'draft' });
  }
  if (name === 'create_schedule') {
    const parsed = jobSchema.safeParse({ ...args, scope: args.scope || 'global', project_id: args.project_id || null });
    if (!parsed.success) throw Error(jobError(parsed.error));
    const j = parsed.data;
    const id = run('INSERT INTO scheduled_jobs(project_id,title,instructions,utc_time,timezone,enabled,scope,cron,next_run) VALUES (?,?,?,?,?,?,?,?,?)', j.project_id ?? null, j.title, j.instructions, j.utc_time, j.timezone, 1, j.scope, j.cron, nextRun(j)).lastInsertRowid;
    return text({ id: Number(id) });
  }
  throw Error('Unknown MCP tool');
}

export type McpOutcome =
  | { kind: 'result'; id: unknown; result: unknown }
  | { kind: 'accepted' }
  | { kind: 'error'; id: unknown; message: string; code?: number };

/**
 * Handles one JSON-RPC message. In-process callers acting for a user pass `actor`, which limits the
 * callable tools, and `requestId`, which makes `create_ticket` idempotent.
 */
export function handleMcpMessage(message: any, actor?: Actor, requestId?: string): McpOutcome {
  const id = message.id ?? null;
  try {
    if (message.method === 'initialize') return { kind: 'result', id, result: { protocolVersion: '2025-03-26', serverInfo: { name: 'DarkFab Manager', version: '1.0' }, capabilities: { tools: {} } } };
    if (message.method === 'notifications/initialized') return { kind: 'accepted' };
    if (message.method === 'tools/list') return { kind: 'result', id, result: { tools } };
    if (message.method === 'tools/call') return { kind: 'result', id, result: callTool(message.params?.name, message.params?.arguments, actor, requestId) };
    throw Error('Unsupported MCP method');
  } catch (e) {
    if (e instanceof ProfileError) {
      if (e.status === 400) return { kind: 'error', id, code: -32602, message: e.message };
      return { kind: 'result', id, result: { isError: true, content: [{ type: 'text', text: e.message }] } };
    }
    return { kind: 'error', id, message: String(e) };
  }
}
