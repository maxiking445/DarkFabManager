// After npm run build, with Playwright and Chromium available:
// node --import tsx --test tests/run-activity.browser.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const { chromium } = createRequire(import.meta.url)('playwright');

test('a board card shows activity only while an agent run is running', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'run-activity-browser-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('../backend/src/index.ts');
  await app.inject({ method: 'PUT', url: '/api/onboarding', payload: { status: 'dismissed' } });
  await app.inject({ method: 'PUT', url: '/api/profile', payload: { name: 'Browser User' } });
  const { run } = await import('../backend/src/db.ts');
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  run("INSERT INTO projects(name,repo_path) VALUES ('Example',?)", dir);
  run("UPDATE settings SET value='true' WHERE key='paused'");
  const created = await app.inject({
    method: 'POST',
    url: '/api/tickets',
    payload: { project_id: 1, title: 'Busy ticket', desired_behavior: 'Show activity', unacceptable_behavior: 'Stale activity' },
  });
  assert.equal(created.statusCode, 201, created.body);
  const { id } = created.json();
  const runId = Number(run("INSERT INTO runs(ticket_id,role,provider,snapshot,status) VALUES (?,'implement','codex','{}','queued')", id).lastInsertRowid);

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  await page.route('**/*', async route => {
    const request = route.request();
    const { hostname, pathname, search } = new URL(request.url());
    if (hostname !== 'localhost' || pathname === '/api/events') return route.abort();
    if (!pathname.startsWith('/api/')) {
      return route.fulfill({ path: 'frontend/dist' + (pathname === '/' ? '/index.html' : pathname) });
    }
    const response = await app.inject({ method: request.method(), url: pathname + search, payload: request.postDataJSON() });
    await route.fulfill({ status: response.statusCode, body: response.body, contentType: 'application/json' });
  });

  const card = page.getByRole('link', { name: /Busy ticket/ });
  const progress = card.getByRole('progressbar');
  await page.goto('http://localhost/');
  await card.waitFor();
  assert.equal(await progress.count(), 0);

  run("UPDATE runs SET status='running' WHERE id=?", runId);
  await progress.waitFor();
  assert.match(await progress.getAttribute('aria-label'), new RegExp(`^DF-${id} Running: `));
  assert.equal(await progress.getAttribute('aria-valuenow'), null);
  assert.ok((await progress.boundingBox()).width > 0);
  await page.screenshot({ path: process.env.SCREENSHOT || join(dir, 'board.png') });
  await page.reload();
  await progress.waitFor();

  run("UPDATE runs SET status='pass' WHERE id=?", runId);
  await progress.waitFor({ state: 'detached' });
  assert.equal(await card.count(), 1);
});
