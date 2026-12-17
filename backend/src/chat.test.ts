import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

// A fake Ollama that answers with the queued texts and records what it was asked.
const answers: unknown[] = [];
const asked: any[] = [];
const ollama = createServer((req, res) => {
  let data = '';
  req.on('data', chunk => { data += chunk; });
  req.on('end', () => {
    asked.push(JSON.parse(data));
    const answer = answers.shift();
    if (answer === undefined) { res.writeHead(500); res.end('secret token 123'); return; }
    res.end(JSON.stringify({ message: { content: typeof answer === 'string' ? answer : JSON.stringify(answer) } }));
  });
});
await new Promise<void>(resolve => ollama.listen(0, '127.0.0.1', resolve));

const dir = mkdtempSync(join(tmpdir(), 'darkfab-chat-test-'));
Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: join(dir, 'projects'), NODE_ENV: 'test', OLLAMA_URL: `http://127.0.0.1:${(ollama.address() as any).port}` });
mkdirSync(join(dir, 'projects', 'example'), { recursive: true });
execFileSync('git', ['init', '-b', 'main'], { cwd: join(dir, 'projects', 'example') });
const { app } = await import('./app.ts');
const { run } = await import('./db.ts');
const { handleMcpMessage } = await import('./services/mcp-server.ts');
const { signedInUser } = await import('./services/actor.ts');
const { confirmProposal, cancelProposal } = await import('./services/chat.ts');
const { codexChatArgs, claudeChatArgs } = await import('./services/chat-model.ts');
after(async () => { await app.close(); ollama.close(); rmSync(dir, { recursive: true, force: true }); });

const post = (url: string, payload?: object) => app.inject({ method: 'POST', url, payload });
const project = (await post('/api/projects', { name: 'Example', repo_path: join(dir, 'projects', 'example') })).json().id;
const tickets = async () => (await app.inject('/api/state')).json().tickets;
const WORDS = 'Add dark mode. I want dark colors, never unreadable text. It is done when the toggle works.';
const ask = async (answer?: unknown, content = WORDS) => {
  if (answer !== undefined) answers.push(answer);
  return post('/api/chat/messages', { provider: 'ollama', model: 'm', project_id: project, messages: [{ role: 'user', content }] });
};
const full = { project_id: project, title: 'Dark mode', desired_behavior: 'dark colors', unacceptable_behavior: 'unreadable text', acceptance: 'the toggle works' };
const create = (args: object) => ({ reply: 'Please review', action: { tool: 'create_ticket', arguments: args } });

test('an underspecified ticket is clarified instead of previewed', async () => {
  const response = (await ask(create({ ...full, acceptance: ' ', unacceptable_behavior: undefined }))).json();
  assert.match(response.reply, /unacceptable behavior, acceptance criteria/);
  assert.equal(response.proposal, undefined);
  assert.equal((await tickets()).length, 0);
});

test('requirements the model made up are not accepted as clarification', async () => {
  const response = (await ask(create(full), 'Add dark mode')).json();
  assert.match(response.reply, /desired behavior, unacceptable behavior, acceptance criteria/);
  assert.equal(response.proposal, undefined);
  // One passage cannot stand for several requirements.
  const reused = { ...full, desired_behavior: 'dark colors', unacceptable_behavior: 'dark colors', acceptance: 'dark colors' };
  assert.equal((await ask(create(reused))).json().proposal, undefined);
  const embellished = (await ask(create({ ...full, description: 'Also sync with the OS' }))).json().proposal;
  assert.equal(embellished.fields.description, '');
  await app.inject({ method: 'DELETE', url: `/api/chat/proposals/${embellished.id}` });
  assert.equal((await tickets()).length, 0);
});

test('proposals belong to one user and chat identities only reach draft tools', async () => {
  const { proposal } = (await ask(create(full))).json();
  const other = { ...signedInUser(), userId: 2 };
  assert.throws(() => confirmProposal(other, proposal.id), /expired/);
  cancelProposal(other, proposal.id);
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_schedule', arguments: { title: 't', instructions: 'i', utc_time: '10:00' } } };
  const refused = handleMcpMessage(call, signedInUser());
  assert.match(refused.kind === 'error' ? refused.message : '', /Not permitted/);
  await app.inject({ method: 'DELETE', url: `/api/chat/proposals/${proposal.id}` });
  assert.equal((await tickets()).length, 0);
});

test('a repeated create returns its own ticket, not a look-alike', () => {
  const create = (requestId: string) => {
    const outcome = handleMcpMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_ticket', arguments: full } }, signedInUser(), requestId);
    assert.equal(outcome.kind, 'result');
    return JSON.parse((outcome as any).result.content[0].text).id as number;
  };
  const first = create('a'), lookAlike = create('b');
  assert.notEqual(first, lookAlike);
  assert.equal(create('a'), first);
  for (const id of [lookAlike, first]) run('DELETE FROM tickets WHERE id=?', id);
});

test('a ticket is written only after confirmation, and only once', async () => {
  const { proposal } = (await ask(create(full))).json();
  assert.equal(proposal.fields.acceptance, 'the toggle works');
  assert.equal((await tickets()).length, 0);
  const first = await post(`/api/chat/proposals/${proposal.id}/confirm`);
  assert.equal(first.statusCode, 200);
  const again = await post(`/api/chat/proposals/${proposal.id}/confirm`);
  assert.deepEqual(again.json(), first.json());
  const saved = await tickets();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].id, first.json().ticket_id);
  assert.equal(saved[0].status, 'draft');
});

test('reads run through MCP and are given back to the model', async () => {
  const [ticket] = await tickets();
  answers.push({ reply: '', read: { tool: 'get_ticket', arguments: { id: ticket.id } } });
  answers.push({ reply: 'It needs a toggle.' });
  assert.equal((await ask()).json().reply, 'It needs a toggle.');
  assert.match(asked.at(-1).messages[1].content, /the toggle works/);
});

test('writes cannot be requested as reads and other actions are refused', async () => {
  answers.push({ reply: '', read: { tool: 'create_ticket', arguments: full } });
  await ask({ reply: 'ok' });
  assert.match((await ask({ reply: 'Approved!', action: { tool: 'approve_ticket', arguments: { id: 1 } } })).json().reply, /not available/);
  assert.equal((await tickets()).length, 1);
});

test('draft edits are previewed; stale, discarded and non-draft edits are rejected', async () => {
  const [ticket] = await tickets();
  const edit = (title: string) => ({ reply: 'Review', action: { tool: 'update_ticket', arguments: { id: ticket.id, title } } });
  const first = (await ask(edit('First'))).json().proposal;
  assert.deepEqual(first.changed, ['title']);
  const second = (await ask(edit('Second'))).json().proposal;
  assert.equal((await post(`/api/chat/proposals/${second.id}/confirm`)).statusCode, 200);
  assert.equal((await post(`/api/chat/proposals/${first.id}/confirm`)).statusCode, 409);
  const third = (await ask(edit('Third'))).json().proposal;
  await app.inject({ method: 'DELETE', url: `/api/chat/proposals/${third.id}` });
  assert.equal((await post(`/api/chat/proposals/${third.id}/confirm`)).statusCode, 409);
  assert.equal((await tickets())[0].title, 'Second');

  await post(`/api/tickets/${ticket.id}/approve`);
  assert.match((await ask(edit('Fourth'))).json().reply, /no longer a draft/);
  const direct = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_ticket', arguments: { id: ticket.id, title: 'Bypass' } } });
  assert.match(direct.json().error.message, /Only draft/);
  assert.equal((await post('/api/chat/proposals/unknown/confirm')).statusCode, 404);
});

test('provider failures hide the raw output', async () => {
  const response = await ask();
  assert.equal(response.statusCode, 502);
  assert.doesNotMatch(response.body, /secret/);
});

test('chat CLIs run without tools, MCP servers or sandbox bypass', () => {
  const codex = codexChatArgs('m', '/tmp/x');
  assert.ok(codex.includes('--ignore-user-config') && codex.includes('read-only') && codex.includes('shell_tool'));
  assert.ok(!codex.some(arg => arg.includes('bypass')));
  const claude = claudeChatArgs('', 'system');
  assert.equal(claude[claude.indexOf('--tools') + 1], '');
  assert.ok(claude.includes('--strict-mcp-config'));
});
