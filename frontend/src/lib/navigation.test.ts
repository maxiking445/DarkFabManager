import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRoute, routeHash, sameDestination} from './navigation.ts';

test('workspace views have distinct reloadable URLs with project context',()=>{
  const views=['board','runs','decisions','projects','settings'] as const;
  const hashes=views.map(view=>routeHash(view,3));
  assert.equal(new Set(hashes).size,views.length);
  views.forEach((view,index)=>assert.deepEqual(parseRoute(hashes[index]),{
    view,projectId:3,selected:0,selectedRun:0,
    ...(view === 'settings' ? {tab:'providers'} : {}), invalid:false
  }));
});

test('settings tabs are reloadable destinations for ordinary anchor links',()=>{
  for (const tab of ['providers','tools','agents','roles','scheduler'] as const) {
    const url=routeHash('settings',3,tab);
    assert.equal(url,`#/settings/${tab}?project=3`);
    assert.deepEqual(parseRoute(url),{view:'settings',projectId:3,selected:0,selectedRun:0,tab,invalid:false});
  }
});

test('direct links and history entries restore only the selected entity',()=>{
  const ticket=routeHash('ticket',7,19);
  assert.equal(ticket,'#/ticket/19?project=7');
  assert.equal(parseRoute('#/ticket/19').selected,19);
  const runs=routeHash('runs',7,31);
  assert.deepEqual([ticket,runs,ticket,runs].map(hash=>{
    const route=parseRoute(hash);
    return [route.selected,route.selectedRun];
  }),[[19,0],[0,31],[19,0],[0,31]]);
});

test('empty route defaults to board and malformed links are flagged',()=>{
  assert.equal(parseRoute('').invalid,false);
  for(const hash of ['#/unknown','#/ticket','#/ticket/0','#/ticket/-1','#/ticket/1x',
    '#/ticket/9007199254740992','#/board/5','#/runs?project=x']){
    assert.deepEqual(parseRoute(hash),{view:'board',selected:0,selectedRun:0,projectId:0,invalid:true});
  }
});

test('short links retain loaded ticket details and inline run consoles',()=>{
  assert.equal(sameDestination('#/ticket/19?project=7','#/ticket/19',7),true);
  assert.equal(sameDestination('#/runs/31?project=7','#/runs/31',7),true);
  assert.equal(sameDestination('#/ticket/19','#/ticket/20',7),false);
  assert.equal(sameDestination('#/runs/31','#/runs',7),false);
});

test('normalizing the fallback board preserves a new draft until navigation away',()=>{
  assert.equal(sameDestination('#/unknown','#/board?project=7',7),true);
  assert.equal(sameDestination('#/board?project=7','#/board?project=8',7),false);
  assert.equal(sameDestination('#/board?project=8','#/board',7),false);
  assert.equal(sameDestination('#/board?project=7','#/runs?project=7',7),false);
});
