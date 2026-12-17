// After npm run build, run with node --import tsx --test tests/agent-save.browser.mjs.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';

test('agent saves report results and mark unassigned profiles as broken', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-save-browser-'));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const { app } = await import('../backend/src/index.ts');
  await app.inject({ method: 'PUT', url: '/api/onboarding', payload: { status: 'dismissed' } });
  await app.inject({ method: 'PUT', url: '/api/profile', payload: { name: 'Browser User' } });
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  let createRequests = 0;
  await page.route('**/*', async route => {
    const request = route.request();
    const { hostname, pathname } = new URL(request.url());
    if (hostname !== 'localhost' || pathname === '/api/events') return route.abort();
    if (!pathname.startsWith('/api/')) {
      return route.fulfill({ path: join('frontend/dist', pathname === '/' ? 'index.html' : pathname) });
    }
    if (pathname === '/api/providers') return route.fulfill({ json: {} });
    if (pathname === '/api/agents' && ++createRequests === 1) {
      return route.fulfill({ status: 503, json: { error: 'Agent service unavailable' } });
    }
    const payload = request.postData();
    const response = await app.inject({
      method: request.method(),
      url: pathname,
      ...(payload ? { payload, headers: { 'content-type': 'application/json' } } : {})
    });
    return route.fulfill({ status: response.statusCode, body: response.body, contentType: 'application/json' });
  });

  await page.goto('http://localhost/');
  await page.getByText('Settings', { exact: true }).click();
  await page.getByRole('link', { name: 'Agents', exact: true }).click();
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  const modal = page.getByRole('dialog');
  const name = modal.getByRole('textbox', { name: 'Name', exact: true });
  const save = modal.getByRole('button', { name: 'Save agent', exact: true });
  await save.click();
  await modal.getByRole('alert').getByText('Enter an agent name.', { exact: true }).waitFor();
  await name.fill('x'.repeat(81));
  await save.click();
  await modal.getByRole('alert').getByText('Use 80 characters or fewer for the agent name.', { exact: true }).waitFor();
  assert.equal(createRequests, 0);

  await name.fill('Unassigned browser agent');
  await modal.getByRole('combobox', { name: /^Provider/ }).selectOption('codex');
  await modal.getByRole('combobox', { name: /^Model/ }).selectOption({ index: 1 });
  await save.click();
  await modal.getByRole('alert').getByText('Agent service unavailable', { exact: true }).waitFor();
  assert.equal(await name.inputValue(), 'Unassigned browser agent');
  await save.click();
  await page.getByRole('status').getByText('Agent created').waitFor();
  await modal.waitFor({ state: 'hidden' });

  const tile = page.getByRole('button', { name: /Unassigned browser agent/ });
  const warning = tile.getByText('Broken agent. Missing role', { exact: false });
  await warning.waitFor();
  // The explanation must reach assistive technology, not only mouse hover.
  await page.getByRole('button', { name: /Unassigned browser agent.*Broken agent\. Missing role/ }).waitFor();
  assert.equal(await tile.getAttribute('title'), 'Broken agent. Missing role');
  assert.equal(await warning.locator("svg[data-icon=\"triangle-exclamation\"]").count(), 1);
  assert.equal(await warning.evaluate(el => getComputedStyle(el).color), 'rgb(255, 120, 137)');
  await tile.hover();
  await page.waitForFunction(() => {
    const hoveredTile = document.querySelector('.agent-tile.invalid:hover');
    return hoveredTile && getComputedStyle(hoveredTile).borderTopColor === 'rgb(255, 101, 120)';
  });

  await tile.click();
  await modal.getByText('Roles · No roles selected', { exact: true }).click();
  await modal.getByRole('checkbox', { name: 'Implement', exact: true }).check();
  await save.click();
  await page.getByRole('status').getByText('Agent saved').waitFor();
  await warning.waitFor({ state: 'detached' });
  assert.equal(await tile.getAttribute('title'), null);
});
