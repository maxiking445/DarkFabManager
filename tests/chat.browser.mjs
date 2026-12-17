// After npm run build, with Playwright and Chromium available:
// node --import tsx --test tests/chat.browser.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const { chromium } = createRequire(import.meta.url)('playwright');

test('the assistant opens everywhere, keeps its conversation and writes only after confirmation', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-browser-'));
  const answer = { reply: 'Please review the acceptance criteria: the toggle works.', action: { tool: 'create_ticket', arguments: {
    project_id: 1, title: 'Dark mode', desired_behavior: 'dark colors', unacceptable_behavior: 'unreadable text', acceptance: 'the toggle works' } } };
  const ollama = createServer((req, res) => res.end(JSON.stringify(req.url === '/api/tags'
    ? { models: [{ name: 'fake-model' }] } : { message: { content: JSON.stringify(answer) } })));
  await new Promise(resolve => ollama.listen(0, '127.0.0.1', resolve));
  Object.assign(process.env, { DATA_DIR: dir, PROJECT_ROOT: dir, NODE_ENV: 'test', OLLAMA_URL: `http://127.0.0.1:${ollama.address().port}` });
  const { app } = await import('../backend/src/index.ts');
  await app.inject({ method: 'PUT', url: '/api/profile', payload: { name: 'Browser User' } });
  const { run, rows } = await import('../backend/src/db.ts');
  run("INSERT INTO projects(id,name,repo_path) VALUES (1,'Example',?)", dir);
  let browser;
  // The browser goes first: its open event stream would block app.close().
  t.after(async () => { await browser?.close(); await app.close(); ollama.close(); rmSync(dir, { recursive: true, force: true }); });

  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  page.setDefaultTimeout(30000);

  const launcher = page.getByRole('button', { name: 'Open assistant' });
  const panel = page.getByRole('region', { name: 'Assistant chat' });
  await page.goto(url);
  for (const view of ['board', 'runs', 'decisions', 'projects', 'settings']) {
    await page.goto(`${url}/#/${view}`);
    await launcher.click();
    await panel.waitFor();
    await page.getByRole('button', { name: 'Close assistant' }).click();
  }

  await page.goto(`${url}/#/board`);
  await launcher.click();
  await panel.getByLabel(/^Provider/).selectOption('ollama');
  assert.equal(await panel.getByLabel(/^Model/).inputValue(), 'fake-model');
  await panel.getByLabel('Message').fill('Add dark mode. I want dark colors, never unreadable text. It is done when the toggle works.');
  await panel.getByRole('button', { name: 'Send' }).click();
  await panel.getByRole('button', { name: 'Create draft' }).waitFor();
  assert.equal(rows('SELECT id FROM tickets').length, 0);

  await page.goto(`${url}/#/runs`);
  await page.reload();
  await launcher.click();
  await panel.getByRole('button', { name: 'Create draft' }).click();
  await panel.getByText(/Saved draft ticket DF-\d+/).waitFor();
  assert.equal(rows('SELECT id FROM tickets').length, 1);

  // The ticket is a modal dialog: the assistant stays usable above it, and Escape closes only the chat.
  await panel.getByRole('link', { name: /Open DF-/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  await launcher.click();
  await panel.getByLabel('Message').fill('still usable');
  await page.screenshot({ path: process.env.CHAT_SCREENSHOT || join(dir, 'chat.png') });
  await panel.getByLabel('Message').press('Escape');
  await panel.waitFor({ state: 'detached' });
  assert.equal(await dialog.isVisible(), true);
});
