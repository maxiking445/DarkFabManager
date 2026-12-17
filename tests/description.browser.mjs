// End to end against the real server: write a description, upload an image, switch modes, save, restart.
// After npm run build, with Chromium available: node --test tests/description.browser.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';

async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  return port;
}

test('a description with an image survives mode switches, saving and a restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-description-'));
  const repo = join(dir, 'projects', 'example');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
  const picture = join(dir, 'shot.jpg'), broken = join(dir, 'broken.jpg');
  await sharp({ create: { width: 120, height: 80, channels: 3, background: '#063' } }).jpeg().toFile(picture);
  writeFileSync(broken, Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0, 0xff, 0xda, 0, 2, 0, 0xff, 0xd9]));

  const port = await freePort(), base = `http://127.0.0.1:${port}`;
  let server;
  const stop = async () => {
    if (!server || server.exitCode !== null || server.signalCode) return;
    server.kill('SIGKILL');
    await once(server, 'exit');
  };
  const start = async () => {
    // The app alone: the entry point would also start the scheduler and register MCP servers.
    const listen = `const { app } = await import('./backend/src/app.ts'); await app.listen({ host: '127.0.0.1', port: ${port} });`;
    server = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', listen], {
      stdio: 'ignore',
      env: { ...process.env, DATA_DIR: join(dir, 'data'), PROJECT_ROOT: join(dir, 'projects'), NODE_ENV: 'test' },
    });
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await fetch(base + '/api/state').then(response => response.ok, () => false)) return;
      await new Promise(done => setTimeout(done, 100));
    }
    throw new Error('Server did not start');
  };
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(async () => { await browser.close(); await stop(); rmSync(dir, { recursive: true, force: true }); });
  await start();
  const send = async (method, url, body) => (await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  await send('PUT', '/api/profile', { name: 'Browser User' });
  const project = await send('POST', '/api/projects', { name: 'Example', repo_path: repo, definition: {} });
  const written = '# Heading\n\n- [ ] task  \n\n<script>window.injected = true</script>\n';
  const { id } = await send('POST', '/api/tickets', { project_id: project.id, title: 'Visual', description: written, desired_behavior: 'works', unacceptable_behavior: 'breaks' });

  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const address = `${base}/#/ticket/${id}?project=${project.id}`;
  await page.goto(address);
  // First launch opens the setup guide over the ticket.
  await page.getByRole('button', { name: 'Explore the app' }).click();
  const dialog = page.getByRole('dialog', { name: `Ticket DF-${id}` });
  await dialog.getByRole('button', { name: 'Edit', exact: true }).click();
  // The dialog is renamed while editing.
  const editor = page.getByRole('dialog', { name: `Edit DF-${id}` });
  const source = editor.getByRole('textbox', { name: 'Description', exact: true });
  const preview = editor.getByRole('region', { name: 'Description preview' });
  const mode = name => editor.getByRole('button', { name, exact: true }).click();
  assert.equal(await source.inputValue(), written);
  await mode('Preview');
  await preview.getByRole('heading', { name: 'Heading' }).waitFor();
  await mode('Source');
  assert.equal(await source.inputValue(), written);

  const picker = editor.getByLabel('Description image file');
  await picker.setInputFiles(broken);
  await editor.getByRole('alert').filter({ hasText: 'not a valid PNG or JPEG' }).waitFor();
  await editor.getByRole('button', { name: 'Retry upload' }).waitFor();
  assert.equal(await source.inputValue(), written, 'a failed upload inserts nothing');

  await source.press('Control+End');
  await picker.setInputFiles(picture);
  await page.waitForFunction(() => document.querySelector('.markdown-editor textarea').value.includes('/api/attachments/'));
  const stored = await source.inputValue();
  assert.ok(stored.startsWith(written));
  await mode('Preview');
  await preview.getByRole('img', { name: 'shot' }).waitFor();
  await mode('Source');
  assert.equal(await source.inputValue(), stored);
  await editor.getByRole('button', { name: 'Save ticket' }).click();
  await source.waitFor({ state: 'detached' });

  await stop();
  await start();
  assert.equal((await (await fetch(`${base}/api/tickets/${id}`)).json()).description, stored);
  const reloaded = await browser.newPage();
  await reloaded.goto(address);
  const image = reloaded.getByRole('dialog', { name: `Ticket DF-${id}` }).getByRole('img', { name: 'shot' });
  await image.waitFor();
  await reloaded.waitForFunction(() => document.querySelector('.markdown img')?.naturalWidth === 120);
  assert.equal(await reloaded.evaluate(() => window.injected), undefined);
});
