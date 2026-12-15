// After npm run build, run with node --test tests/auth.browser.mjs.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';

test('Claude authorization link, masked code entry, cancellation and retry in Providers', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext();
  context.setDefaultTimeout(5000);
  const origin = 'http://localhost';
  const authorization = 'https://claude.ai/oauth/authorize?state=fixture';
  const state = { projects: [], tickets: [], runs: [], settings: {}, roles: [], agents: [], jobs: [] };
  const submissions = [];
  let attempts = 0;
  let login;
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.href === authorization) return route.fulfill({ body: 'Authorization fixture' });
    if (url.origin !== origin || url.pathname === '/api/events') return route.abort();
    if (!url.pathname.startsWith('/api/')) {
      return route.fulfill({ path: join('frontend/dist', url.pathname === '/' ? 'index.html' : url.pathname) });
    }
    if (url.pathname === '/api/state') return route.fulfill({ json: state });
    if (url.pathname === '/api/providers') {
      return route.fulfill({ json: { claude: { available: true, authenticated: login?.status === 'complete' } } });
    }
    if (url.pathname === '/api/login/claude' && request.method() === 'POST') {
      login = { id: String(++attempts), provider: 'claude', status: 'running', url: authorization, acceptsCode: true };
      return route.fulfill({ json: { id: login.id } });
    }
    if (login && url.pathname === '/api/login/' + login.id) return route.fulfill({ json: login });
    if (login && url.pathname === '/api/login/' + login.id + '/cancel') {
      login = { id: login.id, provider: 'claude', status: 'cancelled', output: 'Login cancelled.' };
      return route.fulfill({ json: login });
    }
    if (login && url.pathname === '/api/login/' + login.id + '/code') {
      const { code } = request.postDataJSON();
      submissions.push({ id: login.id, code });
      login = code === 'valid#fixture'
        ? { id: login.id, provider: 'claude', status: 'complete', output: 'Signed in to Claude.' }
        : { id: login.id, provider: 'claude', status: 'failed', output: 'Invalid or expired code. Sign in again and use a fresh authorization code.' };
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ status: 404, json: {} });
  });

  const page = await context.newPage();
  await page.goto(origin + '/#/settings/providers');
  const claude = page.locator('.provider').filter({ has: page.getByText('Claude', { exact: true }) });
  await claude.getByRole('button', { name: 'Sign in' }).click();
  const link = page.getByRole('link', { name: /Open Claude authorization/ });
  const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()]);
  await popup.waitForURL(authorization);
  await popup.close();
  await page.getByRole('button', { name: 'Cancel login' }).click();
  await page.getByRole('status').getByText('Login cancelled.').waitFor();

  const retry = page.getByRole('button', { name: 'Retry login' });
  const input = page.getByLabel('Authorization code');
  const submit = page.getByRole('button', { name: 'Submit code' });
  await retry.click();
  await input.fill('expired#fixture');
  assert.equal(await input.getAttribute('type'), 'password');
  await submit.click();
  await page.getByRole('status').getByText(/Invalid or expired code/).waitFor();

  await retry.click();
  await input.fill('valid#fixture');
  await submit.click();
  await page.getByRole('status').getByText('Signed in to Claude.').waitFor();
  await claude.getByText('signed in', { exact: true }).waitFor();
  assert.deepEqual(submissions, [{ id: '2', code: 'expired#fixture' }, { id: '3', code: 'valid#fixture' }]);
  assert.equal(await input.count(), 0);
});
