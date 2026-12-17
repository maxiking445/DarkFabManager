/** Removes credentials and secrets from diagnostic text before it is stored, streamed or shown. */
const MASK = '[REDACTED]';

// The screenshot grant is a bearer token under a neutral name, so that agent CLIs keep it in their shells.
const SECRET_ENV = /KEY|TOKEN|SECRET|PASSWORD|^DARKFAB_CAPTURE_REQUEST$/i;

/** Values of environment variables whose names contain KEY, TOKEN, SECRET or PASSWORD. */
function envSecrets(env: NodeJS.ProcessEnv): string[] {
  const values = Object.entries(env)
    .filter(([name]) => SECRET_ENV.test(name))
    // Multi-line values are also matched line by line, as logs arrive one line at a time.
    .flatMap(([, value = '']) => [value, JSON.stringify(value).slice(1, -1), ...value.split('\n').filter(line => line.length >= 16 && !line.startsWith('-----'))])
    .filter(value => value.trim());
  return [...new Set(values)];
}

/** Masks every occurrence of each value, however short and even inside a longer word. */
function maskValues(text: string, values: string[]): string {
  if (!values.length) return text;
  // One pass that also matches the mask itself, so a short value such as "ACT" cannot mangle an earlier mask.
  const pattern = [...values, MASK].sort((a, b) => b.length - a.length)
    .map(value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return text.replace(new RegExp(pattern, 'g'), () => MASK);
}

/** Drops fragments and query values from absolute or relative URLs; parameter names stay. */
function cleanTarget(token: string, isUrl = false): string {
  const trailing = /[),.;:'?#]*$/.exec(token)![0];
  const target = token.slice(0, token.length - trailing.length);
  const start = target.search(/[?#]/);
  if (start < 0) return token;
  const head = target.slice(0, start), tail = target.slice(start);
  const isPath = head.includes('/');
  if (!isUrl && !isPath && !/^\?[^=&#]+=/.test(tail)) return token;
  // "owner/repo#12" is an issue reference, not a URL fragment.
  if (!isUrl && /^#\d+$/.test(tail) && /^[\w.-]+\/[\w.-]+$/.test(head.replace(/^\W+/, ''))) return token;
  const query = tail.startsWith('?') ? tail.slice(1).split('#')[0] : '';
  const params = query.split('&').filter(Boolean).map(part => part.includes('=') ? `${part.split('=')[0]}=${MASK}` : MASK);
  return `${head}${params.length ? '?' + params.join('&') : ''}${trailing}`;
}

export function redact(text: unknown, env: NodeJS.ProcessEnv = process.env): string {
  let out = String(text ?? '');
  out = maskValues(out, envSecrets(env));
  out = out.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#"'<>]*@/gi, '$1');
  // What follows a request method is a URL, even without a slash.
  out = out.replace(/\b((?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+)([^\s"<>`]*[?#][^\s"<>`]*)/g, (_, method, target) => method + cleanTarget(target, true));
  out = out.replace(/[^\s"<>`]*[?#][^\s"<>`]*/g, token => cleanTarget(token));
  // Headers: a quoted value ends at its quote, a bare one at the end of the line.
  out = out.replace(/\b(authorization|set-cookie|cookie)(["']?\s*[:=]\s*)(?:(["'])(?:(?!\3)[^\r\n])*|[^\r\n]+)/gi, `$1$2$3${MASK}`);
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+\/=-]+/gi, `Bearer ${MASK}`);
  out = out.replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,})/g, MASK);
  // key=value / "key": "value" pairs for secret-looking names, including auth codes
  out = out.replace(/(["']?[A-Za-z0-9_.-]*(?:api[_-]?key|token|secret|password|passwd|authorization[_-]?code|auth[_-]?code|device[_-]?code|user[_-]?code|code[_-]?verifier|client[_-]?secret)[A-Za-z0-9_.-]*["']?\s*[:=]\s*)(?:(["'])(?:(?!\2)[^\r\n])*|[^\s"',;&}]+)/gi, `$1$2${MASK}`);
  // Login flows print "Enter code: ABCD-1234", "authorization code ..." or a bare device code below the prompt.
  out = out.replace(/\b((?:(?:authorization|auth|device|verification|login|one-time)\s+code|enter\s+(?:(?:the|this|your)\s+)?code)(?:\s+is\b)?\s*[:=]\s*)[A-Za-z0-9_#-]{4,}/gi, `$1${MASK}`);
  out = out.replace(/\b((?:authorization|auth|device|verification|login|one-time)\s+code\s+(?:is\s+)?)(?=[A-Za-z_-]*\d|[A-Z0-9]{4}-)[A-Za-z0-9_-]{4,}/gi, `$1${MASK}`);
  out = out.replace(/(\b[Cc]ode\b[\s\S]{0,80}?)\b[A-Z0-9]{4}-[A-Z0-9]{4,6}\b/g, `$1${MASK}`);
  out = out.replace(/([?&\s]code=)[A-Za-z0-9._~#-]{6,}/g, `$1${MASK}`);
  return out;
}

/** Last lines of stderr, redacted, for failure context. */
export function stderrTail(stderr: string, lines = 20): string {
  return redact(stderr.trim()).split('\n').slice(-lines).join('\n');
}

/** An error with its causes, which carry the real reason behind messages such as "fetch failed". */
export function describeError(error: unknown): string {
  let text = String(error);
  for (let cause = (error as any)?.cause, depth = 0; cause && depth < 3; cause = cause.cause, depth++) text += `\nCaused by: ${String(cause)}${cause.code ? ` (${cause.code})` : ''}`;
  return text;
}

/** Run log entry that ties the underlying error and its context to the request that failed. */
export function failureReport(request: string, failure: { summary?: string; evidence?: string[]; diagnostics?: string }): string {
  const details = [failure.summary, ...(failure.evidence ?? []), failure.diagnostics].map(part => part?.trim()).filter(Boolean);
  return redact([`Failed request: ${request}`, ...(details.length ? details : ['No detailed error information was recorded for this run.'])].join('\n'));
}
