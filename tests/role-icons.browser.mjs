// After npm run build -w frontend, run with node --import tsx --test tests/role-icons.browser.mjs.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';

test('role icons are picked without typing, persist across reload, fall back for legacy values and are legible in both themes', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'role-icons-browser-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('../backend/src/index.ts');
  await app.inject({ method: 'PUT', url: '/api/onboarding', payload: { status: 'dismissed' } });
  const { db } = await import('../backend/src/db.ts');
  await app.inject({ method: 'PUT', url: '/api/profile', payload: { name: 'Browser User' } });
  db.prepare("UPDATE role_catalog SET icon='⚒' WHERE key='implement'").run();
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route('**/*', async route => {
    const request = route.request();
    const { hostname, pathname } = new URL(request.url());
    if (hostname !== 'localhost' || pathname === '/api/events') return route.abort();
    if (!pathname.startsWith('/api/')) {
      return route.fulfill({ path: join('frontend/dist', pathname === '/' ? 'index.html' : pathname) });
    }
    if (pathname === '/api/providers') return route.fulfill({ json: {} });
    const payload = request.postData();
    const response = await app.inject({
      method: request.method(), url: pathname,
      ...(payload ? { payload, headers: { 'content-type': 'application/json' } } : {})
    });
    return route.fulfill({ status: response.statusCode, body: response.body, contentType: 'application/json' });
  });

  await page.goto('http://localhost/');
  // Navigation uses Font Awesome SVGs, not text glyphs.
  assert.ok(await page.locator('.sidebar a svg[data-icon]').count() >= 5);
  await page.getByText('Settings', { exact: true }).click();
  await page.getByRole('link', { name: 'Roles', exact: true }).click();

  // Legacy character: fallback icon on the card.
  const legacy = page.locator('.role-tile', { hasText: 'Implement' });
  await legacy.locator('svg[data-icon="circle-question"]').waitFor();
  assert.equal(await legacy.locator('svg[data-icon="circle-question"]').count(), 1);

  await page.getByRole('button', { name: 'Create role', exact: true }).click();
  const modal = page.getByRole('dialog');
  assert.equal(await modal.getByRole('textbox', { name: 'Role icon' }).count(), 0);
  const group = modal.getByRole('radiogroup', { name: 'Role icon' });
  const options = group.getByRole('radio');
  assert.equal(await options.count(), 20);
  const names = await options.evaluateAll(els => els.map(el => el.getAttribute('aria-label')));
  assert.equal(new Set(names).size, 20);
  await modal.getByRole('textbox', { name: 'Role name' }).fill('Security');
  await modal.getByRole('textbox', { name: 'Role key' }).fill('security');

  // Keyboard operation: arrow keys move the selection; focus ring and selected state are visible.
  await group.getByRole('radio', { name: 'Gears' }).focus();
  await page.keyboard.press('ArrowRight');
  const book = group.getByRole('radio', { name: 'Book' });
  assert.equal(await book.getAttribute('aria-checked'), 'true');
  assert.equal(await book.evaluate(el => el === document.activeElement), true);
  assert.notEqual(await book.evaluate(el => getComputedStyle(el).outlineStyle), 'none');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await group.getByRole('radio', { name: 'Rocket' }).count(), 1);
  await group.getByRole('radio', { name: 'Shield' }).click();
  assert.equal(await group.getByRole('radio', { name: 'Shield' }).getAttribute('aria-checked'), 'true');
  assert.equal(await group.locator('[aria-checked="true"]').count(), 1);
  await modal.getByRole('button', { name: 'Save role' }).click();
  await page.locator('.role-tile', { hasText: 'Security' }).locator('svg[data-icon="shield"]').waitFor();
  assert.equal((await app.inject('/api/state')).json().roleCatalog.find(r => r.key === 'security').icon, 'shield');

  // Reload keeps the icon; editing changes it and lets a legacy role get a real icon.
  await page.reload();
  await page.locator('.role-tile', { hasText: 'Security' }).locator('svg[data-icon="shield"]').waitFor();
  await page.locator('.role-tile', { hasText: 'Implement' }).click();
  const edit = page.getByRole('dialog');
  assert.equal(await edit.locator('[role="radio"][aria-checked="true"]').count(), 0);
  await edit.getByRole('radio', { name: 'Code' }).click();
  await edit.getByRole('button', { name: 'Save role' }).click();
  await page.locator('.role-tile', { hasText: 'Implement' }).locator('svg[data-icon="code"]').waitFor();
  await page.reload();
  await page.locator('.role-tile', { hasText: 'Implement' }).locator('svg[data-icon="code"]').waitFor();

""  // The ticket reassignment selector shows the persisted role icon and works by keyboard.
  const projectId = Number(db.prepare("INSERT INTO projects(name,repo_path) VALUES ('Icons',?)").run(dir).lastInsertRowid);
  const ticketId = Number(db.prepare("INSERT INTO tickets(project_id,title,status) VALUES (?,'Pick me','draft')").run(projectId).lastInsertRowid);
  await app.inject({ method: 'POST', url: '/api/agents', payload: { name: 'Coder', roles: ['implement'], provider: 'codex', model: 'm' } });
  await page.goto(`http://localhost/#/ticket/${ticketId}?project=${projectId}`);
  await page.reload();
  const ticket = page.getByRole('dialog', { name: `Ticket DF-${ticketId}` });
  const reassign = ticket.getByRole('button', { name: /^Reassign ticket/ });
  await reassign.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  assert.equal(await reassign.getAttribute('aria-expanded'), 'false');
  assert.equal(await ticket.count(), 1);
  await page.keyboard.press('Enter');
  const coder = ticket.getByRole('button', { name: 'Coder (Implement)' });
  await coder.locator('svg[data-icon="code"]').waitFor();
  await coder.focus();
  await page.keyboard.press('Enter');
  await ticket.locator('.assignee-identity svg[data-icon="code"]').waitFor();
  await ticket.getByRole('button', { name: 'Close', exact: true }).click();
  await page.goto('http://localhost/#/settings');
  await page.getByRole('link', { name: 'Roles', exact: true }).click();

  // Accessible names and legibility (contrast >= 3:1 for icons) in both themes.
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => document.documentElement.setAttribute('data-theme', value), theme);
    await page.getByRole('button', { name: 'Create role', exact: true }).click();
    const dialog = page.getByRole('dialog');
    assert.equal(await dialog.getByRole('button', { name: 'Close', exact: true }).count(), 1);
    const ratios = await dialog.locator('.role-icon-option').evaluateAll(els => {
      const rgb = value => value.match(/[\d.]+/g).slice(0, 3).map(Number);
      const lum = ([r, g, b]) => [r, g, b].map(c => (c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
        .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
      return els.map(el => {
        const a = lum(rgb(getComputedStyle(el).color)), b = lum(rgb(getComputedStyle(el).backgroundColor));
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      });
    });
    assert.ok(Math.min(...ratios) >= 3, `${theme} theme icon contrast ${Math.min(...ratios)}`);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  }
});
