// After npm run build, with Playwright and Chromium available:
// node --import tsx --test tests/scheduler.browser.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const { chromium } = createRequire(import.meta.url)('playwright');

test('repeated Play clicks keep targeting the same job across success and rejection', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'scheduler-browser-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('../backend/src/index.ts');
  await app.inject({ method: 'PUT', url: '/api/profile', payload: { name: 'Browser User' } });
  const { run, rows } = await import('../backend/src/db.ts');
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  run("INSERT INTO projects(name,repo_path) VALUES ('Example',?)", dir);
  run("UPDATE settings SET value='false' WHERE key='paused'");
  run(`UPDATE settings SET value='{"clarify":0,"implement":0,"test":0}' WHERE key='limits'`);
  for (const enabled of [0, 1]) {
    run("INSERT INTO scheduled_jobs(project_id,title,instructions,utc_time,enabled) VALUES (1,?,'Inspect','11:00',?)", 'Example'+enabled, enabled);
  }

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const requests = [];
  await page.route('**/*', async route => {
    const { hostname, pathname } = new URL(route.request().url());
    if (hostname !== 'localhost' || pathname === '/api/events') return route.abort();
    if (!pathname.startsWith('/api/')) {
      return route.fulfill({ path: 'frontend/dist'+(pathname === '/' ? '/index.html' : pathname) });
    }
    if (pathname.endsWith('/run')) requests.push(pathname);
    const response = await app.inject({ method: route.request().method(), url: pathname });
    await route.fulfill({ status: response.statusCode, body: response.body, contentType: 'application/json' });
  });
  await page.goto('http://localhost/');
  await page.getByText('Settings', { exact: true }).click();
  await page.getByRole('link', { name: 'Scheduler', exact: true }).click();
  const buttons = page.getByTitle('Run now');
  await buttons.first().waitFor();
  assert.equal(await buttons.locator('svg[data-icon="play"]').count(), 2);
  const first = buttons.first();
  const position = await first.boundingBox();
  for (const feedback of ['.alert.success', '.alert.error']) {
    await first.dblclick();
    await page.locator(feedback).waitFor();
    await page.locator('[title="Run now"]:disabled').waitFor({ state: 'detached' });
    assert.deepEqual(await first.boundingBox(), position);
  }
  assert.deepEqual(requests, ['/api/jobs/1/run', '/api/jobs/1/run']);
  assert.deepEqual(rows('SELECT job_id FROM runs').map(row => row.job_id), [1]);
  await page.getByText('Runs', { exact: true }).click();
  await page.getByText(/Manual · Example0/).waitFor();
});
