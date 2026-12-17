import { parseRoute } from '../../lib/navigation.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RunList } from './RunList.tsx';
import { mergeEvents } from '../../lib/events.ts';

const runs = [3,2,1].map(id => ({
  id, ticket_id: 17, role: 'test', provider: 'local', model: 'test', status: 'running'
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
      {...runs[0],ticket_id:0,job_title:'Report',trigger_source:'manual'},
      {...runs[1],job_title:'Inspect',trigger_source:'scheduled'}
    ],
    selected:null,events:[],placeholder:'',projectId:8,cancel:()=>{}
  }));
  assert.match(html,/Global · Manual · Report/);
  assert.match(html,/DF-17 · Scheduler · Inspect/);
  assert.doesNotMatch(html,/DF-0/);
});

import { runError, runStatusLabel } from './RunList.tsx';

test('failed runs show a red Failed badge, error summary and details', () => {
  const failed = { ...runs[0], status: 'fail', result: { outcome: 'fail', summary: 'Tests broke', evidence: ['HTTP 500 POST /api/x'], diagnostics: 'exit code: 1' } };
  const html = renderToStaticMarkup(createElement(RunList, { runs: [failed], selected: failed, events: [], placeholder: '', projectId: 8, cancel: () => {} }));
  assert.equal(runStatusLabel('fail'), 'failed');
  assert.match(html, /class="badge failed">.*?\sfailed<\/span>/);
  assert.match(html, /Error summary<\/strong> <span>Tests broke/);
  assert.match(html, /HTTP 500 POST \/api\/x\nexit code: 1/);
});
test('failed run without detail says so; blocked keeps its label and shows its error', () => {
  assert.match(runError({ ...runs[0], status: 'failed', result: {} })!.summary, /No detailed error/);
  const blocked = { ...runs[0], status: 'blocked', result: { error: 'Error: boom' } };
  assert.equal(runStatusLabel('blocked'), 'blocked');
  assert.equal(runError(blocked)!.summary, 'Error: boom');
  assert.equal(runError({ ...runs[0], status: 'blocked', result: {} }), null);
  assert.equal(runError({ ...runs[0], status: 'pass', result: {} }), null);
});
test('cancelled and interrupted runs keep their labels and show errors when present', () => {
  for (const status of ['cancelled', 'interrupted']) {
    const run = { ...runs[0], status, result: { error: 'Error: stopped early' } };
    const html = renderToStaticMarkup(createElement(RunList, { runs: [run], selected: run, events: [], placeholder: '', projectId: 8, cancel: () => {} }));
    assert.match(html, new RegExp(`class="badge ${status}">.*?\\s${status}</span>`));
    assert.match(html, /Error summary<\/strong> <span>Error: stopped early/);
  }
});

test('run details link to the scheduled job; ticket workflow runs have no job link', () => {
  const job = { ...runs[0], job_id: 4, job_title: 'Inspect', trigger_source: 'manual' as const, requested_at: '2026-01-02 10:00:00' };
  const render = (run: typeof job | typeof runs[number]) => renderToStaticMarkup(createElement(RunList, { runs: [run], selected: run, events: [], placeholder: '', projectId: 8, cancel: () => {} }));
  assert.match(render(job), /Scheduled job: <a href="#\/settings\/scheduler\?project=8&amp;job=4">Inspect<\/a>/);
  assert.match(render(job), /Requested /);
  assert.doesNotMatch(render(runs[0]), /Scheduled job/);
  assert.equal(runSource(job), 'manual');
  assert.equal(runSource(runs[0]), 'workflow');
  assert.deepEqual(parseRoute('#/settings/scheduler?project=8&job=4'), { view: 'settings', projectId: 8, selected: 0, selectedRun: 0, tab: 'scheduler', job: 4, invalid: false });
  assert.equal(parseRoute('#/runs?job=4').invalid, true);
});

import { runSource } from './RunList.tsx';
