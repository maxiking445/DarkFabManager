// Last line of defence for MCP responses: agent logs, errors and free text must not carry credentials.
const REDACTED = '[redacted]';
const secretKey = /token|secret|password|passwd|api[_-]?key|credential|private[_-]?key|authorization|cookie/i;
const secretValues = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g,
  /\bAIza[0-9A-Za-z_-]{35}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
];

export function redactText(text: string, env: NodeJS.ProcessEnv = process.env) {
  let result = text;
  for (const [name, value] of Object.entries(env)) {
    if (value && value.length >= 8 && secretKey.test(name)) result = result.replaceAll(value, REDACTED);
  }
  for (const pattern of secretValues) result = result.replace(pattern, REDACTED);
  return result
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi, `$1${REDACTED}@`)
    .replace(/\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_?KEY)[A-Z0-9_]*\s*[=:]\s*)[^\s"',]+/g, `$1${REDACTED}`);
}

export function redact(value: unknown): unknown {
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) =>
    [key, entry && secretKey.test(key) ? REDACTED : redact(entry)]));
}
