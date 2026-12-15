import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const workspaceProfile = { name: 'Taylor Chen', avatar: '' };

test('ticket details preserve the board and attention list', async t => {
  const server = await createServer({root:'frontend',server:{host:'127.0.0.1',port:0}});
  await server.listen();
  t.after(() => server.close());
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:375,height:660}});
  page.setDefaultTimeout(4000);
  const tickets = Array.from({length:20},(_,i)=>({
    id:i+1, project_id:1, title:'Example '+i, status:'done',
    description:'Long text '.repeat(400), ticket_type:'feature'
  }));
  tickets.splice(13,0,{...tickets[0],id:21,project_id:2,title:'Ticket from another project',
    status:'draft',flag:'blocked',needs_attention:true});
  let rejectSave = true;
  await page.route('https://**', route=>route.abort());
  await page.route('**/api/**', route=>{
    const request=route.request();
    const path=new URL(request.url()).pathname;
    if(path==='/api/events')return route.fulfill({status:204});
    const ticket=tickets.find(row=>path==='/api/tickets/'+row.id);
    if(request.method()==='PUT'){
      if(rejectSave){
        rejectSave=false;
        return route.fulfill({status:400,json:{error:'Save rejected'}});
      }
      const payload=request.postDataJSON();
      assert.equal(Object.hasOwn(payload,'priority'),false);
      Object.assign(ticket,payload);
    }
    return route.fulfill({json:path==='/api/state'
      ? {projects:[{id:1,name:'Demo'},{id:2,name:'Other project'}],tickets,agents:[],roles:[],jobs:[],runs:[],settings:{},profile:workspaceProfile}
      : ticket||{}});
  });
  await page.goto(server.resolvedUrls.local[0]+'#/board?project=1');
  const dialog=page.getByRole('dialog');
  const close=dialog.getByRole('button',{name:'Close ticket'});
  const position=()=>page.evaluate(()=>[scrollY,document.querySelector('.board')?.scrollLeft]);
  await page.getByRole('button',{name:'+ New ticket'}).click();
  const createForm=page.locator('.ticket-editor');
  await createForm.getByLabel('Title',{exact:true}).waitFor();
  assert.equal(await createForm.getByLabel('Priority',{exact:true}).count(),0);
  await createForm.getByRole('button',{name:'Cancel'}).click();
  for(const selector of ['.ticket-card','.action-row']){
    const board=selector==='.ticket-card';
    const view=board?'board':'decisions';
    if(!board)await page.locator('.sidebar a[href^="#/decisions"]').click();
    const trigger=board?page.locator(selector).nth(12):page.locator(selector+'[data-ticket-id="21"]');
    await trigger.waitFor();
    if(board)assert.equal(await trigger.getByText(/^P(?:[1-4]|undefined)$/).count(),0);
    await page.evaluate(()=>document.fonts.ready);
    await trigger.evaluate(el=>el.scrollIntoView({block:"center"}));
    const before=await position();
    await trigger.click();
    assert.ok(await trigger.evaluate(el=>el.isConnected));
    assert.equal(await page.locator('.head-actions select').inputValue(),'1');
    assert.deepEqual(await position(),before);
    await dialog.getByText('Discussion').waitFor();
    assert.equal(await dialog.getByText(/Priority/).count(),0);
    assert.ok(await close.evaluate(el=>el===document.activeElement));
    assert.ok(await dialog.evaluate(el=>el.scrollHeight>el.clientHeight&&el.scrollWidth===el.clientWidth));
    await page.keyboard.press('Tab');
    assert.ok(await dialog.evaluate(el=>el.contains(document.activeElement)));
    await dialog.getByText('Edit',{exact:true}).click();
    const field=dialog.getByLabel('Title',{exact:true});
    assert.equal(await dialog.getByLabel('Priority',{exact:true}).count(),0);
    assert.ok(await field.evaluate(el=>el===document.activeElement));
    await field.fill('Changed '+selector);
    for(const action of [()=>page.keyboard.press('Escape'),()=>close.click(),()=>page.mouse.click(1,1)]){
      const prompt=page.waitForEvent('dialog');
      const pending=action();
      await (await prompt).dismiss();
      await pending;
      assert.equal(await field.inputValue(),'Changed '+selector);
    }
    await dialog.getByText('Save ticket').click();
    if(board){
      await dialog.getByRole('alert').getByText(/Save rejected/).waitFor();
      assert.equal(await field.inputValue(),'Changed '+selector);
      await dialog.getByText('Save ticket').click();
    }
    await dialog.getByRole('heading',{name:'Changed '+selector}).waitFor();
    if(board)await close.click();
    else await page.mouse.click(1,1);
    await dialog.waitFor({state:'detached'});
    assert.ok(await trigger.evaluate(el=>el===document.activeElement));
    assert.deepEqual(await position(),before);
    await page.waitForURL('**/#/'+view+'?project=1');
    await trigger.click();
    assert.deepEqual(await position(),before);
    const comment=dialog.getByPlaceholder(/Add a comment/);
    await comment.fill('pending');
    const confirmation=page.waitForEvent('dialog');
    const back=page.goBack();
    await (await confirmation).dismiss();
    await back;
    assert.equal(await comment.inputValue(),'pending');
    page.once('dialog',prompt=>prompt.accept());
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
    await page.goForward();
    await dialog.getByRole('heading',{name:'Changed '+selector}).waitFor();
    assert.equal(await comment.inputValue(),'');
    await close.click();
    await dialog.waitFor({state:'detached'});
  }
});

test('creating a ticket opens its deep link and shows success while the board refresh is pending', async t => {
  const server = await createServer({ root: 'frontend', server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  t.after(() => server.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);

  const boardHash = '#/board?project=2';
  const ticketHash = '#/ticket/37?project=2';
  const title = 'Newly created ticket';
  const projects = [{ id: 1, name: 'Default project' }, { id: 2, name: 'Ticket project' }];
  const { promise: boardRefresh, resolve: releaseBoardRefresh } = Promise.withResolvers();
  const { promise: createResponse, resolve: releaseCreateResponse } = Promise.withResolvers();
  let ticket;
  let attempts = 0;
  let rejectCreate = false;

  await page.route('https://**', route => route.abort());
  await page.route('**/api/**', async route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/events') return route.fulfill({ status: 204 });
    if (pathname === '/api/tickets' && request.method() === 'POST') {
      attempts++;
      if (rejectCreate) return route.fulfill({ status: 400, json: { error: 'Creation rejected' } });
      ticket = { ...request.postDataJSON(), id: 37, status: 'draft', revision: 1 };
      await createResponse;
      return route.fulfill({ status: 201, json: { id: ticket.id } });
    }
    if (pathname === '/api/tickets/37' && ticket) return route.fulfill({ json: ticket });
    if (pathname === '/api/state') {
      if (ticket) await boardRefresh;
      return route.fulfill({ json: { projects, tickets: ticket ? [ticket] : [], agents: [], roles: [], jobs: [], runs: [], settings: {}, profile: workspaceProfile } });
    }
    return route.fulfill({ status: 404, json: { error: 'Not found' } });
  });

  const workspace = server.resolvedUrls.local[0];
  const openEditor = () => page.getByRole('button', { name: '+ New ticket', exact: true }).click();
  const editor = page.locator('.ticket-editor');
  const titleField = editor.getByRole('textbox', { name: 'Title', exact: true });
  const save = editor.getByRole('button', { name: 'Create draft' });
  const dialog = page.getByRole('dialog', { name: 'Ticket DF-37' });
  const heading = dialog.getByRole('heading', { name: title, exact: true });
  const success = dialog.getByRole('status').getByText('Ticket saved', { exact: true });

  try {
    await page.goto(workspace + boardHash);
    await openEditor();
    await titleField.fill(title);
    await editor.getByRole('textbox', { name: 'Desired behavior' }).fill('Open the created ticket.');
    await editor.getByRole('textbox', { name: 'Unacceptable behavior' }).fill('Require another click.');
    await save.click();
    assert.ok(await save.isDisabled(), 'Create draft is disabled while its POST is pending');
    await save.evaluate(button => button.click());
    releaseCreateResponse();

    await page.waitForURL(workspace + ticketHash);
    await editor.waitFor({ state: 'detached' });
    await success.waitFor();
    await heading.waitFor();
    await dialog.getByRole('button', { name: 'Edit', exact: true }).click();
    assert.equal(await dialog.getByRole('textbox', { name: 'Title', exact: true }).inputValue(), title);
    assert.equal(attempts, 1);
  } finally {
    releaseCreateResponse();
    releaseBoardRefresh();
  }

  await page.reload();
  await heading.waitFor();
  assert.equal(page.url(), workspace + ticketHash);
  await dialog.getByRole('button', { name: 'Close ticket' }).click();
  await page.waitForURL(workspace + boardHash);
  await dialog.waitFor({ state: 'detached' });

  rejectCreate = true;
  await openEditor();
  await titleField.fill('Rejected ticket');
  await save.click();
  await editor.getByRole('alert').getByText('Creation rejected').waitFor();
  assert.equal(await titleField.inputValue(), 'Rejected ticket');
  assert.ok(await save.isEnabled());
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(page.url(), workspace + boardHash);
  assert.equal(attempts, 2);
});

test('profile, ticket assignees and attention notifications share the board and ticket dialog', async t => {
  const server = await createServer({ root: 'frontend', server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  t.after(() => server.close());
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 660 } });
  page.setDefaultTimeout(5000);

  const agent = { id: 2, name: 'Kara', avatar: 'raven', roles: ['implement'], provider: 'codex', model: 'test-model' };
  const agentAssignee = { kind: 'agent', agent_id: agent.id, role: 'implement' };
  const ticket = {
    id: 1, project_id: 1, title: 'Needs an answer', status: 'progress', flag: 'question',
    needs_attention: true, assignee: { kind: 'human', agent_id: null, role: 'implement' },
    comments: [{ id: 1, author: 'User', body: 'Existing comment' }, { id: 2, author: 'Kara (implement)', body: 'Which branch?' }]
  };
  const unassigned = { id: 2, project_id: 1, title: 'Role-only ticket', status: 'todo',
    assignee: { kind: 'unassigned', agent_id: null, role: 'implement' } };
  let profile = null;

  await page.route('https://**', route => route.abort());
  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/events') return route.fulfill({ status: 204 });
    if (path === '/api/profile' && request.method() === 'PUT') {
      profile = request.postDataJSON();
      return route.fulfill({ json: profile });
    }
    if (path === '/api/state') return route.fulfill({ json: {
      projects: [{ id: 1, name: 'Demo' }], tickets: [ticket, unassigned],
      agents: [agent], roles: [], jobs: [], runs: [], settings: {}, profile
    } });
    if (path === '/api/tickets/1/resume' && request.method() === 'POST') {
      Object.assign(ticket, { status: 'todo', flag: '', needs_attention: false, assignee: agentAssignee });
      return route.fulfill({ json: { ok: true } });
    }
    if (path === '/api/tickets/1') return route.fulfill({ json: ticket });
    return route.fulfill({ status: 404, json: { error: 'Not found' } });
  });

  await page.goto(server.resolvedUrls.local[0] + '#/board?project=1');
  const setup = page.getByRole('dialog', { name: 'Set up your profile' });
  await setup.getByLabel('Name', { exact: true }).fill('Taylor Chen');
  await setup.getByRole('button', { name: 'Save profile' }).click();
  const profileMenu = page.getByRole('button', { name: 'Profile menu' });
  await profileMenu.getByText('TC', { exact: true }).waitFor();

  const filter = page.getByRole('combobox', { name: 'Filter by assignee' });
  const humanCard = page.getByRole('link', { name: /Needs an answer/ });
  const roleCard = page.getByRole('link', { name: /Role-only ticket/ });
  await filter.selectOption({ label: 'Unassigned' });
  await roleCard.getByRole('img', { name: 'Unassigned · Implement agent' }).waitFor();
  assert.equal(await humanCard.count(), 0);
  await filter.selectOption({ label: 'Assigned to me' });
  await humanCard.getByRole('img', { name: 'Taylor Chen' }).waitFor();
  assert.equal(await roleCard.count(), 0);

  await profileMenu.click();
  await page.getByRole('button', { name: 'Edit profile' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit profile' });
  await edit.getByLabel('Name', { exact: true }).fill('Taylor Lane');
  await edit.getByLabel('Profile picture (optional)').setInputFiles({
    name: 'pixel.gif', mimeType: 'image/gif',
    buffer: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
  });
  await edit.getByRole('button', { name: 'Save profile' }).click();
  await humanCard.getByRole('img', { name: 'Taylor Lane' }).locator('img').waitFor();
  assert.match(profile.avatar, /^data:image\/webp;base64,/);

  await page.getByRole('button', { name: 'Notifications (1)' }).click();
  const notification = page.getByRole('link', { name: 'DF-1 · Needs an answer' });
  assert.equal(await notification.getAttribute('href'), '#/ticket/1?project=1');
  await notification.click();
  const details = page.getByRole('dialog', { name: 'Ticket DF-1' });
  await details.locator('.ticket-assignee').getByText('Taylor Lane', { exact: true }).waitFor();
  await details.locator('.comment-author').getByText('Taylor Lane', { exact: true }).waitFor();
  await details.locator('.comment-author img').waitFor();
  await details.getByText('Kara (implement)', { exact: true }).waitFor();
  await details.getByRole('button', { name: 'Retry / resume' }).click();
  await details.locator('.ticket-assignee').getByText('Kara', { exact: true }).waitFor();
  await details.getByRole('button', { name: 'Close ticket' }).click();
  await page.getByRole('button', { name: 'Notifications (0)' }).waitFor();
  await humanCard.waitFor({ state: 'detached' });
  await filter.selectOption({ label: agent.name });
  await humanCard.getByRole('img', { name: 'Kara · Implement' }).waitFor();
  await page.reload();
  await profileMenu.locator('img').waitFor();
  assert.equal(await setup.count(), 0);
});
