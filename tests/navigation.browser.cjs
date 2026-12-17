// After npm run build, with Playwright and Chromium available:
// node --test tests/navigation.browser.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { chromium } = require('playwright');

const origin = 'http://localhost';
const workspace = origin + '/';
const project = { id: 2, name: 'Example Workspace' };
const ticket = { id: 9, project_id: project.id, title: 'Linked ticket', status: 'draft', flag: 'paused', needs_attention: true, priority: 2, revision: 1 };
const run = { id: 13, ticket_id: ticket.id, status: 'done', role: 'implement', provider: 'codex', model: 'example' };
const state = {
  projects: [{ id: 1, name: 'Default Workspace' }, project],
  tickets: [ticket], runs: [run], settings: {}, roles: [], agents: [], jobs: [],
};
const fixtures = {
  '/api/state': state,
  '/api/providers': {},
  '/api/tickets/9': { ...ticket, runs: [run] },
  '/api/runs/13/events': [{ id: 1, kind: 'log', message: 'Example output', created_at: '2026-01-01' }],
};

async function openWorkspace(t, hash) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const context = await browser.newContext();
  context.setDefaultTimeout(5000);
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || url.pathname === '/api/events') return route.abort();
    if (url.pathname.startsWith('/api/')) {
      return url.pathname in fixtures ? route.fulfill({ json: fixtures[url.pathname] }) : route.fulfill({ status: 404, json: {} });
    }
    return route.fulfill({ path: path.join('frontend/dist', url.pathname === '/' ? 'index.html' : url.pathname) });
  });
  const page = await context.newPage();
  await page.goto(workspace + hash);
  // The sidebar renders before the workspace response supplies the selected project.
  await page.getByRole('heading', { name: project.name, exact: true }).waitFor();
  return { context, page };
}

async function openInNewTab(context, link, hash, click = { button: 'middle' }) {
  assert.equal(await link.getAttribute('href'), hash);
  const [tab] = await Promise.all([context.waitForEvent('page'), link.click(click)]);
  await tab.waitForURL(workspace + hash);
  return tab;
}

test('workspace links open independent tabs and ticket history preserves the board', async t => {
  const ticketHash = '#/ticket/9?project=2';
  const { context, page } = await openWorkspace(t, '#/board?project=2');
  const sidebar = page.locator('.sidebar');
  for (const [label, view, heading] of [
    ['Board', 'board', project.name],
    ['Runs', 'runs', 'Runs'],
    ['Needs attention', 'decisions', 'Needs attention'],
    ['Projects', 'projects', 'Projects'],
    ['Settings', 'settings/providers', 'Settings'],
  ]) {
    const tab = await openInNewTab(context, sidebar.getByRole('link', { name: label }), `#/${view}?project=2`);
    await tab.getByRole('heading', { name: heading, exact: true }).waitFor();
    await tab.close();
    assert.equal(page.url(), workspace + '#/board?project=2');
  }

  const runsLink = sidebar.getByRole('link', { name: 'Runs' });
  const runs = await openInNewTab(context, runsLink, '#/runs?project=2', { modifiers: ['ControlOrMeta'] });
  await runs.getByRole('heading', { name: 'Runs', exact: true }).waitFor();
  assert.equal(page.url(), workspace + '#/board?project=2');

  // The host browser owns the native menu and decides which modifier opens a tab.
  await runsLink.evaluate(link => {
    window.addEventListener('contextmenu', event => { link.dataset.contextMenuPrevented = event.defaultPrevented; }, { once: true });
  });
  await runsLink.click({ button: 'right' });
  assert.equal(await runsLink.getAttribute('data-context-menu-prevented'), 'false');
  const cmdPrevented = await runsLink.evaluate(link => {
    let prevented;
    window.addEventListener('click', event => {
      prevented = event.defaultPrevented;
      event.preventDefault();
    }, { once: true });
    link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }));
    return prevented;
  });
  assert.equal(cmdPrevented, false);

  await page.getByRole('link', { name: /Linked ticket/ }).click();
  await page.waitForURL(workspace + ticketHash);
  const dialog = page.getByRole('dialog', { name: 'Ticket DF-9' });
  const comment = dialog.getByPlaceholder('Add a comment or answer a question…');
  await comment.fill('Unsaved comment');
  const workLink = dialog.getByRole('link', { name: /#13/ });
  await workLink.click();
  const discardPrompt = page.getByRole('dialog', { name: 'Discard unsaved work?' });
  await discardPrompt.getByRole('button', { name: 'Stay', exact: true }).click();
  assert.equal(page.url(), workspace + ticketHash);
  const workTab = await openInNewTab(context, workLink, '#/runs/13?project=2');
  await workTab.getByText('Example output', { exact: false }).waitFor();
  assert.equal(await comment.inputValue(), 'Unsaved comment');
  await workTab.close();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('dialog', { name: 'Discard unsaved work?' }).getByRole('button', { name: 'Discard', exact: true }).click();
  await page.waitForURL(workspace + '#/board?project=2');
  await runs.getByRole('heading', { name: 'Runs', exact: true }).waitFor();
  await page.goForward();
  await dialog.getByRole('heading', { name: ticket.title, exact: true }).waitFor();
  assert.equal(await comment.inputValue(), '');
});

test('settings tabs, ticket cards and run links open their selected views', async t => {
  const { context, page } = await openWorkspace(t, '#/board?project=2');
  const ticketTab = await openInNewTab(context, page.getByRole('link', { name: /Linked ticket/ }), '#/ticket/9?project=2');
  await ticketTab.getByRole('heading', { name: ticket.title, exact: true }).waitFor();
  const runTab = await openInNewTab(context, ticketTab.getByRole('link', { name: /#13/ }), '#/runs/13?project=2');
  await runTab.getByText('Example output', { exact: false }).waitFor();
  assert.equal(ticketTab.url(), workspace + '#/ticket/9?project=2');
  await ticketTab.getByRole('button', { name: 'Close' }).click();
  await ticketTab.waitForURL(workspace + '#/board?project=2');
  await ticketTab.getByRole('heading', { name: project.name, exact: true }).waitFor();
  await runTab.getByRole('link', { name: /#13/ }).click();
  await runTab.waitForURL(workspace + '#/runs?project=2');
  await runTab.getByRole('heading', { name: 'Live console · Run #13' }).waitFor({ state: 'hidden' });
  const expandedTab = await openInNewTab(context, runTab.getByRole('link', { name: /#13/ }), '#/runs/13?project=2');
  await expandedTab.getByRole('heading', { name: 'Live console · Run #13' }).waitFor();
  assert.equal(runTab.url(), workspace + '#/runs?project=2');
  assert.equal(page.url(), workspace + '#/board?project=2');

  await page.locator('.sidebar').getByRole('link', { name: 'Needs attention' }).click();
  const attentionTab = await openInNewTab(context, page.getByRole('link', { name: /Linked ticket/ }), '#/ticket/9?project=2');
  await attentionTab.getByRole('heading', { name: ticket.title, exact: true }).waitFor();
  await page.locator('.sidebar').getByRole('link', { name: 'Settings' }).click();
  for (const [name, heading] of [
    ['Providers', 'Providers'], ['Agents', 'Worker profiles'], ['Roles', 'Settings'], ['Scheduler', 'Scheduler'],
  ]) {
    const tab = await openInNewTab(context, page.locator('.tabs').getByRole('link', { name, exact: true }), `#/settings/${name.toLowerCase()}?project=2`);
    await tab.getByRole('heading', { name: heading, exact: true }).waitFor();
    assert.equal(await tab.locator('.tabs .active').textContent(), name);
    await tab.close();
    assert.equal(page.url(), workspace + '#/settings/providers?project=2');
  }
});

test('browser back with unsaved ticket work returns to the board after discard', async t => {
  const { page } = await openWorkspace(t, '#/board?project=2');
  await page.getByRole('link', { name: /Linked ticket/ }).click();
  await page.waitForURL(workspace + '#/ticket/9?project=2');
  const dialog = page.getByRole('dialog', { name: 'Ticket DF-9' });
  await dialog.getByPlaceholder('Add a comment or answer a question…').fill('Unsaved comment');

  await page.goBack();
  const discardPrompt = page.getByRole('dialog', { name: 'Discard unsaved work?' });
  await discardPrompt.getByRole('button', { name: 'Stay', exact: true }).click();
  assert.equal(page.url(), workspace + '#/ticket/9?project=2');

  await page.goBack();
  await page.getByRole('dialog', { name: 'Discard unsaved work?' })
    .getByRole('button', { name: 'Discard', exact: true }).click();
  await page.waitForURL(workspace + '#/board?project=2');
  await page.getByRole('heading', { name: project.name, exact: true }).waitFor();
});
