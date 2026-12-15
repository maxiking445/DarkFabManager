/** Removes credentials and secrets from diagnostic text before it is stored, streamed or shown. */
const MASK = '[REDACTED]';

const SECRET_ENV = /^[A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)[A-Za-z0-9_]*$/i;

/** Values of environment variables whose names contain KEY, TOKEN, SECRET or PASSWORD. */
function envSecrets(env: NodeJS.ProcessEnv): string[] {
  return Object.entries(env)
    .filter(([name, value]) => SECRET_ENV.test(name) && typeof value === 'string' && value.length >= 6)
    .map(([, value]) => value as string)
    .sort((a, b) => b.length - a.length);
}

/** Keeps method, host and path of a URL; drops credentials, query values and fragments. */
function cleanUrl(raw: string): string {
  const match = /^([a-z][a-z0-9+.-]*:\/\/)(?:[^\s/?#@]*@)?([^\s/?#]*)([^\s?#]*)(?:\?([^\s#]*))?(?:#\S*)?$/i.exec(raw);
  if (!match) return raw;
  const [, scheme, host, path, query] = match;
  const names = query ? query.split('&').map(part => part.split('=')[0]).filter(Boolean) : [];
  return `${scheme}${host}${path}${names.length ? '?' + names.map(name => `${name}=${MASK}`).join('&') : ''}`;
}

export function redact(text: unknown, env: NodeJS.ProcessEnv = process.env): string {
  let out = String(text ?? '');
  for (const value of envSecrets(env)) out = out.split(value).join(MASK);
  out = out.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)\]]+/gi, cleanUrl);
  out = out.replace(/\b(authorization|proxy-authorization)(["']?\s*[:=]\s*["']?)[^\r\n"']*/gi, `$1$2${MASK}`);
  out = out.replace(/\b(set-cookie|cookie)(["']?\s*[:=]\s*["']?)[^\r\n"']*/gi, `$1$2${MASK}`);
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+\/=-]+/gi, `Bearer ${MASK}`);
  out = out.replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,})/g, MASK);
  // key=value / "key": "value" pairs for secret-looking names, including auth codes
  out = out.replace(/(["']?[A-Za-z0-9_.-]*(?:api[_-]?key|token|secret|password|passwd|authorization[_-]?code|auth[_-]?code|device[_-]?code|user[_-]?code|code[_-]?verifier|client[_-]?secret)[A-Za-z0-9_.-]*["']?\s*[:=]\s*)(["']?)[^\s"',;&}]+/gi, `$1$2${MASK}`);
  // login flows print "enter code: ABCD-1234" or "authorization code ..."
  out = out.replace(/\b((?:authorization|auth|device|verification|login|one-time)\s+code\s*(?:is\s*)?[:=]?\s*)[A-Za-z0-9_-]{4,}/gi, `$1${MASK}`);
  return out;
}

/** Last lines of stderr, redacted, for failure context. */
export function stderrTail(stderr: string, lines = 20): string {
  return redact(stderr.trim().split('\n').slice(-lines).join('\n'));
}
