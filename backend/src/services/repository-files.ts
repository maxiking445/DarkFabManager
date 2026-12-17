// Reads and writes the `.darkfab` folder inside a project repository.
import { existsSync, readFileSync, mkdirSync, writeFileSync, appendFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { row, run, json, parse } from '../db.ts';
import { isManagedProject } from '../http.ts';

const IGNORE_RULE = '/.darkfab/tickets/DF-*.json';
const SKIPPED_FOLDERS = ['node_modules', 'vendor', 'dist', 'build', 'target', 'data', 'coverage'];

/** Detects the toolchain of a repository folder and suggests project settings. */
export function inspectRepository(path: string) {
  const root = resolve(path), result: any = { git: existsSync(join(root, '.git')), suggestions: {} };
  if (existsSync(join(root, 'package.json'))) {
    try {
      const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
      result.suggestions = {
        languages: 'TypeScript / JavaScript', runtime: 'Node.js',
        packageManager: existsSync(join(root, 'pnpm-lock.yaml')) ? 'pnpm' : existsSync(join(root, 'yarn.lock')) ? 'yarn' : 'npm',
        installCommand: 'npm install',
        startCommand: pkg.scripts?.dev ? 'npm run dev' : pkg.scripts?.start ? 'npm start' : '',
        buildCommand: pkg.scripts?.build ? 'npm run build' : '',
        testCommand: pkg.scripts?.test ? 'npm test' : ''
      };
    } catch { result.warning = 'Could not parse package.json'; }
  }
  if (existsSync(join(root, 'pyproject.toml'))) result.suggestions = { ...result.suggestions, languages: 'Python', packageManager: 'pip' };
  if (existsSync(join(root, 'Cargo.toml'))) result.suggestions = { ...result.suggestions, languages: 'Rust', packageManager: 'cargo', buildCommand: 'cargo build', testCommand: 'cargo test' };
  if (existsSync(join(root, 'go.mod'))) result.suggestions = { ...result.suggestions, languages: 'Go', buildCommand: 'go build ./...', testCommand: 'go test ./...' };
  return result;
}

/** Lists the well-known build files found in a project's repository. */
export function projectBuildFiles(repoPath: string) {
  const found: any = {};
  for (const name of ['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'pom.xml']) {
    const path = join(repoPath, name);
    if (existsSync(path)) found[name] = name === 'package.json' ? JSON.parse(readFileSync(path, 'utf8')) : { present: true };
  }
  return found;
}

/** Keeps per-ticket spec files out of `git status` of the repository. */
function excludeTicketFiles(repoPath: string) {
  const exclude = join(repoPath, '.git', 'info', 'exclude');
  mkdirSync(join(repoPath, '.git', 'info'), { recursive: true });
  if (!existsSync(exclude) || !readFileSync(exclude, 'utf8').split(/\r?\n/).includes(IGNORE_RULE)) appendFileSync(exclude, `\n${IGNORE_RULE}\n`);
}

export function initializeRepository(p: any) {
  const root = join(p.repo_path, '.darkfab');
  mkdirSync(join(root, 'tickets'), { recursive: true });
  const definition = join(root, 'project.json');
  if (!isManagedProject(p.repo_path, p.github_repo, p.published_checkout) && !existsSync(definition)) {
    writeFileSync(definition, JSON.stringify({ schemaVersion: 1, name: p.name, definition: parse(p.definition, {}) }, null, 2) + '\n');
  }
  excludeTicketFiles(p.repo_path);
  return root;
}

/** Builds a read-only baseline definition and one draft ticket per top-level module. */
export function analyzeRepository(p: any) {
  const definition = parse<any>(p.definition, {});
  const readme = ['README.md', 'README.MD', 'readme.md'].map(n => join(p.repo_path, n)).find(existsSync);
  const overview = readme ? readFileSync(readme, 'utf8').slice(0, 12000) : '';
  const modules = readdirSync(p.repo_path, { withFileTypes: true })
    .filter(x => x.isDirectory() && !x.name.startsWith('.') && !SKIPPED_FOLDERS.includes(x.name))
    .slice(0, 12).map(x => x.name);
  const scripts = existsSync(join(p.repo_path, 'package.json'))
    ? (() => { try { return JSON.parse(readFileSync(join(p.repo_path, 'package.json'), 'utf8')).scripts || {}; } catch { return {}; } })()
    : {};
  const updated = { ...definition, repositoryOverview: overview, modules, scripts, analysisNote: 'Read-only baseline from repository names and README. Review every proposed ticket before approval.' };
  run('UPDATE projects SET definition=?,updated_at=CURRENT_TIMESTAMP WHERE id=?', json(updated), p.id);
  const root = join(p.repo_path, '.darkfab');
  mkdirSync(join(root, 'tickets'), { recursive: true });
  if (!isManagedProject(p.repo_path, p.github_repo, p.published_checkout)) writeFileSync(join(root, 'project.json'), JSON.stringify({ schemaVersion: 1, name: p.name, definition: updated }, null, 2) + '\n');
  excludeTicketFiles(p.repo_path);
  const created: number[] = [];
  for (const name of modules) {
    const title = `Document existing ${name} behavior`;
    if (row('SELECT 1 FROM tickets WHERE project_id=? AND title=?', p.id, title)) continue;
    const files = readdirSync(join(p.repo_path, name)).filter(n => !n.startsWith('.')).slice(0, 20);
    const description = `Baseline for ${name}. Found: ${files.join(', ') || 'no visible files'}. Review the implementation and replace this provisional description with observed behavior.`;
    const id = run('INSERT INTO tickets(project_id,title,description,desired_behavior,unacceptable_behavior,acceptance,status) VALUES (?,?,?,?,?,?,?)', p.id, title, description, 'Preserve the current user-visible behavior of this component. Record concrete examples after review.', 'Unintentional changes to existing behavior or public interfaces.', 'Document observed behavior and verify existing checks.', 'draft').lastInsertRowid;
    created.push(Number(id));
  }
  return { ok: true, modules, created, definition: updated };
}

/** Definition stored in the repository, used when a project is registered again. */
export function savedDefinition(path: string) {
  const saved = join(path, '.darkfab', 'project.json');
  return existsSync(saved) ? parse<any>(readFileSync(saved, 'utf8'), {}).definition || {} : {};
}

export function writeProjectDefinition(path: string, name: string, definition: unknown) {
  writeFileSync(join(path, '.darkfab', 'project.json'), JSON.stringify({ schemaVersion: 1, name, definition }, null, 2) + '\n');
}
