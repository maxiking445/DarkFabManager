// Builds a ZIP of the working files of a managed checkout, leaving out Git internals, private state and credentials.
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { crc32, deflateRaw } from 'node:zlib';
import { allowedPath } from '../http.ts';

/** A reason to refuse the export; `status` is the HTTP status of the answer. */
export class ArchiveError extends Error {
  constructor(message: string, readonly status: 409 | 422) { super(message); }
}

const MAX_FILE = 64 * 1024 * 1024, MAX_TOTAL = 256 * 1024 * 1024, MAX_FILES = 20000;
const deflate = promisify(deflateRaw);
const run = promisify(execFile);

// Matched against every part of a path, so folders and files are excluded at any depth.
const EXCLUDED_NAMES = [
  /^\.(git|darkfab|ssh|aws|config|codex|claude|gnupg|azure|gcloud|kube|docker|secrets?)$/,
  /^\.env/, /^\.?(npmrc|netrc|pypirc|pgpass|htpasswd|git-credentials)$/, /^_netrc$/,
  /^\.?(credentials?|secrets?)$/, /^\.?(credentials?|secrets?|auth)\.(json|ya?ml|toml|ini|xml|env|txt|properties)$/,
  /service[-_.]?account.*\.json$/, /firebase-adminsdk.*\.json$/, /^client_secret.*\.json$/,
  /^id_(rsa|dsa|ecdsa|ed25519)/, /\.(pem|key|p8|p12|pfx|ppk|crt|cer|der|jks|keystore|keychain|kdbx|gpg|pgp|asc)$/,
  /^ticket-state$/, /^manager\.sqlite/
];

export function isExcluded(path: string) {
  return path.split('/').some(part => EXCLUDED_NAMES.some(rule => rule.test(part.toLowerCase())));
}

// Best effort: well-known secret formats and values assigned to secret-sounding names.
const SECRET_CONTENT = [
  /-----BEGIN [A-Z0-9 ]*(PRIVATE KEY|CERTIFICATE)/,
  /\b(AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{36,}/, /\bgithub_pat_[A-Za-z0-9_]{50,}/,
  /\bsk-(ant-|proj-)?[A-Za-z0-9_-]{32,}/, /\b[sr]k_live_[A-Za-z0-9]{20,}/,
  /\bAIza[0-9A-Za-z_-]{35}/, /\bxox[baprs]-[A-Za-z0-9-]{20,}/, /\bnpm_[A-Za-z0-9]{36}\b/,
  /"type"\s*:\s*"service_account"/,
  // A password in the user part of a URL, as in database connection strings.
  /:\/\/[^\/\s:@"'$<{]{0,100}:(?![$<{*])[^\/\s@"'$<{]{1,200}@/
];

const PASSWORD_NAME = '(?:passw(?:or)?d|passphrase|pwd)';
const TOKEN_NAME = '(?:secret(?:[_-]?(?:access[_-]?)?key)?|token|api[_-]?key)';
// A type that may stand between the name and the sign, such as `Optional[bytes]` or Go's `string`.
const ANNOTATION = `(?:\\s*[?!]?\\s*:\\s*[A-Za-z_&*\\[][\\w.\\[\\]<>|&*' \\t]{0,80}?(?=\\s*=)|[ \\t]+(?:string|\\[\\]byte|u?int(?:8|16|32|64)?|float(?:32|64))(?=\\s*=))?`;
/** The name, an optional closing quote or bracket and type annotation, then the assignment sign. */
const assigned = (name: string) => `${name}["'\`]?\\]?(?:\\[\\w*\\])?${ANNOTATION}\\s*(?::=|=>|[:=])\\s*`;
// What may stand between the sign and a literal: brackets, calls that only convert it, or an environment fallback.
const WRAPPER = '(?:(?:(?:new\\s+)?(?:bytes|bytearray|str|String(?:::from)?|u?int(?:8|16|32|64)?|float|Number|BigInt|Decimal|SecretStr|SecretBytes|Buffer\\.from|\\[\\]byte)\\s*)?\\(\\s*' +
  '|(?:os\\.)?(?:getenv|environ\\.get)\\(\\s*["\'][^"\'\\r\\n]{0,100}["\']\\s*,\\s*' +
  '|[\\w.\\[\\]()"\']{1,100}?\\s*(?:\\|\\||\\?\\?|\\bor\\b)\\s*){0,4}';
// String prefixes such as Python's b"" and rb"", C's L"" and u8"", C#'s @"" and $"", and Rust's r#"".
const PREFIX = '(?:(?:u8|rb|br|rf|fr|[rbufln])(?=["\'#])|@\\$?|\\$@?)?#{0,5}';
const quoted = (min: number) => `${WRAPPER}${PREFIX}("""|'''|["'\`])((?:(?!\\1)[^\\r\\n]){${min},10000})\\1`;
// A number is a literal even without quotes: decimal, hex, octal or binary, with separators and type suffixes.
const numeric = (min: number) => `${WRAPPER}[+-]?(?=[\\w.']{${min}})((?:0[xob][\\da-f_']+|\\.?\\d[\\d_']*(?:\\.\\d*)?(?:e[+-]?\\d+)?)[a-z]{0,3})(?![\\w.])`;
// Any quoted or numeric password counts; tokens and keys need 8 characters, to leave short labels and limits alone.
const LITERAL_ASSIGNMENTS = [
  new RegExp(assigned(PASSWORD_NAME) + quoted(1), 'gi'),
  new RegExp(assigned(TOKEN_NAME) + quoted(8), 'gi'),
  new RegExp(assigned(PASSWORD_NAME) + numeric(1), 'gi'),
  new RegExp(assigned(TOKEN_NAME) + numeric(8), 'gi'),
  new RegExp(`<(?:${PASSWORD_NAME}|${TOKEN_NAME})>([^<\\r\\n]{1,10000})</`, 'gi')
];
// Without quotes: "name=value" to the end of the line, or "name: value" as a single word.
const UNQUOTED_ASSIGNMENTS = [PASSWORD_NAME, TOKEN_NAME].map(name =>
  new RegExp(`${name}(?:[ \\t]*=[ \\t]*|[ \\t]*:[ \\t]+(?=\\S+(?:[ \\t]+#.*|[ \\t]*)$))([^\\s"'\`=>].{0,500})`, 'gim'));
// In source code an unquoted word is a variable or a type, not a literal; numbers are matched above.
const SOURCE_FILE = /\.([cm]?[jt]sx?|py|rb|go|java|kt|rs|c|h|cc|cpp|hpp|cs|php|swift|scala|vue|svelte|html?|s?css)$/i;
// References and blanks that stand in for a value.
const PLACEHOLDER = /^(\$\{[^}]*\}|\$[A-Za-z_]\w*|\{\{[^}]*\}\}|<[^>]*>|\*+|null|none|true|false|~)[,;]?$/i;

export function containsSecret(content: Buffer, path: string) {
  // Dropping NUL bytes also reveals UTF-16 encoded text.
  const text = content.toString('latin1').replaceAll('\0', '');
  const assignments = SOURCE_FILE.test(path) ? LITERAL_ASSIGNMENTS : [...LITERAL_ASSIGNMENTS, ...UNQUOTED_ASSIGNMENTS];
  return SECRET_CONTENT.some(rule => rule.test(text)) || assignments.some(rule => {
    for (const match of text.matchAll(rule)) if (!PLACEHOLDER.test(match.at(-1)!.trim())) return true;
    return false;
  });
}

/** The real path of a project's checkout, if it is one of the manager's own checkouts under DATA_DIR/repos. */
async function managedCheckout(repoPath: string) {
  const missing = () => new ArchiveError('No managed Docker checkout exists for this project', 409);
  try {
    const root = await realpath(resolve(repoPath));
    const managed = await realpath(resolve(process.env.DATA_DIR || './data', 'repos'));
    if (!root.startsWith(managed + sep) || !allowedPath(repoPath)) throw missing();
    // A `.git` file or link could point to a repository outside the project.
    if (!(await lstat(join(root, '.git'))).isDirectory()) throw missing();
    return root;
  } catch (e) {
    if (e instanceof ArchiveError) throw e;
    throw missing();
  }
}

async function listFiles(root: string, ...options: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const args = ['-c', 'core.fsmonitor=false', `--git-dir=${join(root, '.git')}`, `--work-tree=${root}`, 'ls-files', '-z', '--exclude-standard', ...options];
  const result = await run('git', args, { cwd: root, env, encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, timeout: 60000 })
    .catch(() => { throw new ArchiveError('Could not list the project files', 422); });
  // Git only warns about folders it cannot read, which would silently shorten the archive.
  if (/could not|error:|fatal:/i.test(result.stderr.toString())) throw new ArchiveError('Could not read all project files', 422);
  const text = result.stdout.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(result.stdout)) throw new ArchiveError('A file name is not valid UTF-8', 422);
  return text.split('\0').filter(Boolean);
}

/** Reads one regular file of the checkout; `null` for everything that is deliberately left out. */
async function readProjectFile(root: string, path: string) {
  if (/[\\\x00-\x1f\x7f]/.test(path) || path.startsWith('/') || path.split('/').includes('..')) {
    throw new ArchiveError(`Unsafe file name: ${JSON.stringify(path)}`, 422);
  }
  const full = join(root, path);
  try {
    // A linked parent folder makes the real path differ from the listed one.
    if (await realpath(dirname(full)) !== dirname(full)) return null;
    const before = await lstat(full);
    if (!before.isFile()) return null;
    if (before.nlink > 1) throw new ArchiveError(`Hard linked file cannot be exported safely: ${path}`, 422);
    if (before.size > MAX_FILE) throw new ArchiveError(`File is too large to export: ${path}`, 422);
    const handle = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = await handle.stat();
      const content = await handle.readFile();
      const after = await handle.stat();
      if (opened.ino !== before.ino || opened.dev !== before.dev || after.mtimeMs !== before.mtimeMs || content.length !== before.size
        || await realpath(full) !== full) throw new ArchiveError(`File changed while it was read: ${path}`, 422);
      return { content, mode: before.mode, modified: before.mtime };
    } finally { await handle.close(); }
  } catch (e: any) {
    if (e instanceof ArchiveError) throw e;
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; // deleted in the working tree
    throw new ArchiveError(`Could not read file: ${path}`, 422);
  }
}

function dosDateTime(date: Date) {
  const year = Math.min(Math.max(date.getUTCFullYear(), 1980), 2107);
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate()
  };
}

/** Fixed-size record of little-endian fields, given as [byte width, value]. */
function record(...fields: [2 | 4, number][]) {
  const buffer = Buffer.alloc(fields.reduce((size, [width]) => size + width, 0));
  let offset = 0;
  for (const [width, value] of fields) offset = width === 2 ? buffer.writeUInt16LE(value, offset) : buffer.writeUInt32LE(value >>> 0, offset);
  return buffer;
}

/**
 * Reads, checks and compresses every file before returning, so a refusal never leaves a partial download.
 * The result is the ZIP as a list of chunks, ready to be streamed.
 */
export async function buildProjectArchive(repoPath: string, comment: string) {
  const root = await managedCheckout(repoPath);
  const ignored = new Set(await listFiles(root, '--cached', '--ignored'));
  const paths = [...new Set(await listFiles(root, '--cached', '--others'))].filter(p => !ignored.has(p) && !isExcluded(p)).sort();
  if (paths.length > MAX_FILES) throw new ArchiveError('The project has too many files to export', 422);

  const chunks: Buffer[] = [], directory: Buffer[] = [];
  let total = 0, offset = 0, count = 0;
  for (const path of paths) {
    const file = await readProjectFile(root, path);
    if (!file) continue;
    total += file.content.length;
    if (total > MAX_TOTAL) throw new ArchiveError('The project is too large to export', 422);
    if (containsSecret(file.content, path)) throw new ArchiveError(`Export stopped: ${path} appears to contain a secret. Remove it or add the file to .gitignore.`, 422);

    const name = Buffer.from(path, 'utf8'), data = await deflate(file.content), { time, date } = dosDateTime(file.modified);
    // Shared by both headers: version, UTF-8 flag, deflate, timestamp, checksum, sizes, name and extra length.
    const common: [2 | 4, number][] = [[2, 20], [2, 0x0800], [2, 8], [2, time], [2, date], [4, crc32(file.content)], [4, data.length], [4, file.content.length], [2, name.length], [2, 0]];
    const local = record([4, 0x04034b50], ...common);
    const mode = 0o100000 | (file.mode & 0o111 ? 0o755 : 0o644);
    directory.push(record([4, 0x02014b50], [2, 0x0314], ...common, [2, 0], [2, 0], [2, 0], [4, mode * 0x10000], [4, offset]), name);
    chunks.push(local, name, data);
    offset += local.length + name.length + data.length;
    count++;
  }
  const note = Buffer.from(comment, 'utf8').subarray(0, 0xffff);
  const size = directory.reduce((sum, part) => sum + part.length, 0);
  return [...chunks, ...directory, record([4, 0x06054b50], [2, 0], [2, 0], [2, count], [2, count], [4, size], [4, offset], [2, note.length]), note];
}
