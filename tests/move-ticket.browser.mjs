// After npm run build, with Playwright and Chromium available:
// node --import tsx --test tests/move-ticket.browser.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const { chromium } = createRequire(import.meta.url)('playwright');

test('the board confirms single-ticket moves and treats every dismissal as a cancel', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'move-ticket-browser-'));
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
    payload: {
      project_id: 1,
      title: 'Movable ticket',
      desired_behavior: 'Confirm the destination',
      unacceptable_behavior: 'Move after cancellation',
    },
  });
  assert.equal(created.statusCode, 201, created.body);
  const { id } = created.json();
  const ticketPath = '/api/tickets/' + id;

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  const moveRequests = [];
  const nativeDialogs = [];
  page.on('dialog', async dialog => {
    nativeDialogs.push(dialog.type());
    await dialog.dismiss();
  });
  await page.route('**/*', async route => {
    const request = route.request();
    const { hostname, pathname } = new URL(request.url());
    if (hostname !== 'localhost' || pathname === '/api/events') return route.abort();
    if (!pathname.startsWith('/api/')) {
      return route.fulfill({ path: 'frontend/dist' + (pathname === '/' ? '/index.html' : pathname) });
    }
    if (pathname === ticketPath + '/move') moveRequests.push(request.postDataJSON());
    const response = await app.inject({ method: request.method(), url: pathname, payload: request.postDataJSON() });
    await route.fulfill({ status: response.statusCode, body: response.body, contentType: 'application/json' });
  });

  const column = status => page.locator('.column').filter({
    has: page.getByText(status, { exact: true }),
  });
  const card = page.getByRole('link', { name: /Movable ticket/ });
  const dialog = page.getByRole('dialog', { name: 'Move DF-' + id });
  const comment = dialog.getByRole('textbox', { name: 'Comment (optional)' });
  const close = dialog.getByRole('button', { name: 'Close' });
  const confirm = dialog.getByRole('button', { name: 'Confirm' });
  async function checkTicket(status, comments) {
    const ticket = (await app.inject(ticketPath)).json();
    assert.equal(ticket.status, status);
    assert.deepEqual(ticket.comments.map(comment => comment.body), comments);
  }
  async function dispatchDrop(status) {
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
    await card.dispatchEvent('dragstart', { dataTransfer });
    await column(status).dispatchEvent('drop', { dataTransfer });
    await dataTransfer.dispose();
  }

  await page.goto('http://localhost/');
  for (const dismiss of [
    () => dialog.getByRole('button', { name: 'Cancel' }).click(),
    () => page.keyboard.press('Escape'),
    () => close.click(),
  ]) {
    await card.dragTo(column('Ready Check'));
    await dialog.getByText('Destination Ready Check').waitFor();
    assert.equal(await dialog.count(), 1);
    assert.ok(await close.evaluate(el => el === document.activeElement));
    await comment.fill('Discard this comment');
    await dismiss();
    await dialog.waitFor({ state: 'hidden' });
    assert.ok(await card.evaluate(el => el === document.activeElement));
    await checkTicket('draft', []);
  }
  assert.deepEqual(moveRequests, []);
  assert.deepEqual(nativeDialogs, []);

  await card.dragTo(column('Ready Check'));
  await confirm.click();
  await column('Ready Check').getByRole('link', { name: /Movable ticket/ }).waitFor();
  await checkTicket('ready_check', []);

  await page.setViewportSize({ width: 320, height: 568 });
  await dispatchDrop('Todo');
  await dialog.getByText('Destination Todo').waitFor();
  const bounds = await dialog.boundingBox();
  const closeBounds = await close.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 320);
  assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 568);
  assert.ok(closeBounds.x >= bounds.x + bounds.width / 2);
  assert.ok(closeBounds.y < (await comment.boundingBox()).y);
  const message = 'Ready to start.\nKeep the existing checks.';
  await comment.fill(message);
  await confirm.click();
  await column('Todo').getByRole('link', { name: /Movable ticket/ }).waitFor();
  await checkTicket('todo', [message]);

  await dispatchDrop('Done');
  await page.getByText('Done is controlled by verification and merge').waitFor();
  assert.equal(await dialog.count(), 0);
  assert.deepEqual(moveRequests, [
    { status: 'ready_check', comment: '' },
    { status: 'todo', comment: message },
  ]);
  assert.deepEqual(nativeDialogs, []);
  await checkTicket('todo', [message]);
});
