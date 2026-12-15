import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

test('ticket details preserve the board and attention list', async t => {
  const server = await createServer({root:'frontend',server:{host:'127.0.0.1',port:0}});
  await server.listen();
  t.after(() => server.close());
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:375,height:660}});
  page.setDefaultTimeout(4000);
  const tickets = Array.from({length:20},(_,i)=>({
    id:i+1, project_id:1, title:'Example '+i, status:'done', flag:'blocked',
    description:'Long text '.repeat(400), ticket_type:'feature'
  }));
  tickets.splice(13,0,{...tickets[0],id:21,project_id:2,title:'Ticket from another project'});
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
      ? {projects:[{id:1,name:'Demo'},{id:2,name:'Other project'}],tickets,agents:[],roles:[],jobs:[],runs:[],settings:{}}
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
