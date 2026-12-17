// After npm run build, with Playwright and Chromium available:
// node --import tsx --test tests/queue-position.browser.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const { chromium } = createRequire(import.meta.url)('playwright');

test('the ticket dialog follows the queue and links to it', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'queue-position-browser-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('../backend/src/index.ts');
  await app.inject({ method: 'PUT', url: '/api/onboarding', payload: { status: 'dismissed' } });
  await app.inject({ method: 'PUT', url: '/api/profile', payload: { name: 'Browser User' } });
  const { run } = await import('../backend/src/db.ts');
  run("INSERT INTO projects(id,name,repo_path) VALUES (1,'Example',?)", dir);
  run("UPDATE settings SET value='true' WHERE key='paused'");
  run("INSERT INTO tickets(id,project_id,title,status) VALUES (1,1,'Alpha','ready_check'), (2,1,'Beta','ready_check')");
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  // Longer than the five second poll, which is the only refresh here (no event stream).
  page.setDefaultTimeout(12000);
  await page.route('**/*', async route => {
    const request = route.request();
    const { hostname, pathname } = new URL(request.url());
    if (hostname !== 'localhost' || pathname === '/api/events') return route.abort();
    if (!pathname.startsWith('/api/')) {
      return route.fulfill({ path: 'frontend/dist' + (pathname === '/' ? '/index.html' : pathname) });
    }
    const result = await app.inject({ method: request.method(), url: pathname, payload: request.postDataJSON() });
    await route.fulfill({ status: result.statusCode, contentType: 'application/json', body: result.body });
  });
  await page.goto('http://localhost/#/ticket/2?project=1');
  const notice = page.getByRole('region', { name: 'Queue position' });
  await notice.getByText('#2 in the Ready Check queue').waitFor();
  await notice.getByText('Scheduler is paused').waitFor();

  const entries = (await app.inject('/api/queue')).json();
  const saved = await app.inject({ method: 'PUT', url: '/api/queue/ready_check', payload: { ids: [2, 1], version: entries[0].version } });
  assert.equal(saved.statusCode, 200, saved.body);
  await notice.getByText('#1 in the Ready Check queue').waitFor();

  await notice.getByRole('link', { name: 'Waiting for a worker' }).click();
  await page.getByRole('region', { name: 'Ready Check' }).getByText('#1 · DF-2 · Beta').waitFor();
  assert.match(page.url(), /#\/runs\/queue\?project=1$/);

  await page.goto('http://localhost/#/ticket/2?project=1');
  await notice.waitFor();
  run("UPDATE tickets SET flag='blocked' WHERE id=2");
  await notice.waitFor({ state: 'detached' });
});
