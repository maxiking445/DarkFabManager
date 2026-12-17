// After npm run build: node --import tsx --test tests/profile-assignment.browser.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';

test('profile setup, live avatars, Board filters and ticket notifications work together', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-browser-profile-'));
  Object.assign(process.env, { DATA_DIR: join(dir, 'data'), NODE_ENV: 'test' });
  const { app } = await import('../backend/src/app.ts');
  await app.inject({ method: 'PUT', url: '/api/onboarding', payload: { status: 'dismissed' } });
  const { db, run } = await import('../backend/src/db.ts');
  const { update } = await import('../backend/src/engine/events.ts');
  const root = await app.listen({ host: '127.0.0.1', port: 0 });
  let browser;
  t.after(async () => {
    await browser?.close();
    app.server.closeAllConnections();
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  run("UPDATE settings SET value='true' WHERE key='paused'");
  run("INSERT INTO projects(name,repo_path) VALUES ('Profile Demo',?)", dir);
  for (const title of ['Question for you', 'Agent task', 'Open task']) {
    run('INSERT INTO tickets(project_id,title) VALUES (1,?)', title);
  }
  update(1, 'draft', 'question', 'Choose a branch');
  update(2, 'todo');
  run("INSERT INTO comments(ticket_id,author,body) VALUES (1,'User','Historical comment')");
  run("INSERT INTO comments(ticket_id,author,body) VALUES (1,'Named agent (clarify)','Agent question')");

  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  const context = await browser.newContext({ viewport: { width: 375, height: 750 } });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.route('https://**', route => route.abort());
  await page.goto(root);
  const setup = page.getByRole('dialog', { name: 'Set up your profile' });
  await setup.getByLabel('Name', { exact: true }).fill('Taylor Chen');
  await setup.getByRole('button', { name: 'Save profile' }).click();
  const profileButton = page.getByRole('button', { name: 'Profile menu' });
  await profileButton.getByText('TC', { exact: true }).waitFor();
  assert.equal(await profileButton.textContent(), 'TC');
  await page.reload();
  await profileButton.getByText('TC', { exact: true }).waitFor();
  assert.equal(await setup.count(), 0);

  const second = await context.newPage();
  await second.route('https://**', route => route.abort());
  await second.goto(root);
  await second.getByRole('button', { name: 'Profile menu' }).getByText('TC', { exact: true }).waitFor();

  await profileButton.click();
  await page.getByRole('button', { name: 'Edit profile' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit profile' });
  await edit.getByLabel('Name', { exact: true }).fill('Taylor Morgan');
  await edit.getByLabel('Profile picture (optional)').setInputFiles({
    name: 'avatar.gif', mimeType: 'image/gif',
    buffer: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
  });
  await edit.locator('.person-avatar img').waitFor();
  await edit.getByRole('button', { name: 'Save profile' }).click();
  await profileButton.locator('img').waitFor();
  await second.getByTitle('Taylor Morgan').first().waitFor();

  const filter = page.getByLabel('Filter by assignee');
  await filter.selectOption({ label: 'Assigned to me' });
  const cards = page.locator('.ticket-card');
  assert.equal(await cards.count(), 1);
  await cards.getByRole('img', { name: 'Taylor Morgan' }).locator('img').waitFor();
  await page.getByRole('button', { name: 'Notifications (1)' }).click();
  const notification = page.locator('#notifications-menu').getByRole('link', { name: /Question for you/ });
  assert.match(await notification.getAttribute('href'), /#\/ticket\/1\?project=1/);
  await notification.click();
  const ticket = page.getByRole('dialog', { name: 'Ticket DF-1' });
  await ticket.locator('.ticket-assignee').getByText('Taylor Morgan', { exact: true }).waitFor();
  const historicalComment = ticket.locator('.comment').filter({ hasText: 'Historical comment' });
  await historicalComment.getByText('Taylor Morgan', { exact: true }).waitFor();
  await historicalComment.locator('.person-avatar img').waitFor();
  await ticket.getByText('Named agent (clarify)', { exact: true }).waitFor();
  await ticket.getByRole('button', { name: 'Approve for Ready Check' }).click();
  await ticket.locator('.ticket-assignee').getByText('Lee "Apollo" Adama', { exact: true }).waitFor();
  await ticket.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Notifications (0)' }).waitFor();
  assert.equal(await cards.count(), 0);

  await filter.selectOption({ label: 'Unassigned' });
  assert.equal(await cards.count(), 1);
  await cards.getByText('Open task').click();
  const open = page.getByRole('dialog', { name: 'Ticket DF-3' });
  await open.getByRole('button', { name: /^Reassign ticket/ }).click();
  const kara = open.getByRole('button', { name: 'Kara "Starbuck" Thrace (Implement)' });
  assert.equal(await kara.locator('svg[data-icon]').count(), 1);
  await kara.click();
  await open.locator('.ticket-assignee').getByText('Kara "Starbuck" Thrace', { exact: true }).waitFor();
  await open.getByText(/Assignee changed from Unassigned to Kara/).waitFor();
  await second.locator('.ticket-card').filter({ hasText: 'Open task' })
    .getByRole('img', { name: 'Kara "Starbuck" Thrace · Implement' }).waitFor();
  await open.getByRole('button', { name: 'Close', exact: true }).click();
  await filter.selectOption({ label: 'Kara "Starbuck" Thrace' });
  assert.equal(await cards.count(), 2);
  assert.equal(await cards.getByRole('img', { name: 'Kara "Starbuck" Thrace · Implement' }).count(), 2);
});
