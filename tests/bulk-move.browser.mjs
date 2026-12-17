// After npm run build, with Playwright and Chromium available:
// node --import tsx --test tests/bulk-move.browser.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const { chromium } = createRequire(import.meta.url)('playwright');

test('board selection, group drag, keyboard and touch moves share the same workflow', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'bulk-move-browser-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('../backend/src/index.ts');
  await app.inject({ method: 'PUT', url: '/api/onboarding', payload: { status: 'dismissed' } });
  await app.inject({ method: 'PUT', url: '/api/profile', payload: { name: 'Browser User' } });
  const { run } = await import('../backend/src/db.ts');
  run("INSERT INTO projects(id,name,repo_path) VALUES (1,'Example',?)", dir);
  run("UPDATE settings SET value='true' WHERE key='paused'");
  run("INSERT INTO tickets(id,project_id,title,status) VALUES (1,1,'Alpha','draft'), (2,1,'Beta','ready_check'), (3,1,'Gamma','draft')");
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const requests = [];
  async function configure(page) {
    await page.route('**/*', async route => {
      const request = route.request();
      const { hostname, pathname } = new URL(request.url());
      if (hostname !== 'localhost' || pathname === '/api/events') return route.abort();
      if (!pathname.startsWith('/api/')) {
        return route.fulfill({ path: 'frontend/dist' + (pathname === '/' ? '/index.html' : pathname) });
      }
      if (request.method() === 'POST' && pathname.endsWith('/move')) {
        requests.push({ pathname, body: request.postDataJSON() });
      }
      const result = await app.inject({ method: request.method(), url: pathname, payload: request.postDataJSON() });
      await route.fulfill({ status: result.statusCode, contentType: 'application/json', body: result.body });
    });
    await page.goto('http://localhost/');
  }
  async function statuses() {
    const tickets = await Promise.all([1, 2, 3].map(async id => (await app.inject('/api/tickets/' + id)).json()));
    return tickets.map(ticket => ticket.status);
  }

  const page = await browser.newPage({ viewport: { width: 1800, height: 900 } });
  page.setDefaultTimeout(5000);
  await configure(page);
  const card = name => page.getByRole('link', { name: new RegExp(name) });
  const checkbox = name => page.getByRole('checkbox', { name: new RegExp(name) });
  const column = name => page.locator('.column').filter({ has: page.locator('.column-title span').getByText(name, { exact: true }) });
  const selection = count => page.getByRole('status').getByText(new RegExp(`^${count} selected`));
  const moveMenu = page.getByRole('button', { name: 'Move selected to…' });

  assert.equal(await checkbox('Alpha').evaluate(input => getComputedStyle(input.parentElement).opacity), '0');
  await card('Alpha').hover();
  await checkbox('Alpha').check();
  await page.mouse.move(0, 0);
  await card('Beta').focus();
  assert.equal(await checkbox('Beta').evaluate(input => getComputedStyle(input.parentElement).opacity), '1');
  await page.keyboard.press('Tab');
  assert.ok(await checkbox('Beta').evaluate(input => input === document.activeElement));
  await page.keyboard.press('Space');
  await selection(2).waitFor();
  assert.equal(await page.locator('.board-card.is-selected').count(), 2);
  assert.equal(await checkbox('Alpha').evaluate(input => getComputedStyle(input.parentElement).opacity), '1');
  await page.keyboard.press('Space');
  await selection(1).waitFor();
  await page.keyboard.press('Space');
  await selection(2).waitFor();
  assert.match(page.url(), /#\/board/);
  assert.equal(await page.getByRole('dialog').count(), 0);

  await card('Alpha').click();
  const details = page.getByRole('dialog', { name: 'Ticket DF-1' });
  await details.getByRole('heading', { name: 'Alpha' }).waitFor();
  await details.getByRole('button', { name: 'Close' }).click();
  await details.waitFor({ state: 'hidden' });
  await selection(2).waitFor();
  assert.ok(await card('Alpha').evaluate(link => link === document.activeElement));

  const data = await page.evaluateHandle(() => new DataTransfer());
  await card('Alpha').dispatchEvent('dragstart', { dataTransfer: data });
  await page.getByText('2 selected · Moving 2 tickets').waitFor();
  assert.equal(await page.locator('.board-card.is-dragging').count(), 2);
  await column('Done').dispatchEvent('dragover', { dataTransfer: data });
  await column('Done').locator('.drop-reason').waitFor();
  await column('Done').dispatchEvent('drop', { dataTransfer: data });
  await data.dispose();
  const invalid = page.getByRole('alert');
  await invalid.getByText(/DF-1, DF-2.*Done is controlled/).waitFor();
  assert.deepEqual(requests, []);
  assert.deepEqual(await statuses(), ['draft', 'ready_check', 'draft']);
  await selection(2).waitFor();

  await card('Alpha').dragTo(column('Todo'));
  let confirm = page.getByRole('dialog', { name: 'Move 2 tickets' });
  await confirm.getByText('DF-1, DF-2').waitFor();
  await page.keyboard.press('Escape');
  await selection(2).waitFor();
  assert.deepEqual(requests, []);

  await card('Gamma').dragTo(column('Todo'));
  await page.getByRole('dialog', { name: 'Move DF-3' }).getByRole('button', { name: 'Confirm' }).click();
  await column('Todo').getByRole('link', { name: /Gamma/ }).waitFor();
  await selection(2).waitFor();
  assert.deepEqual(await statuses(), ['draft', 'ready_check', 'todo']);

  const alphaObstruction = join(dir, 'ticket-state', `DF-1.json.${process.pid}.tmp`);
  const betaObstruction = join(dir, 'ticket-state', `DF-2.json.${process.pid}.tmp`);
  mkdirSync(alphaObstruction);
  mkdirSync(betaObstruction);
  await moveMenu.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('dialog', { name: 'Move selected to' });
  await menu.waitFor();
  assert.equal(await menu.getByRole('button', { name: 'Done' }).isDisabled(), true);
  assert.ok(await menu.getByRole('button', { name: 'Close' }).evaluate(button => button === document.activeElement));
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  assert.ok(await moveMenu.evaluate(button => button === document.activeElement));

  await card('Beta').click({ button: 'right' });
  await menu.getByRole('button', { name: 'Todo' }).click();
  await confirm.getByRole('button', { name: 'Confirm' }).click();
  await invalid.getByText(/No tickets moved.*DF-1.*DF-2/).waitFor();
  await selection(2).waitFor();
  assert.deepEqual(await statuses(), ['draft', 'ready_check', 'todo']);

  rmdirSync(alphaObstruction);
  await card('Beta').dragTo(column('Todo'));
  await confirm.getByRole('button', { name: 'Confirm' }).click();
  await invalid.getByText(/Moved 1 ticket to Todo.*DF-2.*EISDIR/).waitFor();
  await selection(1).waitFor();
  await column('Todo').getByRole('link', { name: /Alpha/ }).waitFor();
  assert.equal(await checkbox('Alpha').isChecked(), false);
  assert.equal(await checkbox('Beta').isChecked(), true);
  assert.deepEqual(await statuses(), ['todo', 'ready_check', 'todo']);

  rmdirSync(betaObstruction);
  await moveMenu.focus();
  await page.keyboard.press('Enter');
  // Draft and Ready Check precede Todo. Ready Check is disabled for this selection.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  confirm = page.getByRole('dialog', { name: 'Move DF-2' });
  await confirm.getByText('Destination Todo').waitFor();
  await confirm.getByRole('button', { name: 'Confirm' }).click();
  await column('Todo').getByRole('link', { name: /Beta/ }).waitFor();
  await page.getByRole('button', { name: 'Clear selection' }).waitFor({ state: 'detached' });
  assert.equal(requests[0].pathname, '/api/tickets/3/move');
  assert.deepEqual(requests.slice(1).map(request => request.body.ids), [[1, 2], [1, 2], [2]]);

  const touch = await browser.newPage({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  touch.setDefaultTimeout(5000);
  await configure(touch);
  const touchCheckbox = touch.getByRole('checkbox', { name: /Alpha/ });
  assert.equal(await touchCheckbox.evaluate(input => getComputedStyle(input.parentElement).opacity), '1');
  await touchCheckbox.tap();
  await touch.getByRole('button', { name: 'Clear selection' }).tap();
  assert.equal(await touchCheckbox.isChecked(), false);
  await touchCheckbox.tap();
  await touch.getByRole('button', { name: 'Move selected to…' }).tap();
  await touch.getByRole('dialog', { name: 'Move selected to' }).getByRole('button', { name: 'Draft' }).tap();
  await touch.getByRole('dialog', { name: 'Move DF-1' }).getByRole('button', { name: 'Confirm' }).tap();
  await touch.getByRole('button', { name: 'Clear selection' }).waitFor({ state: 'detached' });
  assert.deepEqual(await statuses(), ['draft', 'todo', 'todo']);

  await touchCheckbox.tap();
  await touch.getByRole('checkbox', { name: /Beta/ }).tap();
  await touch.getByRole('button', { name: 'Move selected to…' }).tap();
  await touch.getByRole('dialog', { name: 'Move selected to' }).getByRole('button', { name: 'Todo' }).tap();
  const mixed = touch.getByRole('dialog', { name: 'Move 2 tickets' });
  await mixed.getByText('1 will move. 1 already in Todo.').waitFor();
  await mixed.getByRole('button', { name: 'Confirm' }).tap();
  await touch.getByRole('status').getByText('Moved 1 ticket to Todo. 1 ticket already there.').waitFor();
  assert.deepEqual(await statuses(), ['todo', 'todo', 'todo']);

  // One typed comment reaches every moved ticket, and no other ticket.
  async function comments() {
    return Promise.all([1, 2, 3].map(async id => (await app.inject('/api/tickets/' + id)).json().comments.map(item => item.body)));
  }
  assert.deepEqual(await comments(), [[], [], []]);
  await touchCheckbox.tap();
  await touch.getByRole('checkbox', { name: /Beta/ }).tap();
  await touch.getByRole('button', { name: 'Move selected to…' }).tap();
  await touch.getByRole('dialog', { name: 'Move selected to' }).getByRole('button', { name: 'Draft' }).tap();
  const shared = touch.getByRole('dialog', { name: 'Move 2 tickets' });
  await shared.getByRole('textbox', { name: 'Comment (optional)' }).fill('  Shared first line\nsecond line  ');
  await shared.getByRole('button', { name: 'Confirm' }).tap();
  await touch.getByRole('button', { name: 'Clear selection' }).waitFor({ state: 'detached' });
  assert.deepEqual(await comments(), [['Shared first line\nsecond line'], ['Shared first line\nsecond line'], []]);
});
