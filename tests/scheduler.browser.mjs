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
  await app.inject({ method: 'PUT', url: '/api/onboarding', payload: { status: 'dismissed' } });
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
    const { hostname, pathname, search } = new URL(route.request().url());
    if (hostname !== 'localhost' || pathname === '/api/events') return route.abort();
    if (!pathname.startsWith('/api/')) {
      return route.fulfill({ path: 'frontend/dist'+(pathname === '/' ? '/index.html' : pathname) });
    }
    if (pathname.endsWith('/run')) requests.push(pathname);
    const response = await app.inject({ method: route.request().method(), url: pathname + search, payload: route.request().postData() ?? undefined, headers: route.request().postData() ? { 'content-type': 'application/json' } : {} });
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
  const table = page.getByRole('table');
  const first_ = table.getByRole('row').filter({ hasText: 'Example0' });
  await first_.getByText('Never run').waitFor();
  await first_.getByText('Queued').waitFor();
  await first_.getByText('Disabled').waitFor();
  await first_.locator('.switch').click();
  await first_.getByText(/^\d{4}-\d\d-\d\d 11:00$/).waitFor();
  run("UPDATE runs SET status='pass',started_at='2026-01-02 10:00:00' WHERE job_id=1");
  await page.reload();
  await first_.getByText('2026-01-02 10:00').waitFor();
  await first_.getByText('Passed').waitFor();

  await page.setViewportSize({ width: 390, height: 800 });
  const region = page.getByRole('region', { name: 'Scheduled jobs' });
  const sizes = await region.evaluate(el => ({ scroll: el.scrollWidth, client: el.clientWidth, page: document.documentElement.scrollWidth }));
  assert.ok(sizes.scroll > sizes.client, 'table scrolls inside its own region');
  assert.ok(sizes.page <= 390, 'page itself does not scroll: ' + sizes.page);
  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT });
  await first_.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1280, height: 720 });
  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT.replace('.png', '-wide.png') });

  await first_.getByRole('button', { name: 'Edit' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Schedule').selectOption('cron');
  await dialog.getByLabel('Timezone').fill('Europe/Berlin');
  await dialog.getByRole('textbox', { name: 'Cron expression' }).fill('61 * * * *');
  await dialog.getByRole('alert').filter({ hasText: 'Invalid cron expression' }).waitFor();
  await dialog.getByRole('textbox', { name: 'Cron expression' }).fill('0 12 * * 1');
  await dialog.getByText(/Every Monday at 12:00 \(noon\)\. Next run: \d{4}-\d\d-\d\d 12:00 \(Europe\/Berlin, UTC\+0[12]:00\)/).waitFor();
  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT.replace('.png', '-editor.png') });
  await dialog.getByRole('button', { name: 'Save job' }).click();
  await first_.getByText('Every Monday at 12:00 (noon)').waitFor();
  await first_.getByText(/^\d{4}-\d\d-\d\d 12:00$/).waitFor();
  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT.replace('.png', '-cron.png') });

  await page.getByText('Runs', { exact: true }).click();
  await page.getByText(/Manual · Example0/).waitFor();

  // Source and role filters combine, can be cleared, and the run links back to its job.
  run("INSERT INTO runs(ticket_id,role,provider,snapshot,status) VALUES (1,'test','codex','{}','pass')");
  await page.reload();
  const filters = page.getByRole('group', { name: 'Filter runs' });
  const listed = page.locator('.run-row');
  await filters.getByLabel('Source').selectOption('workflow');
  await listed.filter({ hasText: 'Example0' }).waitFor({ state: 'detached' });
  await listed.first().waitFor(); // the list is empty while the filtered history loads
  assert.equal(await listed.count(), 1);
  await filters.getByLabel('Source').selectOption('manual');
  await filters.getByLabel('Role').selectOption('test');
  await page.getByText('No runs match these filters.').waitFor();
  await filters.getByRole('button', { name: 'Clear filters' }).click();
  await listed.filter({ hasText: 'Example0' }).waitFor();
  assert.equal(await listed.count(), 2);
  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT.replace('.png', '-runs.png') });
  await listed.filter({ hasText: 'Example0' }).getByRole('link').click();
  await page.locator('.panel').getByRole('link', { name: 'Example0' }).click();
  await page.waitForURL(/#\/settings\/scheduler\?project=1&job=1$/);
  await page.locator('tr[aria-current]').filter({ hasText: 'Example0' }).waitFor();
});
