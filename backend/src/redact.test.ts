import test from 'node:test';
import assert from 'node:assert/strict';
import { redact, stderrTail } from './redact.ts';

const leaks = (text: string, ...secrets: string[]) => secrets.forEach(secret => assert.ok(!text.includes(secret), `${secret} leaked in: ${text}`));

test('query values, fragments and URL credentials are removed but method and path stay', () => {
  const out = redact('POST https://user:pa55word@api.example.com/v1/items?api_key=abc123456&page=2#frag403 failed with 500');
  leaks(out, 'pa55word', 'abc123456', 'frag403', 'page=2');
  assert.match(out, /POST https:\/\/api\.example\.com\/v1\/items\?api_key=\[REDACTED\]&page=\[REDACTED\] failed with 500/);
});
test('headers, bearer tokens and token formats are redacted', () => {
  const out = redact('Authorization: Bearer abc.def.ghi\nCookie: sid=s3cr3tcookie\nkey sk-abcdefghijkl ghp_abcdefghij12 github_pat_abcdefgh12345');
  leaks(out, 'abc.def.ghi', 's3cr3tcookie', 'sk-abcdefghijkl', 'ghp_abcdefghij12', 'github_pat_abcdefgh12345');
});
test('values of secret-named environment variables are redacted wherever they appear', () => {
  const env = { MY_API_KEY: 'envvalue-12345', DB_PASSWORD: 'hunter2hunter', PATH: '/usr/bin', NORMAL: 'visible-value' };
  const out = redact('connect failed using envvalue-12345 and hunter2hunter in /usr/bin visible-value', env);
  leaks(out, 'envvalue-12345', 'hunter2hunter');
  assert.match(out, /visible-value/);
});
test('login authorization codes are redacted', () => {
  const out = redact('Enter code: ignored\nauthorization code: ABCD-1234\n{"device_code":"dc-998877"} code_verifier=verif1234');
  leaks(out, 'ABCD-1234', 'dc-998877', 'verif1234');
});
test('error messages, status and exit codes survive; stderr is trimmed to the tail', () => {
  const out = redact('HTTP 502 GET /api/state exit code 1: Bad gateway');
  assert.equal(out, 'HTTP 502 GET /api/state exit code 1: Bad gateway');
  const tail = stderrTail(Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n') + '\ntoken=zzzzzz1234', 3);
  assert.equal(tail.split('\n').length, 3);
  leaks(tail, 'zzzzzz1234');
});
