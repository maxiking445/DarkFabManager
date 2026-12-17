// End to end: a run's agent captures a page with the helper, the ticket shows the screenshot.
// After npm run build, with Chromium available: node --import tsx --test tests/screenshot.browser.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

test('an agent run attaches a screenshot that the user can view', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-screenshot-'));
  const dataDir = join(dir, 'data'), repo = join(dir, 'projects', 'example'), bin = join(dir, 'bin');
  mkdirSync(repo, { recursive: true });
  mkdirSync(bin);
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo });

  const site = createServer((_req, res) => res.end('<body style="background:#063;color:#fff"><h1>Evidence page</h1>'));
  await new Promise(done => site.listen(0, '127.0.0.1', done));
  // Stands in for the agent CLI: it uses the helper the way the prompt describes it.
  writeFileSync(join(bin, 'claude'), `#!/bin/sh
cat > "${dir}/prompt"
env > "${dir}/env"
node "$DARKFAB_SCREENSHOT" http://127.0.0.1:${site.address().port}/ "Captured by the agent" > "${dir}/helper" 2>&1
node "$DARKFAB_SCREENSHOT" http://127.0.0.1:1/ "Unreachable" > "${dir}/unreachable" 2>&1
printf '{"result":"{\\\\"outcome\\\\":\\\\"pass\\\\",\\\\"summary\\\\":\\\\"ok\\\\",\\\\"evidence\\\\":[],\\\\"questions\\\\":[],\\\\"conflicts\\\\":[]}"}'
`, { mode: 0o755 });

  Object.assign(process.env, { DATA_DIR: dataDir, PROJECT_ROOT: join(dir, 'projects'), NODE_ENV: 'test', PATH: `${bin}:${process.env.PATH}` });
  const { app } = await import('../backend/src/app.ts');
  const { run } = await import('../backend/src/db.ts');
  const { perform } = await import('../backend/src/engine/runner.ts');
  // Scheduling stays off: the test starts its one run itself.
  run("UPDATE settings SET value='true' WHERE key='paused'");
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  process.env.PORT = new URL(base).port;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(async () => { await browser.close(); await app.close(); site.close(); rmSync(dir, { recursive: true, force: true }); });

  const post = async (url, payload) => (await app.inject({ method: 'POST', url, payload })).json();
  await app.inject({ method: 'PUT', url: '/api/profile', payload: { name: 'Browser User' } });
  const project = await post('/api/projects', { name: 'Example', repo_path: repo, definition: {} });
  const ticket = await post('/api/tickets', { project_id: project.id, title: 'Visual', desired_behavior: 'works', unacceptable_behavior: 'breaks' });
  const snapshot = { role: 'clarify', agent: { id: 7, name: 'Allstar' }, ticket: {}, project: {}, comments: [], dependencies: [] };
  const runId = Number(run("INSERT INTO runs(ticket_id,role,provider,snapshot,status) VALUES (?,'clarify','claude',?,'running')", ticket.id, JSON.stringify(snapshot)).lastInsertRowid);
  await perform(runId);
  assert.match(readFileSync(join(dir, 'helper'), 'utf8'), /attached/);
  assert.match(readFileSync(join(dir, 'unreachable'), 'utf8'), /HTTP 422: The page could not be captured/);
  assert.doesNotMatch(readFileSync(join(dir, 'env'), 'utf8'), /^DARKFAB_CAPTURE_GRANT=/m);
  assert.match(readFileSync(join(dir, 'prompt'), 'utf8'), /SCREENSHOT EVIDENCE/);

  const page = await browser.newPage();
  const { routeHash } = await import('../frontend/src/lib/navigation.ts');
  await page.goto(`${base}/${routeHash('ticket', project.id, ticket.id)}`);
  const thumbnail = page.getByRole('button', { name: 'Open screenshot in full size' });
  await thumbnail.scrollIntoViewIfNeeded();
  const size = await thumbnail.locator('img').evaluate(async img => { await img.decode(); return [img.naturalWidth, img.naturalHeight]; });
  assert.ok(size[0] <= 320 && size[1] <= 180);
  await thumbnail.click();
  const full = page.getByRole('img', { name: 'Screenshot in full size' });
  assert.deepEqual(await full.evaluate(async img => { await img.decode(); return [img.naturalWidth, img.naturalHeight]; }), [1280, 800]);
  if (process.env.SCREENSHOT_OUT) await page.screenshot({ path: process.env.SCREENSHOT_OUT });
  await page.keyboard.press('Escape');
  await full.waitFor({ state: 'detached' });

  rmSync(join(dataDir, 'attachments', String(ticket.id)), { recursive: true });
  await page.reload();
  const missing = page.getByRole('button', { name: 'Screenshot unavailable' });
  await missing.waitFor();
  assert.equal(await missing.isDisabled(), true);
});
