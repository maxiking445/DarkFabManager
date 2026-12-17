import type { FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { row, run, json, parse, importProjectTickets } from '../db.ts';
import { command } from '../process.ts';
import { ensureManagedClone } from '../repositories.ts';
import { allowedPath, bad, body, isManagedProject, params } from '../http.ts';
import { projectSchema } from '../schemas.ts';
import { initializeAssignees } from '../engine/assignees.ts';
import {
  analyzeRepository, initializeRepository, inspectRepository, projectBuildFiles, savedDefinition, writeProjectDefinition
} from '../services/repository-files.ts';
import { launchRuntime, normalizeLaunch, syncDeliverableTicket } from '../services/launch.ts';

/** Resolves the repository folder for a create/update payload or answers with an error. */
async function resolveRepositoryPath(b: { github_repo?: string; repo_path?: string }, reply: any): Promise<string | undefined> {
  if (b.github_repo) {
    try { return await ensureManagedClone(b.github_repo); } catch (e) { bad(reply, String(e), 502); return; }
  }
  if (!b.repo_path || !allowedPath(b.repo_path) || !existsSync(join(b.repo_path, '.git'))) {
    bad(reply, 'A local Git repository under PROJECT_ROOT is required');
    return;
  }
  return resolve(b.repo_path);
}

/** Returns the definition with a normalized `launch`, or answers with an error. */
function withLaunch(definition: Record<string, unknown>, reply: any): Record<string, unknown> | undefined {
  if (definition.launch === undefined) return definition;
  const launch = normalizeLaunch(definition.launch);
  if (!launch) { bad(reply, 'Invalid launch format'); return; }
  return { ...definition, launch };
}

/** Updates an existing `.darkfab/project.json`; managed clones are left unmodified. */
function saveProjectFile(path: string, repo: string, name: string, definition: unknown) {
  if (!isManagedProject(path, repo) && existsSync(join(path, '.darkfab', 'project.json'))) writeProjectDefinition(path, name, definition);
}

export async function projectRoutes(app: FastifyInstance) {
  app.get('/api/launch-runtime', async () => launchRuntime());

  app.get('/api/inspect', async (req: any, reply) => {
    const path = String(req.query.path || '');
    if (!path || !allowedPath(path)) return bad(reply, 'Invalid repository path');
    return inspectRepository(path);
  });

  app.get('/api/projects/:id/inspect', async (req: any, reply) => {
    const p = row('SELECT * FROM projects WHERE id=?', params(req));
    if (!p) return bad(reply, 'Project not found', 404);
    return projectBuildFiles(p.repo_path);
  });

  app.post('/api/projects/:id/initialize', async (req: any, reply) => {
    const p = row('SELECT * FROM projects WHERE id=?', params(req));
    if (!p) return bad(reply, 'Project not found', 404);
    if (!allowedPath(p.repo_path) || !existsSync(join(p.repo_path, '.git'))) return bad(reply, 'A local Git repository is required');
    const path = initializeRepository(p);
    const imported = importProjectTickets(p.id);
    initializeAssignees();
    return { ok: true, path, imported };
  });

  app.post('/api/projects/:id/analyze', async (req: any, reply) => {
    const p = row('SELECT * FROM projects WHERE id=?', params(req));
    if (!p) return bad(reply, 'Project not found', 404);
    if (!allowedPath(p.repo_path) || !existsSync(join(p.repo_path, '.git'))) return bad(reply, 'A local Git repository is required');
    return analyzeRepository(p);
  });

  app.get('/api/projects/:id/issues', async (req: any, reply) => {
    const p = row('SELECT * FROM projects WHERE id=?', params(req));
    if (!p?.github_repo) return bad(reply, 'Project has no GitHub repository');
    try {
      const result = await command('gh', ['issue', 'list', '--repo', p.github_repo, '--state', 'open', '--limit', '200', '--json', 'number,title,body,url,labels'], p.repo_path, 30000);
      if (result.code) return bad(reply, result.stderr || 'Could not read GitHub issues', 502);
      return JSON.parse(result.stdout);
    } catch (e) { return bad(reply, String(e), 502); }
  });

  app.post('/api/projects/:id/import-issues', async (req: any, reply) => {
    const p = row('SELECT * FROM projects WHERE id=?', params(req));
    if (!p?.github_repo) return bad(reply, 'Project has no GitHub repository');
    try {
      const result = await command('gh', ['issue', 'list', '--repo', p.github_repo, '--state', 'open', '--limit', '200', '--json', 'number,title,body,url'], p.repo_path, 30000);
      if (result.code) return bad(reply, result.stderr || 'Could not read GitHub issues', 502);
      const issues = JSON.parse(result.stdout);
      const writer = row("SELECT id FROM agent_profiles WHERE role='writer' ORDER BY id LIMIT 1");
      const created = [];
      for (const issue of issues) {
        if (row('SELECT 1 FROM tickets WHERE project_id=? AND title=?', p.id, issue.title)) continue;
        const id = run(
          'INSERT INTO tickets(project_id,title,description,desired_behavior,unacceptable_behavior,acceptance,instructions,agent_assignments,status) VALUES (?,?,?,?,?,?,?,?,?)',
          p.id, issue.title, issue.body || '', `Resolve the behavior described by GitHub issue #${issue.number}.`, 'Do not regress unrelated behavior.',
          `Issue: ${issue.url}`, 'Story Writer: check for duplicates, normalize the story and preserve the original issue context.',
          json(writer ? { clarify: writer.id } : {}), 'draft'
        ).lastInsertRowid;
        created.push(Number(id));
      }
      return { created, found: issues.length, role: writer ? 'writer' : 'default' };
    } catch (e) { return bad(reply, String(e), 502); }
  });

  app.post('/api/projects', async (req: any, reply) => {
    const parsed = projectSchema.safeParse(body(req));
    if (!parsed.success) return bad(reply, 'Invalid project fields');
    const b = parsed.data;
    const path = await resolveRepositoryPath(b, reply);
    if (!path) return;
    // A new project keeps the brief already stored in the repository; blank form fields do not erase it.
    const saved = savedDefinition(path);
    const submitted = Object.entries(b.definition || {})
      .filter(([key, value]) => !(key in saved) || !(value === '' || (Array.isArray(value) && !value.length)));
    const definition = withLaunch({ ...saved, ...Object.fromEntries(submitted) }, reply);
    if (!definition) return;
    const id = run('INSERT INTO projects(name,definition,repo_path,github_repo,target_branch) VALUES (?,?,?,?,?)', b.name.trim(), json(definition), path, b.github_repo || '', b.target_branch || 'main').lastInsertRowid;
    saveProjectFile(path, b.github_repo || '', b.name.trim(), definition);
    const imported = importProjectTickets(Number(id));
    syncDeliverableTicket(Number(id), undefined);
    initializeAssignees();
    return reply.code(201).send({ id: Number(id), imported });
  });

  app.put('/api/projects/:id', async (req: any, reply) => {
    const parsed = projectSchema.safeParse(body(req)), id = params(req);
    if (!parsed.success) return bad(reply, 'Invalid project fields');
    const b = parsed.data;
    if (!row('SELECT 1 FROM projects WHERE id=?', id)) return bad(reply, 'Project not found', 404);
    const path = await resolveRepositoryPath(b, reply);
    if (!path) return;
    const previous = row('SELECT repo_path,definition FROM projects WHERE id=?', id)!;
    if (path !== previous.repo_path && row('SELECT 1 FROM tickets WHERE project_id=?', id)) return bad(reply, 'Move ticket files before changing the repository path');
    // Fields that were not submitted keep their saved values; submitted blanks clear them.
    const definition = withLaunch({ ...savedDefinition(path), ...parse<any>(previous.definition, {}), ...b.definition }, reply);
    if (!definition) return;
    run('UPDATE projects SET name=?,definition=?,repo_path=?,github_repo=?,target_branch=?,updated_at=CURRENT_TIMESTAMP WHERE id=?', b.name.trim(), json(definition), path, b.github_repo || '', b.target_branch || 'main', id);
    saveProjectFile(path, b.github_repo || '', b.name.trim(), definition);
    syncDeliverableTicket(id, parse<any>(previous.definition, {}).launch);
    initializeAssignees();
    return { ok: true };
  });
}
