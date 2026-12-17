import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readdirSync, existsSync, readFileSync, copyFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const dir = mkdtempSync(join(tmpdir(), 'darkfab-attachments-'));
const dataDir = join(dir, 'data');
Object.assign(process.env, { DATA_DIR: dataDir, PROJECT_ROOT: join(dir, 'projects'), NODE_ENV: 'test' });
const repo = join(dir, 'projects', 'example');
mkdirSync(repo, { recursive: true });
execFileSync('git', ['init', '-b', 'main'], { cwd: repo });

const { app } = await import('./app.ts');
const { run } = await import('./db.ts');
const { captureAccess, issueCaptureGrant, revokeCaptureGrants } = await import('./services/capture-grants.ts');
// A real socket, so that streaming limits and early error replies behave as in production.
const base = await app.listen({ host: '127.0.0.1', port: 0 });
after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

const post = async (path: string, json: unknown) => (await (await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) })).json()) as any;
const project = await post('/api/projects', { name: 'Example', repo_path: repo, definition: {} });
const newTicket = async () => (await post('/api/tickets', { project_id: project.id, title: 'T', desired_behavior: 'works', unacceptable_behavior: 'breaks' })).id as number;
const ticketId = await newTicket(), otherTicket = await newTicket();
const newRun = (ticket: number) => Number(run("INSERT INTO runs(ticket_id,role,provider,snapshot,status) VALUES (?,'implement','codex',?,'running')", ticket, JSON.stringify({ agent: { id: 99, name: 'Allstar' } })).lastInsertRowid);
const runId = newRun(ticketId);
const token = issueCaptureGrant(ticketId, runId);

const png = (width = 800, height = 600) => sharp({ create: { width, height, channels: 3, background: '#c00' } }).png().toBuffer();
type Upload = { ticket?: number; auth?: string; run?: number; data?: Buffer; type?: string; body?: string; files?: number; field?: string };
async function upload(o: Upload = {}) {
  const form = new FormData();
  form.set('body', o.body ?? 'Evidence');
  form.set('runId', String(o.run ?? runId));
  const data = o.data ?? await png();
  for (let i = 0; i < (o.files ?? 1); i++) form.append(o.field ?? 'screenshot', new Blob([new Uint8Array(data)], { type: o.type ?? 'image/png' }), '../../evil.png');
  const response = await fetch(`${base}/api/tickets/${o.ticket ?? ticketId}/comments`, { method: 'POST', headers: { authorization: o.auth ?? `Bearer ${token}` }, body: form });
  return { status: response.status, json: await response.json() as any };
}
const detail = async (id = ticketId) => (await (await fetch(`${base}/api/tickets/${id}`)).json()) as any;
const storedFiles = () => existsSync(join(dataDir, 'attachments')) ? readdirSync(join(dataDir, 'attachments'), { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => e.name) : [];

test('rejects bad credentials, foreign runs and invalid files without storing anything', async () => {
  const apng = await png(2, 2);
  const animation = Buffer.from([0, 0, 0, 8, 0x61, 0x63, 0x54, 0x4c, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
  const cases: [string, Upload, number][] = [
    ['no token', { auth: '' }, 401],
    ['unknown token', { auth: 'Bearer nope' }, 401],
    ['other ticket', { ticket: otherTicket }, 404],
    ['absent ticket', { ticket: 9999 }, 404],
    ['other run id', { run: runId + 100 }, 404],
    ['empty comment', { body: '   ' }, 400],
    ['two files', { files: 2 }, 400],
    ['wrong field', { field: 'file' }, 400],
    ['gif type', { type: 'image/gif' }, 415],
    ['animated png', { data: Buffer.concat([apng.subarray(0, 33), animation, apng.subarray(33)]) }, 415],
    ['not an image', { data: Buffer.from('root:x:0:0') }, 422],
    ['truncated image', { data: (await png()).subarray(0, 200) }, 422],
    ['type mismatch', { type: 'image/jpeg' }, 422],
    ['over 5 MiB', { data: Buffer.alloc(5 * 1024 * 1024 + 1) }, 413],
    ['too wide', { data: await png(4097, 1) }, 413],
    ['too high', { data: await png(1, 4097) }, 413]
  ];
  for (const [name, options, status] of cases) {
    const result = await upload(options);
    assert.equal(result.status, status, `${name}: ${JSON.stringify(result.json)}`);
    assert.ok(result.json.error, name);
  }
  assert.deepEqual(storedFiles(), []);
  assert.deepEqual((await detail()).comments, []);
});

test('stores a stripped image and thumbnail that survive a restart', async () => {
  // Larger than Fastify's 1 MiB body limit, with metadata that must disappear.
  const noise = await sharp({ create: { width: 800, height: 700, channels: 3, background: '#000', noise: { type: 'gaussian', mean: 128, sigma: 60 } } })
    .withExif({ IFD0: { Copyright: 'secret-metadata' } }).png({ compressionLevel: 0 }).toBuffer();
  assert.ok(noise.length > 1024 * 1024);
  const result = await upload({ data: noise });
  assert.equal(result.status, 201, JSON.stringify(result.json));

  const [comment] = (await detail()).comments;
  assert.equal(comment.body, 'Evidence');
  assert.equal(comment.author_kind, 'agent');
  assert.match(comment.author, /^Allstar \(/);
  assert.equal(comment.attachment.run_id, runId);
  assert.equal(comment.attachment.available, true);
  assert.ok(!JSON.stringify(comment).includes(dir), 'no host paths in the API');

  const image = async (url: string) => {
    const response = await fetch(base + url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    return sharp(Buffer.from(await response.arrayBuffer())).metadata();
  };
  const full = await image(comment.attachment.url), thumbnail = await image(comment.attachment.thumbnail_url);
  assert.deepEqual([full.width, full.height, full.exif], [800, 700, undefined]);
  assert.ok(thumbnail.width! <= 320 && thumbnail.height! <= 180);
  assert.equal(storedFiles().length, 2);
  assert.ok(storedFiles().every(name => /^[0-9a-f-]{36}(\.thumb)?\.png$/.test(name)), 'generated names');
  assert.equal((await fetch(`${base}/api/tickets/${otherTicket}/attachments/${comment.attachment.id}`)).status, 404);

  // A fresh process on the same DATA_DIR, as after a container restart.
  const script = `const { app } = await import('./app.ts');
    const r = await app.inject(${JSON.stringify(comment.attachment.url)});
    process.stdout.write(r.statusCode + ':' + r.rawPayload.length); process.exit(0);`;
  const restarted = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script],
    { cwd: fileURLToPath(new URL('.', import.meta.url)), env: process.env, encoding: 'utf8' });
  assert.match(restarted, /^200:\d{4,}$/);
});

test('a missing file is reported as unavailable', async () => {
  const { attachment } = (await detail()).comments[0];
  const files = join(dataDir, 'attachments', String(ticketId), String(runId));
  rmSync(join(files, readdirSync(files).find(name => !name.includes('.thumb'))!));
  assert.equal((await detail()).comments[0].attachment.available, false);
  const response = await fetch(base + attachment.url);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: 'Screenshot unavailable' });
});

test('text comments are unchanged', async () => {
  assert.deepEqual(await post(`/api/tickets/${ticketId}/comments`, { body: 'hello' }), { ok: true });
  assert.equal((await detail()).comments.at(-1).attachment, null);
});

test('JPEG is accepted', async () => {
  const jpeg = await sharp(await png(100, 50)).jpeg().toBuffer();
  assert.equal((await upload({ data: jpeg, type: 'image/jpeg' })).status, 201);
});

test('a finished run cannot upload, and deleting the ticket removes its files', async () => {
  run("UPDATE runs SET status='pass' WHERE id=?", runId);
  assert.equal((await upload()).status, 409);
  run("UPDATE runs SET status='running' WHERE id=?", runId);
  revokeCaptureGrants(runId);
  assert.equal((await upload()).status, 409);
  run("UPDATE runs SET status='pass' WHERE id=?", runId);

  assert.ok(storedFiles().length);
  assert.equal((await fetch(`${base}/api/tickets/${ticketId}`, { method: 'DELETE' })).status, 200);
  assert.equal(existsSync(join(dataDir, 'attachments', String(ticketId))), false);
});

test('an agent gets no upload token, and its request token only asks for web pages', async () => {
  const ticket = await newTicket(), running = newRun(ticket);
  const { env } = captureAccess(ticket, running);
  assert.equal((env as NodeJS.ProcessEnv).DARKFAB_CAPTURE_GRANT, undefined);
  const agentAuth = `Bearer ${env.DARKFAB_CAPTURE_REQUEST}`;

  // The token the agent holds cannot post bytes of its choosing.
  assert.equal((await upload({ ticket, run: running, auth: agentAuth })).status, 401);
  const request = async (body: object, auth = agentAuth, id = ticket) => (await fetch(`${base}/api/tickets/${id}/screenshots`,
    { method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: JSON.stringify({ url: 'http://127.0.0.1:1/', body: 'x', ...body }) })).status;
  assert.equal(await request({}, `Bearer ${issueCaptureGrant(ticket, running)}`), 401);
  assert.equal(await request({}, agentAuth, otherTicket), 404);
  assert.equal(await request({ url: 'file:///etc/passwd' }), 400);
  assert.equal(await request({ url: 'data:text/html,x' }), 400);
  assert.equal(await request({ width: 5000 }), 400);
  assert.equal(await request({ body: ' ' }), 400);
  revokeCaptureGrants(running);
  assert.equal(await request({}), 409);
  assert.deepEqual((await detail(ticket)).comments, []);
});

test('the image keeps agents away from the capture helper and its upload token', { skip: process.platform !== 'linux' || process.getuid?.() === 0 }, async () => {
  const dockerfile = readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8');
  assert.doesNotMatch(dockerfile, /chown[^\n&]*\/app\b/, '/app must not belong to the user agents run as');
  assert.match(dockerfile, /install -m 0111 [^\n]* \/usr\/local\/bin\/darkfab-node/);
  assert.match(dockerfile, /exec darkfab-node --disable-sigusr1 /);

  // The kernel behavior the image relies on: an execute-only Node hides its pipes from the same user.
  const binary = join(dir, 'execute-only-node');
  copyFileSync(process.execPath, binary);
  chmodSync(binary, 0o111);
  const child = spawn(binary, ['--disable-sigusr1', '-e', 'console.log("ready"); process.stdin.resume()'], { stdio: ['pipe', 'pipe', 'inherit'] });
  try {
    await once(child.stdout, 'data');
    assert.throws(() => readdirSync(`/proc/${child.pid}/fd`), { code: 'EACCES' });
    assert.throws(() => readFileSync(`/proc/${child.pid}/environ`), { code: 'EACCES' });
  } finally { child.kill(); }
});
