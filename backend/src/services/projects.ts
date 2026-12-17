// Project and repository operations, shared by the HTTP routes and the MCP tools.
import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { row, run, json, importProjectTickets } from '../db.ts';
import { command } from '../process.ts';
import { ensureManagedClone } from '../repositories.ts';
import { allowedPath, isManagedProject } from '../http.ts';
import { projectSchema } from '../schemas.ts';
import { initializeAssignees } from '../engine/assignees.ts';
import { projectView } from '../serializers.ts';
import {
  analyzeRepository, initializeRepository, inspectRepository, projectBuildFiles, savedDefinition, writeProjectDefinition
} from './repository-files.ts';
import { fail, ServiceError } from './errors.ts';

const requireProject = (id: number) => row('SELECT * FROM projects WHERE id=?', id) ?? fail('Project not found', 404);

function requireRepository(id: number) {
  const p = requireProject(id);
  if (!allowedPath(p.repo_path) || !existsSync(join(p.repo_path, '.git'))) fail('A local Git repository is required');
  return p;
}

/** Resolves the repository folder for a create/update payload. */
async function resolveRepositoryPath(b: { github_repo?: string; repo_path?: string }): Promise<string> {
  if (b.github_repo) {
    try { return await ensureManagedClone(b.github_repo); } catch (e) { fail(String(e), 502); }
  }
  if (!b.repo_path || !allowedPath(b.repo_path) || !existsSync(join(b.repo_path, '.git'))) {
    fail('A local Git repository under PROJECT_ROOT is required');
  }
  return resolve(b.repo_path);
}

export function inspectPath(path: string) {
  if (!path || !allowedPath(path)) fail('Invalid repository path');
  return inspectRepository(path);
}

export function buildFiles(id: number) {
  return projectBuildFiles(requireProject(id).repo_path);
}

export function initializeProject(id: number) {
  const p = requireRepository(id);
  const path = initializeRepository(p);
  const imported = importProjectTickets(p.id);
  initializeAssignees();
  return { ok: true, path, imported };
}

export function analyzeProject(id: number) {
  return analyzeRepository(requireRepository(id));
}

function requireGithubProject(id: number) {
  const p = row('SELECT * FROM projects WHERE id=?', id);
  if (!p?.github_repo) fail('Project has no GitHub repository');
  return p;
}

async function openIssues(p: Record<string, any>, fields: string) {
  const result = await command('gh', ['issue', 'list', '--repo', p.github_repo, '--state', 'open', '--limit', '200', '--json', fields], p.repo_path, 30000);
  if (result.code) fail(result.stderr || 'Could not read GitHub issues', 502);
  return JSON.parse(result.stdout);
}

const upstream = (error: unknown) => error instanceof ServiceError ? error : new ServiceError(String(error), 502);

export async function listIssues(id: number) {
  const p = requireGithubProject(id);
  try {
    return await openIssues(p, 'number,title,body,url,labels');
  } catch (e) { throw upstream(e); }
}

export async function importIssues(id: number) {
  const p = requireGithubProject(id);
  try {
    const issues = await openIssues(p, 'number,title,body,url');
    const writer = row("SELECT id FROM agent_profiles WHERE role='writer' ORDER BY id LIMIT 1");
    const created = [];
    for (const issue of issues) {
      if (row('SELECT 1 FROM tickets WHERE project_id=? AND title=?', p.id, issue.title)) continue;
      const ticketId = run(
        'INSERT INTO tickets(project_id,title,description,desired_behavior,unacceptable_behavior,acceptance,instructions,agent_assignments,status) VALUES (?,?,?,?,?,?,?,?,?)',
        p.id, issue.title, issue.body || '', `Resolve the behavior described by GitHub issue #${issue.number}.`, 'Do not regress unrelated behavior.',
        `Issue: ${issue.url}`, 'Story Writer: check for duplicates, normalize the story and preserve the original issue context.',
        json(writer ? { clarify: writer.id } : {}), 'draft'
      ).lastInsertRowid;
      created.push(Number(ticketId));
    }
    return { created, found: issues.length, role: writer ? 'writer' : 'default' };
  } catch (e) { throw upstream(e); }
}

export async function createProject(input: unknown) {
  const parsed = projectSchema.safeParse(input);
  if (!parsed.success) fail('Invalid project fields');
  const b = parsed.data;
  const path = await resolveRepositoryPath(b);
  const definition = Object.keys(b.definition || {}).length ? b.definition : savedDefinition(path);
  const id = run('INSERT INTO projects(name,definition,repo_path,github_repo,target_branch) VALUES (?,?,?,?,?)', b.name.trim(), json(definition || {}), path, b.github_repo || '', b.target_branch || 'main').lastInsertRowid;
  const imported = importProjectTickets(Number(id));
  initializeAssignees();
  return { id: Number(id), imported };
}

export async function updateProject(id: number, input: unknown) {
  const parsed = projectSchema.safeParse(input);
  if (!parsed.success) fail('Invalid project fields');
  const b = parsed.data;
  requireProject(id);
  const path = await resolveRepositoryPath(b);
  const previous = requireProject(id);
  if (path !== previous.repo_path && row('SELECT 1 FROM tickets WHERE project_id=?', id)) fail('Move ticket files before changing the repository path');
  run('UPDATE projects SET name=?,definition=?,repo_path=?,github_repo=?,target_branch=?,updated_at=CURRENT_TIMESTAMP WHERE id=?', b.name.trim(), json(b.definition || {}), path, b.github_repo || '', b.target_branch || 'main', id);
  if (!isManagedProject(path, b.github_repo || '') && existsSync(join(path, '.darkfab', 'project.json'))) writeProjectDefinition(path, b.name, b.definition || {});
  return { ok: true };
}

export const getProject = (id: number) => projectView(requireProject(id));

/** Partial update: the supplied fields are merged into the current project, which is then validated as a whole. */
export function patchProject(id: number, patch: Record<string, unknown>) {
  const current: Record<string, any> = getProject(id);
  return updateProject(id, { ...Object.fromEntries(Object.keys(projectSchema.shape).map(key => [key, current[key]])), ...patch });
}
