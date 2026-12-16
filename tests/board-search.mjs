import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

test('board search filters by title and exact ID, keeps the query across the dialog, and resets per project', async t => {
  const server = await createServer({ root: 'frontend', server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  t.after(() => server.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(4000);
  const make = (id, project_id, status, title) => ({ id, project_id, status, title, description: '', ticket_type: 'feature' });
  const tickets = [
    make(28, 1, 'todo', 'Export report'),
    make(280, 1, 'draft', 'Unrelated item'),
    make(5, 1, 'progress', 'Fix item 28 rounding'),
    make(7, 1, 'done', 'Search Widget'),
    make(9, 1, 'ready_check', 'Another widget'),
    make(30, 2, 'todo', 'Widget in other project'),
  ];
  await page.route('https://**', route => route.abort());
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/events') return route.fulfill({ status: 204 });
    const moved = tickets.find(row => path === '/api/tickets/' + row.id + '/move');
    if (moved) moved.status = route.request().postDataJSON().status;
    const ticket = tickets.find(row => path === '/api/tickets/' + row.id);
    return route.fulfill({ json: path === '/api/state'
      ? { projects: [{ id: 1, name: 'Demo' }, { id: 2, name: 'Other project' }], tickets, agents: [], roles: [], jobs: [], runs: [], settings: {}, profile: { name: 'Taylor', avatar: '' } }
      : ticket || {} });
  });
  await page.goto(server.resolvedUrls.local[0] + '#/board?project=1');
  const search = page.getByRole('searchbox', { name: 'Search tickets' });
  const cards = () => page.locator('.ticket-card').evaluateAll(els => els.map(el => el.dataset.ticketId));
  const counts = () => page.locator('.column-title').evaluateAll(els => els.map(el => el.textContent));
  await search.waitFor();
  const allCards = (await cards()).sort();
  assert.deepEqual(allCards, ['280', '28', '5', '7', '9'].sort());
  const fullCounts = await counts();
  const columns = fullCounts.length;
  assert.ok(columns >= 6);

  // title fragment, case-insensitive, whitespace trimmed; stays in its column
  await search.fill('  WIDGET ');
  assert.deepEqual((await cards()).sort(), ['7', '9']);
  assert.equal((await counts()).length, columns);
  assert.equal(await page.locator('.column').filter({ hasText: 'Done' }).locator('.ticket-card').count(), 1);
  await page.getByText('2 of 5 tickets match').waitFor();

  // exact ID forms
  for (const q of ['DF-28', 'df-28', '28', ' 28 ']) {
    await search.fill(q);
    assert.deepEqual(await cards(), ['28'], q);
  }

  // dialog round trip
  await page.locator('.ticket-card[data-ticket-id="28"]').click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await search.inputValue(), ' 28 ');
  assert.deepEqual(await cards(), ['28']);

  // drag-and-drop while filtered keeps the query and updates the counts
  await search.fill('export');
  const column = name => page.locator('.column').filter({ has: page.getByText(name, { exact: true }) });
  await page.locator('.ticket-card[data-ticket-id="28"]').dragTo(column('Ready Check'));
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
  await column('Ready Check').locator('.ticket-card[data-ticket-id="28"]').waitFor();
  assert.equal(await column('Ready Check').locator('.column-title b').textContent(), '1');
  assert.equal(await column('Todo').locator('.column-title b').textContent(), '0');
  assert.equal(await search.inputValue(), 'export');
  await search.fill('');
  const movedCounts = await counts();

  // no results and clearing; numeric with no ticket does not fall back to titles
  await search.fill('99');
  assert.deepEqual(await cards(), []);
  await page.getByText('No tickets match your search.').waitFor();
  assert.equal((await counts()).length, columns);
  await page.getByRole('button', { name: 'Clear search' }).last().click();
  assert.equal(await search.inputValue(), '');
  assert.deepEqual(await counts(), movedCounts);
  await search.fill('   ');
  assert.deepEqual((await cards()).sort(), allCards);
  assert.deepEqual(await counts(), movedCounts);

  // project isolation
  await search.fill('widget');
  await page.evaluate(() => { window.location.hash = '#/board?project=2'; });
  await page.locator('.ticket-card[data-ticket-id="30"]').waitFor();
  assert.equal(await search.inputValue(), '');
  assert.deepEqual(await cards(), ['30']);
  await search.fill('28');
  assert.deepEqual(await cards(), []);
});
