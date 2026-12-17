// After npm run build, run with node --import tsx --test tests/onboarding.browser.mjs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';

test('a fresh installation is guided through providers, project and AI team', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'onboarding-browser-'));
  Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: dir, NODE_ENV: 'test' });
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
  const { app } = await import('../backend/src/index.ts');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  // The page stops sending requests before the server closes.
  t.after(async () => {
    await browser.close();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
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
      method: request.method(),
      url: pathname,
      ...(payload ? { payload, headers: { 'content-type': 'application/json' } } : {})
    });
    return route.fulfill({ status: response.statusCode, body: response.body, contentType: 'application/json' });
  });
  const saved = async () => (await app.inject('/api/state')).json().onboarding;
  const dialog = name => page.getByRole('dialog', { name });

  await page.goto('http://localhost/');
  const providers = dialog('Step 1 of 3: Connect a provider');
  await providers.waitFor();
  assert.equal(await providers.getByRole('button', { name: 'Continue' }).isDisabled(), true);
  await providers.getByRole('button', { name: 'Skip provider setup' }).click();

  const project = dialog('Step 2 of 3: Create a project');
  await project.waitFor();
  await page.reload();
  await project.waitFor();
  await project.getByRole('button', { name: 'Create project' }).click();
  const form = dialog('New project');
  await form.getByRole('combobox', { name: /^How should the finished application/ }).selectOption('undecided');
  await form.getByRole('button', { name: 'Save project' }).click();
  await form.getByRole('alert').waitFor();
  await form.getByRole('textbox', { name: 'Project name' }).fill('Guided');
  await form.getByRole('textbox', { name: 'Local repository path' }).fill(repo);
  await form.getByRole('button', { name: 'Save project' }).click();

  const team = dialog('Step 3 of 3: Your AI team');
  await team.waitFor();
  const agents = (await app.inject('/api/state')).json().agents;
  assert.equal(await team.locator('[data-agent-id]').count(), agents.length);
  for (const agent of agents) {
    await team.locator(`[data-agent-id="${agent.id}"]`).getByText(`${agent.provider} · ${agent.model}`).waitFor();
  }
  await team.getByRole('button', { name: `Edit ${agents[0].name}` }).click();
  const editor = dialog('Edit agent');
  await editor.getByRole('combobox', { name: /^Provider/ }).selectOption('claude');
  await editor.getByRole('button', { name: 'Save agent' }).click();
  await editor.waitFor({ state: 'hidden' });
  await team.locator(`[data-agent-id="${agents[0].id}"]`).getByText('claude · Provider default').waitFor();

  await team.getByRole('button', { name: 'Finish setup' }).click();
  await team.waitFor({ state: 'hidden' });
  assert.equal((await saved()).status, 'completed');
  assert.deepEqual((await saved()).skipped, ['provider']);
  await page.reload();
  await page.getByRole('dialog', { name: 'Set up your profile' }).waitFor();
  assert.equal(await page.getByRole('dialog', { name: /^Step/ }).count(), 0);
  await page.getByRole('button', { name: 'Close' }).click();

  await page.goto('http://localhost/#/settings');
  await page.reload();
  await page.getByRole('dialog', { name: 'Set up your profile' }).getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Resume setup' }).click();
  await providers.waitFor();
  await providers.getByRole('button', { name: 'Explore the app' }).click();
  await providers.waitFor({ state: 'hidden' });
  assert.equal((await saved()).status, 'dismissed');

  // The project step can be skipped explicitly although a project exists.
  await page.getByRole('button', { name: 'Restart setup' }).click();
  await providers.getByRole('button', { name: 'Skip provider setup' }).click();
  await project.getByRole('button', { name: 'Skip project' }).click();
  await team.waitFor();
  await team.getByRole('button', { name: 'Finish setup' }).click();
  await team.waitFor({ state: 'hidden' });
  assert.deepEqual((await saved()).skipped, ['provider', 'project']);
  assert.equal((await app.inject('/api/state')).json().projects.length, 1);
  await page.getByText('Skipped: provider setup, project creation.').waitFor();
});
