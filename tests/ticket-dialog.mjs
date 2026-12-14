import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

test('ticket details preserve the board and attention list', async t => {
  const server = await createServer({server:{host:'127.0.0.1',port:0}});
  await server.listen();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:375,height:660}});
  page.setDefaultTimeout(4000);
  const tickets = Array.from({length:20},(_,i)=>({
    id:i+1, project_id:1, title:'Example '+i, status:'done', flag:'blocked',
    description:'Long text '.repeat(400), priority:2, ticket_type:'feature'
  }));
  await page.route('https://**', route=>route.abort());
  await page.route('**/api/**', route=>{
    const request=route.request();
    const path=new URL(request.url()).pathname;
    if(path==='/api/events')return route.fulfill({status:204});
    const ticket=tickets.find(row=>path==='/api/tickets/'+row.id);
    if(request.method()==='PUT')Object.assign(ticket,request.postDataJSON());
    return route.fulfill({json:path==='/api/state'
      ? {projects:[{id:1,name:'Demo'}],tickets,agents:[],roles:[],jobs:[],runs:[],settings:{}}
      : ticket||{}});
  });
  await page.goto(server.resolvedUrls.local[0]);
  const dialog=page.getByRole('dialog');
  const close=dialog.getByRole('button',{name:'Close ticket'});
  const position=()=>page.evaluate(()=>[scrollY,document.querySelector('.board')?.scrollLeft]);
  for(const selector of ['.ticket-card','.action-row']){
    if(selector==='.action-row')await page.locator('.sidebar button').nth(2).click();
    const trigger=page.locator(selector).nth(12);
    await page.evaluate(()=>document.fonts.ready);
    await trigger.evaluate(el=>el.scrollIntoView({block:"center"}));
    const before=await position();
    await trigger.click();
    assert.deepEqual(await position(),before);
    await dialog.getByText('Discussion').waitFor();
    assert.ok(await close.evaluate(el=>el===document.activeElement));
    assert.ok(await dialog.evaluate(el=>el.scrollHeight>el.clientHeight&&el.scrollWidth===el.clientWidth));
    await dialog.getByText('Edit',{exact:true}).click();
    const field=dialog.getByLabel('Title',{exact:true});
    await field.fill('Changed '+selector);
    for(const action of [()=>page.keyboard.press('Escape'),()=>close.click(),()=>page.mouse.click(1,1)]){
      const prompt=page.waitForEvent('dialog');
      const pending=action();
      await (await prompt).dismiss();
      await pending;
      assert.equal(await field.inputValue(),'Changed '+selector);
    }
    await dialog.getByText('Save ticket').click();
    await dialog.getByRole('heading',{name:'Changed '+selector}).waitFor();
    if(selector==='.ticket-card')await close.click();
    else await page.mouse.click(1,1);
    await dialog.waitFor({state:'detached'});
    assert.ok(await trigger.evaluate(el=>el===document.activeElement));
    assert.deepEqual(await position(),before);
    await trigger.click();
    assert.deepEqual(await position(),before);
    await dialog.getByPlaceholder(/Add a comment/).fill('pending');
    page.once('dialog',prompt=>prompt.accept());
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
  }
});
