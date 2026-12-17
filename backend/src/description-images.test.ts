import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

const dir = mkdtempSync(join(tmpdir(), 'darkfab-attachments-'));
Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: join(dir, 'projects'), NODE_ENV: 'test' });
const { app } = await import('./app.ts');
after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}
function png(width = 1, height = 1) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from([0, 0]))), chunk('IEND', Buffer.alloc(0))]);
}
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0, 0xff, 0xda, 0, 2, 0, 0xff, 0xd9]);

const upload = (payload: Buffer, type: string) =>
  app.inject({ method: 'POST', url: '/api/attachments', payload, headers: { 'content-type': type } });

test('PNG and JPEG uploads are stored in DATA_DIR and served unchanged', async () => {
  for (const [data, type] of [[png(), 'image/png'], [jpeg, 'image/jpeg'], [png(4096, 4096), 'image/png']] as const) {
    const response = await upload(data, type);
    assert.equal(response.statusCode, 201, response.body);
    const { url } = response.json();
    const served = await app.inject(url);
    assert.equal(served.statusCode, 200);
    assert.equal(served.headers['content-type'], type);
    assert.equal(served.headers['x-content-type-options'], 'nosniff');
    assert.deepEqual(served.rawPayload, data);
    assert.deepEqual(readFileSync(join(dir, 'data', 'attachments', url.split('/').at(-1))), data);
  }
});

test('invalid uploads are rejected with a message and nothing is stored', async () => {
  const before = readdirSync(join(dir, 'data', 'attachments')).length;
  const cases: [Buffer, string, number][] = [
    [Buffer.from('<svg onload="alert(1)"/>'), 'image/svg+xml', 415],
    [Buffer.from('<script>alert(1)</script>'), 'image/png', 400],
    [png().subarray(0, 40), 'image/png', 400],
    [jpeg.subarray(0, 18), 'image/jpeg', 400],
    [png(), 'image/jpeg', 400],
    [png(4097, 1), 'image/png', 400],
    [png(1, 4097), 'image/png', 400],
    [Buffer.alloc(5 * 1024 * 1024 + 1), 'image/png', 413]
  ];
  for (const [data, type, status] of cases) {
    const response = await upload(data, type);
    assert.equal(response.statusCode, status, `${type} ${data.length}`);
    assert.ok(response.json().error);
  }
  assert.equal(readdirSync(join(dir, 'data', 'attachments')).length, before);
});

test('only generated attachment names are served', async () => {
  for (const url of ['/api/attachments/..%2Fmanager.sqlite', '/api/attachments/x.png', '/api/attachments/00000000-0000-0000-0000-000000000000.png'])
    assert.equal((await app.inject(url)).statusCode, 404, url);
});

test('a description keeps its Markdown and image reference when saved', async () => {
  const repo = join(dir, 'projects', 'example');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
  const project = (await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'Example', repo_path: repo } })).json();
  const { url } = (await upload(png(), 'image/png')).json();
  const description = `# Title\n\n- [ ] task\n\n![shot](${url})\n\n<b>raw</b>  \n`;
  const { id } = (await app.inject({ method: 'POST', url: '/api/tickets', payload: {
    project_id: project.id, title: 'T', description, desired_behavior: 'a', unacceptable_behavior: 'b'
  } })).json();
  assert.equal((await app.inject(`/api/tickets/${id}`)).json().description, description);
  assert.equal(JSON.parse(readFileSync(join(repo, '.darkfab', 'tickets', `DF-${id}.json`), 'utf8')).description, description);
});
