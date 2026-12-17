// "Publish to GitHub": creates a new repository for a project that only has its internal checkout and links it.
// Nothing in the checkout changes until the push has succeeded.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { row, run } from '../db.ts';
import { command } from '../process.ts';
import { redact } from '../redact.ts';
import { allowedPath } from '../http.ts';

export class PublishError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

const LISTED = 1000;

/** DarkFab's own files, which must never be part of a publish. */
const INTERNAL = /(^|\/)\.darkfab(\/|$)|(^|\/)manager\.sqlite(-wal|-shm)?$/i;
/** File names that normally hold credentials. */
const CREDENTIAL = new RegExp('(^|/)(' + [
  '\\.env(\\.[^/]*)?', '[^/]*\\.env', '\\.envrc', '\\.npmrc', '\\.netrc', '_netrc', '\\.pypirc', '\\.git-credentials', '\\.pgpass', '\\.my\\.cnf', '\\.htpasswd',
  '\\.aws/(credentials|config)', '\\.azure/(accessTokens|msal_token_cache)\\.json', '\\.docker/config\\.json', '\\.dockercfg', '\\.kube/config', 'kubeconfig',
  'id_(rsa|dsa|ecdsa|ed25519)(_sk)?', 'credentials', '\\.?credentials\\.(json|ya?ml|xml|csv|ini)', 'secrets?\\.(json|ya?ml|toml|ini|env)',
  'config/database\\.ya?ml', 'application_default_credentials\\.json', 'service[-_]?account[^/]*\\.json', 'client_secret[^/]*\\.json', 'auth\\.json', 'hosts\\.yml',
  '[^/]*\\.(pem|key|p12|pfx|ppk|jks|keystore|kdbx|tfstate|tfvars)(\\.backup)?'
].join('|') + ')$', 'i');
const TEMPLATE = /\.(example|sample|template|dist)$/i;
/** High-confidence token shapes (POSIX extended regular expression for `git log -G`). */
const SECRET_TOKEN = [
  '-----BEGIN [A-Z0-9 ]*PRIVATE KEY( BLOCK)?-----', 'gh[pousr]_[A-Za-z0-9]{36}', 'github_pat_[A-Za-z0-9_]{60}', 'glpat-[A-Za-z0-9_-]{20}',
  'sk-ant-[A-Za-z0-9_-]{40}', 'sk-(proj|svcacct)-[A-Za-z0-9_-]{40}', 'sk_live_[A-Za-z0-9]{24}', '(AKIA|ASIA)[0-9A-Z]{16}',
  'AIza[0-9A-Za-z_-]{35}', 'xox[abprs]-[0-9]{8,}-[A-Za-z0-9-]{10,}', 'npm_[A-Za-z0-9]{36}', 'sk-[A-Za-z0-9]{32,}',
  'eyJ[A-Za-z0-9_-]{10,}[.]eyJ[A-Za-z0-9_-]{10,}[.][A-Za-z0-9_-]{10,}'
].join('|');
/** Credential settings with a literal value (matched ignoring case). */
const SECRET_SETTING = '(aws_?secret_?access_?key|secret_?access_?key|aws_?session_?token|client_?secret|accountkey)["\']?[[:space:]]*[:=][[:space:]]*["\']?[A-Za-z0-9/+_~-]{32,}';

// Passwords, API keys and other secrets have no fixed shape: git finds candidate lines, which are then checked for a literal value.
/** POSIX extended regular expression for `git log -G`, matched ignoring case. */
const VALUE_CANDIDATE = '(password|passwd|pwd|passphrase|secret|key|token|key[_-]?base)["\'`]?]?[[:space:]]*[:=]|://[^/[:space:]]*:[^/[:space:]]+@|bearer[[:space:]]+[A-Za-z0-9._~+/-]{20}|<(password|passwd|pwd)>';
const PASSWORD_KEY = /(?:password|passwd|pwd|passphrase)/.source;
/** Setting names that hold a generic secret, also as the end of a longer name such as `STRIPE_API_KEY`. */
const SECRET_KEY = /(?:api[_-]?key|secret|secret[_-]?key(?:[_-]?base)?|access[_-]?key|private[_-]?key|auth[_-]?key|encryption[_-]?key|signing[_-]?key|token)/.source;
/** `key = "value"` in any file, also with a type annotation. */
const quoted = (key: string) => new RegExp(key + /["'`]?\]?(?:\s*:\s*\w+(?=\s*=))?\s*(?:=>|:=|[:=])\s*(["'`])((?:(?!\1)\S){3,})\1/.source, 'i');
/** `key: value` without quotes, which is only a literal in configuration files. */
const plain = (key: string) => new RegExp(/^\s*(?:-\s+)?(?:export\s+|ENV\s+)?[\w.-]*/.source + key + /\s*[:=]\s*([^\s"'`#]{3,})\s*(?:#.*)?$/.source, 'i');
const QUOTED_PASSWORD = quoted(PASSWORD_KEY), PLAIN_PASSWORD = plain(PASSWORD_KEY);
const QUOTED_SECRET = quoted(SECRET_KEY), PLAIN_SECRET = plain(SECRET_KEY);
/** `Password=value` inside a connection string. */
const CONNECTION_PASSWORD = /;\s*(?:password|pwd)\s*=\s*([^;"'\s]{3,})/i;
const XML_PASSWORD = /<(?:password|passwd|pwd)>([^<\s]{3,})<\//i;
const BEARER = /\bbearer\s+((?=[A-Za-z._~+/-]*\d)[A-Za-z0-9._~+/-]{20,})/i;
const CONFIG_FILE = /(\.(ya?ml|ini|properties|conf|cfg|cnf|toml|env)|(^|\/)(\.env|Dockerfile)[^/]*)$/i;
const URL_PASSWORD = /\b(?:https?|ftp|postgres(?:ql)?|mysql|mariadb|mongodb|rediss?|amqps?)(?:\+\w+)?:\/\/[^/\s:@"']*:([^/\s@"']+)@/i;
/** References to a value stored elsewhere and obvious placeholders. */
const PLACEHOLDER = /^([$<{%!*&|>[]|\/run\/secrets\/|(null|nil|none|true|false|string|undefined|change[-_]?me|x+|~)[,;]?$)/i;

/** Names of settings, headers or storage entries (`access_token`, `X-API-KEY`) and version ranges, not secrets. */
const NAME = /^(?:(?:[a-z]+|[A-Z]+)(?:[_.:\/-](?:[a-z]+|[A-Z]+))+[,;]?$|[\^~>=])/;

function hasSecret(file: string, line: string) {
  const config = CONFIG_FILE.test(file);
  const passwords = [QUOTED_PASSWORD.exec(line)?.[2], config ? PLAIN_PASSWORD.exec(line)?.[1] : undefined,
    URL_PASSWORD.exec(line)?.[1], CONNECTION_PASSWORD.exec(line)?.[1], XML_PASSWORD.exec(line)?.[1], BEARER.exec(line)?.[1]];
  // Generic keys also name many harmless settings, so their value must look like a secret.
  const secrets = [QUOTED_SECRET.exec(line)?.[2], config ? PLAIN_SECRET.exec(line)?.[1] : undefined]
    .filter(value => value !== undefined && value.length >= 8 && !NAME.test(value));
  return [...passwords, ...secrets].some(value => value !== undefined && !PLACEHOLDER.test(value));
}

async function exec(bin: string, args: string[], cwd: string, timeout = 120000) {
  const result = await command(bin, args, cwd, timeout);
  if (result.code !== 0) throw new PublishError(redact(`${args.slice(0, bin === 'gh' ? 2 : 1).join(' ').replace(/^/, bin + ' ')} failed: ${(result.stderr || result.stdout).trim()}`), 502);
  return result.stdout;
}
const git = (cwd: string, ...args: string[]) => exec('git', args, cwd);
const paths = (output: string) => [...new Set(output.split('\0').map(x => x.replace(/^\n+/, '')).filter(Boolean))];

function publishableProject(id: number) {
  const p = row('SELECT * FROM projects WHERE id=?', id);
  if (!p) throw new PublishError('Project not found', 404);
  if (p.github_repo) throw new PublishError(`Project is already linked to ${p.github_repo}`, 409);
  if (!allowedPath(p.repo_path) || !existsSync(join(p.repo_path, '.git'))) throw new PublishError('A local Git repository under PROJECT_ROOT is required');
  return p;
}

async function inspect(p: any) {
  const cwd = p.repo_path, blockers: string[] = [];
  const head = await command('git', ['rev-parse', '--verify', '-q', 'HEAD'], cwd);
  const commit = head.code === 0 ? head.stdout.trim() : '';
  const branch = (await command('git', ['symbolic-ref', '--short', '-q', 'HEAD'], cwd)).stdout.trim();
  const uncommitted = paths(await git(cwd, 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'))
    .map(x => x.slice(3)).filter(file => !INTERNAL.test(file));
  if (!branch) blockers.push('The checkout is not on a branch (detached HEAD). Check out a branch first.');
  if (!commit) blockers.push('The repository has no commits yet. Commit the files you want to publish first.');
  if (branch && branch !== p.target_branch && (await command('git', ['show-ref', '--verify', '-q', `refs/heads/${p.target_branch}`], cwd)).code === 0)
    blockers.push(`The checkout is on "${branch}" but the project's target branch is "${p.target_branch}". Check out the target branch or change it in the project settings.`);
  if ((await command('git', ['remote', 'get-url', 'origin'], cwd)).code === 0)
    blockers.push('The checkout already has an "origin" remote. It is not overwritten; remove it first if it is no longer needed.');

  let files: string[] = [], commitCount = 0;
  if (commit) {
    files = paths(await git(cwd, 'ls-tree', '-r', '-z', '--name-only', commit));
    commitCount = Number(await git(cwd, 'rev-list', '--count', commit));
    // A push uploads the whole history, so files that were deleted later count too.
    const log = ['log', '-m', '--root', '--no-renames', '--no-textconv', '--format=', '--name-only', '-z'];
    const history = paths(await git(cwd, ...log, commit));
    const list = (found: string[]) => found.slice(0, 10).join(', ') + (found.length > 10 ? ` and ${found.length - 10} more` : '');
    const internal = history.filter(file => INTERNAL.test(file));
    if (internal.length) blockers.push(`DarkFab internal files are committed in this branch's history: ${list(internal)}. Remove them from the history before publishing.`);
    const credentials = history.filter(file => CREDENTIAL.test(file) && !TEMPLATE.test(file));
    if (credentials.length) blockers.push(`Files that usually hold credentials are committed in this branch's history: ${list(credentials)}. Remove them from the history before publishing.`);
    const search = async (...pattern: string[]) => paths(await git(cwd, ...log, '--text', ...pattern, commit));
    const secrets = [...new Set([...await search(`-G${SECRET_TOKEN}`), ...await search('--regexp-ignore-case', `-G${SECRET_SETTING}`)])];
    if (secrets.length) blockers.push(`Possible access tokens or private keys were found in the history of: ${list(secrets)}. Remove them from the history before publishing.`);
    const literals: string[] = [];
    for (const file of await search('--regexp-ignore-case', `-G${VALUE_CANDIDATE}`)) {
      const patch = await git(cwd, 'log', '-m', '--root', '--no-renames', '--no-textconv', '--no-ext-diff', '--no-color', '--text', '--format=', '-p', '--unified=0', commit, '--', `:(literal)${file}`);
      if (patch.split('\n').some(line => line.startsWith('+') && !line.startsWith('+++ ') && hasSecret(file, line.slice(1)))) literals.push(file);
    }
    if (literals.length) blockers.push(`Possible passwords, API keys or other secrets were found in the history of: ${list(literals)}. Remove them from the history before publishing.`);
    // Commit messages are pushed as well.
    const messages = (await git(cwd, 'log', '-E', `--grep=${SECRET_TOKEN}`, '--format=%h', commit)).split('\n').filter(Boolean);
    if (messages.length) blockers.push(`Possible access tokens or private keys were found in the messages of commits: ${list(messages)}. Remove them from the history before publishing.`);
  }
  return { branch, commit, commitCount, files, uncommitted, blockers };
}

async function account(cwd: string) {
  const login = (await exec('gh', ['api', 'user', '--jq', '.login'], cwd, 30000)).trim();
  if (!/^[A-Za-z0-9-]+$/.test(login)) throw new PublishError('Could not determine the signed-in GitHub account', 502);
  return login;
}

export async function publishPreview(id: number) {
  const p = publishableProject(id);
  const state = await inspect(p);
  return {
    ...state,
    owner: await account(p.repo_path),
    suggestedName: String(p.name).replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 100) || 'project',
    files: state.files.slice(0, LISTED), fileCount: state.files.length,
    uncommitted: state.uncommitted.slice(0, LISTED)
  };
}

const active = new Set<number>();

export async function publishProject(id: number, input: { name: string; visibility: 'private' | 'public'; commit: string }) {
  if (active.has(id)) throw new PublishError('This project is already being published', 409);
  active.add(id);
  try { return await publishLocked(id, input); }
  finally { active.delete(id); }
}

async function publishLocked(id: number, { name, visibility, commit }: { name: string; visibility: 'private' | 'public'; commit: string }) {
  const p = publishableProject(id), cwd = p.repo_path;
  const state = await inspect(p);
  if (state.blockers.length) throw new PublishError(state.blockers.join(' '), 409);
  if (state.commit !== commit) throw new PublishError('The branch changed since the preview. Review the preview again.', 409);
  const repo = `${await account(cwd)}/${name}`, url = `https://github.com/${repo}`, remote = `${url}.git`;
  if ((await command('gh', ['repo', 'view', repo, '--json', 'name'], cwd, 30000)).code === 0)
    throw new PublishError(`${repo} already exists on GitHub. Nothing was changed; choose another name.`, 409);
  // `gh repo create` fails for an existing name, so a repository is never reused or overwritten.
  await exec('gh', ['repo', 'create', repo, `--${visibility}`], cwd);
  let remoteAdded = false;
  try {
    await exec('git', ['push', '--no-follow-tags', remote, `${commit}:refs/heads/${state.branch}`], cwd, 600000);
    await git(cwd, 'remote', 'add', 'origin', remote);
    remoteAdded = true;
    await git(cwd, 'update-ref', `refs/remotes/origin/${state.branch}`, commit);
    await git(cwd, 'config', `branch.${state.branch}.remote`, 'origin');
    await git(cwd, 'config', `branch.${state.branch}.merge`, `refs/heads/${state.branch}`);
    const linked = run("UPDATE projects SET github_repo=?,target_branch=?,published_checkout=1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND github_repo='' AND repo_path=?",
      repo, state.branch, id, p.repo_path);
    if (!linked.changes) throw new PublishError('The project was changed while publishing', 409);
  } catch (error) {
    if (remoteAdded) await command('git', ['remote', 'remove', 'origin'], cwd);
    const reason = redact(error instanceof Error ? error.message : String(error));
    throw new PublishError(`${reason}\nThe project was not linked and is still usable. The repository ${url} was already created and is left on GitHub; delete it there or choose another name before retrying.`, 502);
  }
  return { repo, url };
}
