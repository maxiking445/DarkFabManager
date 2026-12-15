// After npm run build, with Playwright and Chromium available:
// node --test tests/creation-actions.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { chromium } = require('playwright');

const project = { id: 2, name: 'Example Workspace' };
const ticket = { id: 9, project_id: project.id, title: 'Linked ticket', status: 'draft', priority: 2, revision: 1 };
const entries = Array.from({ length: 50 }, (_, id) => ({
  id,
  key: String(id),
  name: `Entry ${id}`,
  roles: ['implement'],
  provider: 'codex',
  model: 'example-model',
}));
const state = {
  projects: [project],
  tickets: [ticket],
  runs: [],
  settings: {},
  roles: [],
  agents: entries,
  roleCatalog: entries,
  profile: { name: 'Browser User', avatar: '' },
};

async function openPage(t, viewport) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  page.setDefaultTimeout(5000);
  await page.route('**/*', route => {
    const { hostname, pathname } = new URL(route.request().url());
    if (hostname !== 'localhost' || pathname === '/api/events') return route.abort();
    if (pathname === '/api/state') return route.fulfill({ json: state });
    if (pathname === '/api/tickets/9') return route.fulfill({ json: ticket });
    if (pathname === '/api/mcp/status') return route.fulfill({ json: {
      internal: { codex: { configured: false, message: '' }, claude: { configured: false, message: '' } },
      docker: false,
    } });
    if (pathname.startsWith('/api/')) return route.fulfill({ json: {} });
    return route.fulfill({ path: path.join('frontend/dist', pathname === '/' ? 'index.html' : pathname) });
  });
  return page;
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 320, height: 568 }, { width: 568, height: 320 }]) {
  test(`creation actions stay visible and operable at ${viewport.width}×${viewport.height}`, async t => {
    const page = await openPage(t, viewport);
    await page.goto('http://localhost/#/settings?project=2');
    const main = page.locator('main');
    let sharedPosition;
    for (const { tab, name, field } of [
      { tab: 'Agents', name: 'agent', field: 'Name' },
      { tab: 'Roles', name: 'role', field: 'Role name' },
    ]) {
      await page.getByRole('link', { name: tab, exact: true }).click();
      const lastCard = page.locator('.agent-tile, .role-tile').last();
      await lastCard.waitFor();
      const action = page.getByRole('button', { name: `Create ${name}`, exact: true });
      const heading = page.getByRole('heading', { name: `New ${name}`, exact: true });

      await page.getByRole('link', { name: 'Scheduler', exact: true }).focus();
      await page.keyboard.press('Tab');
      assert.ok(await action.evaluate(el => el === document.activeElement && el.matches(':focus-visible')));
      const position = await action.boundingBox();
      assert.ok(position.x >= 0 && position.y >= 0);
      assert.equal(position.x + position.width, viewport.width - 12);
      assert.equal(position.y + position.height, viewport.height - 12);
      assert.ok(position.height >= 44);
      if (sharedPosition) assert.deepEqual(position, sharedPosition);
      sharedPosition = position;

      await page.keyboard.press('Enter');
      await heading.waitFor();
      const close = page.getByRole('button', { name: 'Close', exact: true });
      await close.click();
      await heading.waitFor({ state: 'hidden' });

      const scroll = await main.evaluate(el => {
        el.scrollTop = el.scrollHeight;
        return { top: el.scrollTop, width: el.scrollWidth, clientWidth: el.clientWidth };
      });
      assert.ok(scroll.top > 0, 'Fixture must scroll');
      assert.equal(scroll.width, scroll.clientWidth);
      assert.deepEqual(await action.boundingBox(), position);
      const card = await lastCard.boundingBox();
      assert.ok(card.y >= 0 && card.y + card.height <= position.y, 'Last card must fit above the action');
      await lastCard.click({ trial: true });
      await action.click();
      await heading.waitFor();
      await page.getByRole('textbox', { name: field, exact: true }).fill('Sample name');
      await page.getByRole('button', { name: `Save ${name}`, exact: true }).click({ trial: true });
      await close.click();
    }
  });
}

test('ticket links restore selection after reload and browser history navigation', async t => {
  const page = await openPage(t, { width: 1280, height: 800 });
  await page.goto('http://localhost/#/board?project=2');
  await page.getByRole('link', { name: /Linked ticket/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Ticket DF-9' });
  const title = dialog.getByRole('heading', { name: ticket.title, exact: true });
  await title.waitFor();
  await page.waitForURL('**/#/ticket/9?project=2');
  await page.reload();
  await title.waitFor();
  await page.goBack();
  await dialog.waitFor({ state: 'detached' });
  await page.getByRole('heading', { name: project.name, exact: true }).waitFor();
  await page.goForward();
  await title.waitFor();
});
