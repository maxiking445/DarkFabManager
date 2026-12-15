import { parseRoute } from '../src/navigation.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RunList, mergeEvents } from '../src/RunList.tsx';

const runs = [3,2,1].map(id => ({
  id, ticket_id: 17, role: 'test', provider: 'local', model: 'test', status: 'running'
}));
const event = (id: number) => ({id, created_at: 'now', kind: 'log', message: 'output ' + id});

test('one inline console follows the expanded row and can switch or collapse', () => {
  let selected: typeof runs[number] | null = null;
  const props = () => ({
    runs, selected, events: selected ? [event(selected.id)] : [], placeholder: '',
    projectId: 8,
    cancel: () => {}, badge: (status: string) => status
  });
  const render = () => renderToStaticMarkup(createElement(RunList, props()));
  function click(index: number) {
    const row = RunList(props()).props.children[index].props.children[0];
    const link = row.props.children[0];
    assert.equal(link.type, 'a');
    assert.equal(link.props.onClick, undefined);
    const route = parseRoute(link.props.href);
    assert.equal(route.view, 'runs');
    assert.equal(route.projectId, 8);
    selected = runs.find(run => run.id === route.selectedRun) ?? null;
  }
  assert.doesNotMatch(render(), /live-console/);
  click(0);
  assert.match(render(), /Cancel<\/button><\/div><div class="panel"><h2>Live console · Run #3.*output 3.*#2 · DF/);
  click(1);
  const html = render();
  assert.equal(html.match(/live-console/g)?.length, 1);
  assert.match(html, /#2 · DF.*Live console · Run #2.*output 2.*#1 · DF/);
  assert.doesNotMatch(html, /output 3/);
  click(1);
  assert.doesNotMatch(render(), /live-console/);
});

test('direct entry expands the requested run', () => {
  const html = renderToStaticMarkup(createElement(RunList, {
    runs, selected: runs[2], events: [], placeholder: 'Loading',
    projectId: 8, cancel: () => {}, badge: () => null
  }));
  assert.match(html, /aria-expanded="true".*#1 · DF.*Live console · Run #1.*Loading/);
});

test('history and live output overlap without losing or repeating events', () => {
  const merged = mergeEvents([event(1),event(2)], [event(2),event(4)]);
  assert.deepEqual(merged, [event(1),event(2),event(4)]);
  assert.deepEqual(mergeEvents(merged, [event(4)]), merged);
});

test('job history distinguishes manual and scheduled runs, including global jobs',()=>{
  const html=renderToStaticMarkup(createElement(RunList,{
    runs:[
      {...runs[0],ticket_id:0,job_title:'Report',trigger_source:'manual'},
      {...runs[1],job_title:'Inspect',trigger_source:'scheduled'}
    ],
    selected:null,events:[],placeholder:'',projectId:8,cancel:()=>{},badge:s=>s
  }));
  assert.match(html,/Global · Manual · Report/);
  assert.match(html,/DF-17 · Scheduled · Inspect/);
  assert.doesNotMatch(html,/DF-0/);
});
