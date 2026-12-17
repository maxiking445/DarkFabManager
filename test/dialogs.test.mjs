import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test, before, after } from 'node:test';
import { chromium } from 'playwright';
import { preview } from 'vite';

const project = { id: 1, name: 'Sample project', target_branch: 'main', definition: {} };
const ticket = { id: 1, project_id: 1, title: 'Sample ticket', status: 'draft', revision: 1, ticket_type: 'feature' };
const state = {
  projects: [project],
  tickets: [ticket, { ...ticket, id: 2, title: 'Second ticket', needs_attention: true }],
  agents: [{ id: 1, name: 'Sample agent', roles: ['implement'], provider: 'codex', model: 'GPT-6.2 Astra' }],
  roleCatalog: [{ key: 'implement', name: 'Implement' }],
  roles: [{ role: 'implement', project_id: 0, instructions: 'Existing role prompt' }],
  jobs: [{ id: 1, title: 'Sample job', scope: 'global', utc_time: '03:00', timezone: 'UTC', enabled: 1 }],
  runs: [],
  settings: {},
  profile: { name: 'Browser User', avatar: '' },
};

let browser;
let server;
let url;

before(async () => {
  browser = await chromium.launch();
  server = await preview({ root: 'frontend', preview: { host: '127.0.0.1', port: 0, proxy: {} } });
  url = `http://127.0.0.1:${server.httpServer.address().port}`;
});

after(async () => {
  await browser?.close();
  if (server) {
    const closed = once(server.httpServer, 'close');
    server.httpServer.close();
    await closed;
  }
});

const editors = [
  { title: 'New ticket', opener: '+ New ticket', field: 'Title' },
  { title: 'Ticket DF-1', opener: /Sample ticket/, openerRole: 'link', placeholder: /Add a comment/ },
  { title: 'Ticket DF-2', menu: 'Notifications (1)', opener: /Second ticket/, openerRole: 'link', placeholder: /Add a comment/ },
  { title: 'Edit DF-1', card: 'Sample ticket', opener: 'Edit', field: 'Title' },
  { title: 'New project', section: 'Projects', opener: '+ New project', field: 'Project name' },
  { title: 'Edit project', section: 'Projects', opener: 'Edit', field: 'Project name' },
  { title: 'New project', empty: true, opener: '+ New project', field: 'Project name' },
  { title: 'New agent', tab: 'Agents', opener: 'Create agent', field: 'Name' },
  { title: 'Edit agent', tab: 'Agents', opener: /Sample agent/, field: 'Name' },
  { title: 'New role', tab: 'Roles', opener: 'Create role', field: 'Role name' },
  { title: 'Implement', tab: 'Roles', opener: /Implement/, field: 'Role prompt' },
  { title: 'New scheduled job', tab: 'Scheduler', opener: '+ New job', field: 'Title' },
  { title: 'Edit job', tab: 'Scheduler', opener: 'Edit', field: 'Title' },
  { title: 'Move DF-1', drag: true, field: 'Comment (optional)' },
  { title: 'Move 2 tickets', drag: true, selected: true, field: 'Comment (optional)' },
  { title: 'Move selected to', selected: true, opener: 'Move selected to…' },
  { title: 'Move DF-1 to', contextMenu: true },
  { title: 'Delete ticket', card: 'Sample ticket', opener: 'Delete' },
  { title: 'Edit profile', menu: 'Profile menu', opener: 'Edit profile', field: 'Name' },
  { title: 'Set up your profile', menu: 'Profile menu', opener: 'Set up your profile', field: 'Name', setup: true },
];

for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 667 }]) {
  for (const editor of editors) {
    const name = editor.empty ? 'New project from empty board' : editor.title;
    test(`${name} at ${viewport.width}px`, async t => {
      const touch = viewport.width < 600;
      const page = await browser.newPage({ viewport, hasTouch: touch });
      t.after(() => page.close());
      page.setDefaultTimeout(5000);
      const writes = [];
      const prompts = [];
      page.on('dialog', prompt => {
        prompts.push(prompt.type());
        void prompt.dismiss();
      });
      await page.route(/\/api\//, route => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (request.method() !== 'GET') writes.push(path);
        if (path === '/api/events') return route.abort();
        if (path === '/api/queue') return route.fulfill({ json: [] });
        if (path === '/api/state') return route.fulfill({ json: {
          ...state,
          projects: editor.empty ? [] : state.projects,
          profile: editor.setup ? null : state.profile,
        } });
        if (path === '/api/mcp/status') return route.fulfill({ json: {
          internal: { codex: { configured: false, message: '' }, claude: { configured: false, message: '' } },
          docker: false,
        } });
        if (path === '/api/tickets/1' || path === '/api/tickets/2') {
          return route.fulfill({ json: state.tickets.find(item => path.endsWith('/' + item.id)) });
        }
        return route.fulfill({ json: {} });
      });
      await page.route('https://fonts.googleapis.com/**', route => route.abort());
      const hash = editor.tab ? `#/settings/${editor.tab.toLowerCase()}?project=1` : editor.section ? '#/projects?project=1' : '';
      await page.goto(url + '/' + hash);

      const byName = (role, name) => page.getByRole(role, { name, exact: typeof name === 'string' });
      const ticketLink = byName('link', /Sample ticket/);
      if (editor.selected) {
        await page.getByRole('checkbox', { name: /Select DF-1/ }).check({ force: true });
        await page.getByRole('checkbox', { name: /Select DF-2/ }).check({ force: true });
      }

      const menu = editor.menu && byName('button', editor.menu);
      const opener = editor.opener && (menu
        ? page.locator(editor.openerRole === 'link' ? '#notifications-menu' : '#profile-menu')
          .getByRole(editor.openerRole || 'button', { name: editor.opener })
        : byName(editor.openerRole || 'button', editor.opener));
      const open = async () => {
        if (editor.card) {
          const details = page.getByRole('dialog', { name: 'Ticket DF-1' });
          if (!await details.isVisible()) await ticketLink.press('Enter');
          await details.getByRole('button', { name: editor.opener, exact: true }).press('Enter');
          return;
        }
        if (opener) {
          if (menu) await menu.press('Enter');
          await opener.press('Enter');
          return;
        }
        if (editor.contextMenu) {
          await ticketLink.click({ button: 'right' });
          return;
        }

        const destination = page.locator('.column').filter({ has: page.getByText('Ready Check', { exact: true }) });
        if (touch) {
          // Deliver the HTML drag events directly because the columns scroll horizontally on mobile.
          const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
          await ticketLink.dispatchEvent('dragstart', { dataTransfer });
          await destination.dispatchEvent('drop', { dataTransfer });
          await dataTransfer.dispose();
        } else {
          await ticketLink.dragTo(destination);
        }
      };
      const dialog = page.getByRole('dialog', { name: editor.title, exact: true });
      const close = dialog.getByRole('button', { name: 'Close', exact: true });
      const field = editor.placeholder ? dialog.getByPlaceholder(editor.placeholder)
        : editor.field && dialog.getByRole('textbox', { name: editor.field, exact: true });
      if (!editor.setup) await open();
      await dialog.waitFor();
      const originalValue = field && await field.inputValue();

      assert.equal(await page.getByRole('dialog').count(), editor.title === 'Delete ticket' ? 2 : 1); // delete confirmation opens over the ticket details
      assert.equal(await close.count(), 1);
      assert.equal(await dialog.getByRole('button', { name: 'Cancel' }).count(), 1);
      assert.equal(await close.locator('svg[data-icon="xmark"]').count(), 1);
      assert.equal(await close.evaluate(element => element === document.activeElement), true);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      assert.deepEqual(await close.evaluate(element => {
        const heading = element.parentElement.getBoundingClientRect();
        const title = element.previousElementSibling.getBoundingClientRect();
        const button = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          focused: element === document.activeElement,
          ring: element.matches(':focus-visible') && style.outlineStyle === 'solid' && style.outlineWidth === '2px',
          topGap: button.top - heading.top,
          rightGap: heading.right - button.right,
          overlapsTitle: button.left < title.right,
        };
      }), { focused: true, ring: true, topGap: 16, rightGap: touch ? 14 : 20, overlapsTitle: false });
      const relativePosition = () => close.evaluate(element => {
        const panel = element.closest('dialog').getBoundingClientRect();
        const button = element.getBoundingClientRect();
        return [button.top - panel.top, panel.right - button.right];
      });
      const position = await relativePosition();
      await dialog.locator('.dialog-body').evaluate(element => { element.scrollTop = element.scrollHeight; });
      assert.deepEqual(await relativePosition(), position, 'Close stays in place when the dialog body scrolls');

      const dismissals = {
        Escape: () => page.keyboard.press('Escape'),
        Close: () => touch ? close.tap() : close.click(),
        Cancel: () => dialog.getByRole('button', { name: 'Cancel' }).click(),
        Backdrop: () => touch ? page.touchscreen.tap(2, 2) : page.mouse.click(2, 2),
      };
      for (const [label, dismiss] of Object.entries(dismissals)) {
        if (field) await field.fill(`Unsaved after ${label}`);
        await dismiss();
        await dialog.waitFor({ state: 'detached' });
        const focusTarget = editor.empty ? null : editor.title === 'Edit DF-1' || editor.contextMenu || editor.drag ? ticketLink : menu || opener;
        if (focusTarget) assert.equal(await focusTarget.evaluate(element => element === document.activeElement), true, `${label} restores focus`);
        await open();
        await dialog.waitFor();
        if (field) assert.equal(await field.inputValue(), originalValue, `${label} discards the draft`);
      }
      assert.deepEqual(writes, []);
      assert.deepEqual(prompts, []);
    });
  }
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 320, height: 568 }]) {
  test(`Deleting a ticket requires explicit keyboard confirmation at ${viewport.width}px`, async t => {
    const page = await browser.newPage({ viewport });
    t.after(() => page.close());
    page.setDefaultTimeout(5000);
    const title = 'A long ticket title ' + 'unbroken'.repeat(20);
    const item = { ...ticket, title };
    const writes = [];
    const prompts = [];
    page.on('dialog', prompt => {
      prompts.push(prompt.type());
      void prompt.dismiss();
    });
    await page.route(/\/api\//, route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() !== 'GET') writes.push(`${request.method()} ${path}`);
      if (path === '/api/events') return route.abort();
      if (path === '/api/queue') return route.fulfill({ json: [] });
      if (path === '/api/state') return route.fulfill({ json: { ...state, tickets: [item] } });
      if (path === '/api/tickets/1') return route.fulfill({ json: item });
      return route.fulfill({ json: {} });
    });
    await page.route('https://fonts.googleapis.com/**', route => route.abort());
    await page.goto(url);
    await page.getByRole('link', { name: /A long ticket title/ }).press('Enter');
    await page.getByRole('dialog', { name: 'Ticket DF-1' }).getByRole('button', { name: 'Delete', exact: true }).press('Enter');

    const dialog = page.getByRole('dialog', { name: 'Delete ticket' });
    await dialog.getByText(`DF-1: ${title}`).waitFor();
    await dialog.getByText(/permanently deletes/).waitFor();
    assert.equal(await dialog.evaluate(element => {
      const panel = element.getBoundingClientRect();
      return panel.left >= 0 && panel.right <= window.innerWidth && element.scrollWidth <= element.clientWidth;
    }), true, 'fits the screen');
    assert.deepEqual(writes, []);

    const confirm = dialog.getByRole('button', { name: 'Delete', exact: true });
    for (let i = 0; i < 5 && !await confirm.evaluate(element => element === document.activeElement); i++) {
      await page.keyboard.press('Tab');
    }
    const deleted = page.waitForRequest(request => request.method() === 'DELETE');
    await page.keyboard.press('Enter');
    await deleted;
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual(writes, ['DELETE /api/tickets/1']);
    assert.deepEqual(prompts, []);
  });
}
