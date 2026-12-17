import test from 'node:test';
import assert from 'node:assert/strict';
import { redact, stderrTail } from './redact.ts';
import { executeAgent } from './agents.ts';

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
  const out = redact('Enter code: WXYZ-9876\nauthorization code: ABCD-1234\n{"device_code":"dc-998877"} code_verifier=verif1234');
  leaks(out, 'WXYZ-9876', 'ABCD-1234', 'dc-998877', 'verif1234');
});
test('error messages, status and exit codes survive; stderr is trimmed to the tail', () => {
  const out = redact('HTTP 502 GET /api/state exit code 1: Bad gateway', {});
  assert.equal(out, 'HTTP 502 GET /api/state exit code 1: Bad gateway');
  const tail = stderrTail(Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n') + '\ntoken=zzzzzz1234', 3);
  assert.equal(tail.split('\n').length, 3);
  leaks(tail, 'zzzzzz1234');
});
test('relative request paths lose query values and fragments', () => {
  const out = redact('GET /api?search=secretvalue&page=2#privatefragment failed; GET api/x?rawsecret; see /docs#anchorsecret', {});
  leaks(out, 'secretvalue', 'page=2', 'privatefragment', 'rawsecret', 'anchorsecret');
  assert.match(out, /GET \/api\?search=\[REDACTED\]&page=\[REDACTED\] failed/);
  assert.equal(redact(out, {}), out);
  assert.equal(redact('Why? See issue #47.', {}), 'Why? See issue #47.');
});
test('fragments are removed from relative paths that have no leading slash', () => {
  assert.equal(redact('GET api/v1/items#privatefragment HTTP 500', {}), 'GET api/v1/items HTTP 500');
  const out = redact('GET items#methodfrag; GET items?rawquery#f; fetch api/v1/items#barefrag; (owner/repo#privatefrag)', {});
  leaks(out, 'methodfrag', 'rawquery', 'barefrag', 'privatefrag');
});
test('numeric fragments are removed from relative paths', () => {
  assert.equal(redact('Request failed: /api/items#123456', {}), 'Request failed: /api/items');
  assert.equal(redact('Request failed: api/items#123456.', {}), 'Request failed: api/items.');
  assert.equal(redact('(./items#42) ../a/b#7, /api/items?page=2#99', {}), '(./items) ../a/b, /api/items?page=[REDACTED]');
});
test('short secret environment values are redacted even inside longer words', () => {
  assert.equal(redact('prefixabcSuffix', { MY_TOKEN: 'abc' }), 'prefix[REDACTED]Suffix');
  const env = { MY_TOKEN: 'abc', A_KEY: 'ACT', B_SECRET: 'x.' };
  const once = redact('abc ACT x. xy (GET /x?q=abc&p=hidden)', env);
  leaks(once, 'abc', 'x.', 'hidden');
  assert.match(once, /^\[REDACTED\] \[REDACTED\] \[REDACTED\] xy /);
  assert.equal(redact(once, env), once);
});
test('device codes and quoted header values are redacted', () => {
  const out = redact('Enter code: ABCD-1234\nEnter this one-time code (expires soon)\n  QRST-56789\n{"cookie":"a=cookiesecret","n":1}\nCookie: a="quotedsecret"', {});
  leaks(out, 'ABCD-1234', 'QRST-56789', 'cookiesecret', 'quotedsecret');
  assert.equal(redact('exit code: 1, code: ECONNREFUSED', {}), 'exit code: 1, code: ECONNREFUSED');
});

test('the screenshot grant of a run is redacted from agent logs and results', async t => {
  const grant = 'capture-grant-0123456789';
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ message: { content: JSON.stringify({ outcome: 'fail', summary: `env shows ${grant}`, evidence: [grant], questions: [], conflicts: [] }) } })));
  const logs: string[] = [];
  const output = await executeAgent({ role: 'test', provider: 'ollama', model: 'm', prompt: '', cwd: '.', signal: new AbortController().signal, timeout: 1000,
    env: { DARKFAB_CAPTURE_REQUEST: grant }, log: message => logs.push(message) });
  leaks([...logs, output.summary, ...output.evidence].join('\n'), grant);
  assert.equal(logs.length, 1);
});
