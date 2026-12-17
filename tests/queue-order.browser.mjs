// After npm run build, with Playwright and Chromium available:
// node --import tsx --test tests/queue-order.browser.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const { chromium } = createRequire(import.meta.url)('playwright');

test('waiting tickets are reordered by drag, keyboard and touch, and a failed save is undone', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'queue-order-browser-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('../backend/src/index.ts');
  await app.inject({ method: 'PUT', url: '/api/onboarding', payload: { status: 'dismissed' } });
  await app.inject({ method: 'PUT', url: '/api/profile', payload: { name: 'Browser User' } });
  const { run } = await import('../backend/src/db.ts');
  run("INSERT INTO projects(id,name,repo_path) VALUES (1,'Example',?)", dir);
  run("UPDATE settings SET value='true' WHERE key='paused'");
  run("INSERT INTO tickets(id,project_id,title,status) VALUES (1,1,'Alpha','ready_check'), (2,1,'Beta','ready_check'), (3,1,'Gamma','ready_check'), (4,1,'Delta','todo')");
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  let fail = false;
  const saves = [];
  async function open(options) {
    const page = await browser.newPage(options);
    page.setDefaultTimeout(5000);
    await page.route('**/*', async route => {
      const request = route.request();
      const { hostname, pathname } = new URL(request.url());
      if (hostname !== 'localhost' || pathname === '/api/events') return route.abort();
      if (!pathname.startsWith('/api/')) {
        return route.fulfill({ path: 'frontend/dist' + (pathname === '/' ? '/index.html' : pathname) });
      }
      if (request.method() === 'PUT' && pathname.startsWith('/api/queue/')) {
        saves.push(request.postDataJSON().ids);
        if (fail) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"Disk full"}' });
      }
      const result = await app.inject({ method: request.method(), url: pathname, payload: request.postDataJSON() });
      await route.fulfill({ status: result.statusCode, contentType: 'application/json', body: result.body });
    });
    await page.goto('http://localhost/#/runs/queue');
    await page.getByRole('region', { name: 'Ready Check' }).waitFor();
    return page;
  }
  const stored = async () => (await app.inject('/api/queue')).json().filter(e => e.status === 'ready_check').map(e => e.ticket_id);
  const shown = page => page.getByRole('region', { name: 'Ready Check' }).locator('li strong').allTextContents()
    .then(texts => texts.map(text => Number(text.match(/DF-(\d+)/)[1])));
  async function expectOrder(page, ids) {
    for (let i = 0; i < 50 && `${await stored()}|${await shown(page)}` !== `${ids}|${ids}`; i++) await page.waitForTimeout(100);
    assert.deepEqual(await stored(), ids);
    assert.deepEqual(await shown(page), ids);
  }

  const page = await open();
  const row = name => page.getByRole('listitem').filter({ hasText: name });
  const button = name => page.getByRole('button', { name, exact: true });
  await row('Gamma').dragTo(row('Alpha'));
  await expectOrder(page, [3, 1, 2]);
  await page.reload();
  await expectOrder(page, [3, 1, 2]);

  await button('Move DF-3 down').focus();
  await page.keyboard.press('Enter');
  await expectOrder(page, [1, 3, 2]);
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Move DF-3 down');

  const count = saves.length;
  await row('Delta').dragTo(row('Alpha'));
  assert.equal(saves.length, count, 'no drop into another status group');

  fail = true;
  await button('Move DF-2 up').click();
  await page.getByText('Disk full').waitFor();
  await expectOrder(page, [1, 3, 2]);
  fail = false;

  const touch = await open({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });
  await touch.getByRole('button', { name: 'Move DF-2 up', exact: true }).tap();
  await expectOrder(touch, [1, 2, 3]);
});
