// After npm run build -w frontend, run with node --import tsx --test tests/project-download.browser.mjs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';

test('a project downloads from the Projects page and a missing checkout shows an error', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'download-browser-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const repo = join(dir, 'repos', 'local');
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  writeFileSync(join(repo, 'hello.txt'), 'hello\n');
  const { app } = await import('../backend/src/index.ts');
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  await app.inject({ method: 'PUT', url: '/api/onboarding', payload: { status: 'dismissed' } });
  await app.inject({ method: 'PUT', url: '/api/profile', payload: { name: 'Browser User' } });
  await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'Local demo', repo_path: repo } });

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route('**/*', async route => {
    const request = route.request();
    const { hostname, pathname } = new URL(request.url());
    if (hostname !== 'localhost' || pathname === '/api/events') return route.abort();
    if (!pathname.startsWith('/api/')) return route.fulfill({ path: join('frontend/dist', pathname === '/' ? 'index.html' : pathname) });
    if (pathname === '/api/providers') return route.fulfill({ json: {} });
    const payload = request.postData();
    const response = await app.inject({ method: request.method(), url: pathname, ...(payload ? { payload, headers: { 'content-type': 'application/json' } } : {}) });
    return route.fulfill({ status: response.statusCode, body: response.rawPayload, headers: response.headers });
  });

  await page.goto('http://localhost/');
  await page.locator('.sidebar').getByText('Projects', { exact: true }).click();
  const button = page.getByRole('button', { name: 'Download project' });
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  assert.match(download.suggestedFilename(), /^Local-demo-.*\.zip$/);
  assert.equal(readFileSync(await download.path()).readUInt32LE(0), 0x04034b50);
  await page.getByText(/Export source: Local demo · Managed Docker checkout · \d{4}-\d\d-\d\dT.*Z/).waitFor();
  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT });

  rmSync(repo, { recursive: true });
  await button.click();
  await page.getByText('No managed Docker checkout exists for this project').waitFor();
});
