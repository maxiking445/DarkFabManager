import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

const dir = mkdtempSync(join(tmpdir(), 'darkfab-attachments-'));
Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: join(dir, 'projects'), NODE_ENV: 'test' });
const { app } = await import('./app.ts');
after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

const image = (width = 1, height = 1) => sharp({ create: { width, height, channels: 3, background: '#c00' } });
const png = (width?: number, height?: number) => image(width, height).png().toBuffer();
const jpeg = await image(64, 64).jpeg().toBuffer();
/** Plausible headers and end marker, but no decodable picture. */
const bogusJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0, 0xff, 0xda, 0, 2, 0, 0xff, 0xd9]);
/** Cut off inside the pixel data, with the end marker put back. */
const cutJpeg = Buffer.concat([jpeg.subarray(0, jpeg.length - 20), Buffer.from([0xff, 0xd9])]);

const upload = (payload: Buffer, type: string) =>
  app.inject({ method: 'POST', url: '/api/attachments', payload, headers: { 'content-type': type } });

test('PNG and JPEG uploads are stored in DATA_DIR and served unchanged', async () => {
  for (const [data, type] of [[await png(), 'image/png'], [jpeg, 'image/jpeg'], [await png(4096, 4096), 'image/png']] as const) {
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
    [(await png(64, 64)).subarray(0, 60), 'image/png', 400],
    [jpeg.subarray(0, jpeg.length - 20), 'image/jpeg', 400],
    [cutJpeg, 'image/jpeg', 400],
    [bogusJpeg, 'image/jpeg', 400],
    [await png(), 'image/jpeg', 400],
    [await png(4097, 1), 'image/png', 400],
    [await png(1, 4097), 'image/png', 400],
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
  const { url } = (await upload(await png(), 'image/png')).json();
  const description = `# Title\n\n- [ ] task\n\n![shot](${url})\n\n<b>raw</b>  \n`;
  const { id } = (await app.inject({ method: 'POST', url: '/api/tickets', payload: {
    project_id: project.id, title: 'T', description, desired_behavior: 'a', unacceptable_behavior: 'b'
  } })).json();
  assert.equal((await app.inject(`/api/tickets/${id}`)).json().description, description);
  assert.equal(JSON.parse(readFileSync(join(repo, '.darkfab', 'tickets', `DF-${id}.json`), 'utf8')).description, description);
});
