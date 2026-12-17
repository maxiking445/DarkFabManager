import { parseRoute } from '../../lib/navigation.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RunList } from './RunList.tsx';
import { RunBadge } from './RunResult.tsx';
import { mergeEvents } from '../../lib/events.ts';

const runs = [3,2,1].map(id => ({
  id, ticket_id: 17, role: 'test', provider: 'local', model: 'test', status: 'running' as const
}));
const event = (id: number) => ({id, created_at: 'now', kind: 'log', message: 'output ' + id});

test('one inline console follows the expanded row and can switch or collapse', () => {
  let selected: typeof runs[number] | null = null;
  const props = () => ({
    runs, selected, events: selected ? [event(selected.id)] : [], placeholder: '',
    projectId: 8,
    cancel: () => {}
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
    projectId: 8, cancel: () => {}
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
      {...runs[0],ticket_id:0,job_title:'Report',trigger_source:'manual' as const},
      {...runs[1],job_title:'Inspect',trigger_source:'scheduled' as const}
    ],
    selected:null,events:[],placeholder:'',projectId:8,cancel:()=>{}
  }));
  assert.match(html,/Global · Manual · Report/);
  assert.match(html,/DF-17 · Scheduled · Inspect/);
  assert.doesNotMatch(html,/DF-0/);
});

const finished=[
  {...runs[0],id:6,status:'complete' as const,verdict:'test_failed' as const,result:{summary:'2 assertions failed',evidence:['expected 1, got 2']}},
  {...runs[0],id:5,role:'review',status:'complete' as const,verdict:'review_rejected' as const,result:{summary:'Unsafe query'}},
  {...runs[0],id:4,status:'failed' as const,verdict:null,result:{error:'process crashed'}}
];
const list=(extra: object)=>renderToStaticMarkup(createElement(RunList,{runs:finished,selected:null,events:[],placeholder:'',projectId:8,cancel:()=>{},...extra}));

test('badges separate negative verdicts from execution failures and show their findings',()=>{
  const html=list({});
  assert.match(html,/badge test-failed.*Test failed.*badge review-rejected.*Review rejected.*badge failed.*Failed/);
  assert.match(list({selected:finished[0]}),/2 assertions failed.*expected 1, got 2/);
  assert.match(list({selected:finished[2]}),/process crashed/);
  assert.match(renderToStaticMarkup(createElement(RunBadge,{run:{status:'complete',verdict:'pass'}})),/badge complete.*Complete/);
});

test('execution state and verdict filters combine',()=>{
  const ids=(status: string,verdict: string)=>[...list({filter:{status,verdict}}).matchAll(/#(\d) · DF/g)].map(match=>Number(match[1]));
  assert.deepEqual(ids('complete',''),[6,5]);
  assert.deepEqual(ids('','review_rejected'),[5]);
  assert.deepEqual(ids('failed',''),[4]);
  assert.deepEqual(ids('failed','test_failed'),[]);
});
