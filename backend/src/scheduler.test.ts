import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('Run now preserves schedules, respects limits and shares automatic dispatch',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'darkfab-scheduler-'));
  process.env.DATA_DIR=dir;
  process.env.PROJECT_ROOT=dir;
  process.env.NODE_ENV='test';
  const {app}=await import('./index.ts');
  const {run,row,rows}=await import('./db.ts');
  const {tick}=await import('./engine/index.ts');
  t.after(async()=>{await app.close();rmSync(dir,{recursive:true,force:true});});
  const start=(id:number)=>app.inject({method:'POST',url:`/api/jobs/${id}/run`});
  run("INSERT INTO projects(name,repo_path) VALUES ('Example',?)",dir);
  run("UPDATE settings SET value=? WHERE key='limits'",JSON.stringify({clarify:0,implement:1,test:1}));
  for(const enabled of [0,1]){
    run("INSERT INTO scheduled_jobs(project_id,agent_id,title,instructions,utc_time,enabled,last_date) VALUES (1,2,'Check','Inspect files','00:00',?,'2020-01-01')",enabled);
  }
  const jobs=()=>rows('SELECT * FROM scheduled_jobs ORDER BY id');
  const before=jobs();
  assert.equal((await start(999)).statusCode,404);
  run("UPDATE settings SET value='true' WHERE key='paused'");
  assert.equal((await start(1)).statusCode,409);
  run("UPDATE settings SET value='false' WHERE key='paused'");
  for(const id of [1,2]){
    assert.equal((await start(id)).statusCode,202);
    assert.equal((await start(id)).statusCode,409);
  }
  assert.deepEqual(jobs(),before);
  const state=(await app.inject('/api/state')).json();
  assert.equal(state.runs.length,2);
  assert.equal(state.tickets.length,2);
  for(const r of state.runs){
    assert.equal(r.status,'queued');
    assert.equal(r.trigger_source,'manual');
    const ticket=state.tickets.find((item:any)=>item.id===r.ticket_id);
    assert.equal(ticket.status,'ready_check');
    assert.equal(ticket.instructions,'Inspect files');
    assert.equal(ticket.agent_assignments.implement,2);
  }
  await tick();
  await tick();
  assert.deepEqual(jobs()[0],before[0]);
  assert.notEqual(jobs()[1].last_date,before[1].last_date);
  assert.deepEqual(rows("SELECT job_id FROM runs WHERE trigger_source='scheduled'").map(r=>r.job_id),[2]);

  run("UPDATE agent_profiles SET provider='ollama',model='test-model' WHERE id=2");
  run("INSERT INTO scheduled_jobs(scope,agent_id,title,instructions,utc_time,enabled) VALUES ('global',2,'Report','Inspect all','00:00',0)");
  let prompt='';
  t.mock.method(globalThis,'fetch',async (_url:string,options:any)=>{
    prompt=JSON.parse(options.body).messages[1].content;
    return Response.json({message:{content:JSON.stringify({outcome:'pass',summary:'Done',evidence:[],questions:[],conflicts:[]})}});
  });
  const disabledGlobal=jobs()[2];
  run("UPDATE settings SET value=? WHERE key='limits'",JSON.stringify({clarify:0,implement:0,test:1}));
  const result=await start(3);
  assert.equal(result.statusCode,202);
  const waiting=row('SELECT * FROM runs WHERE job_id=3')!;
  assert.deepEqual([waiting.status,waiting.started_at,waiting.job_title,waiting.trigger_source],['queued',null,'Report','manual']);
  assert.ok(waiting.requested_at);
  assert.equal((await start(3)).statusCode,409);
  await tick();
  assert.equal(row('SELECT status FROM runs WHERE id=?',waiting.id)!.status,'queued');
  const entry=(await app.inject('/api/queue')).json().find((item:any)=>item.run_id===waiting.id);
  assert.deepEqual([entry.job_id,entry.reason],[3,'No implement worker slots configured']);
  assert.deepEqual(jobs()[2],disabledGlobal);
  run("UPDATE settings SET value=? WHERE key='limits'",JSON.stringify({clarify:0,implement:1,test:1}));
  await tick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(prompt,/Inspect all/);
  const globalRun=row('SELECT * FROM runs WHERE id=?',result.json().runId)!;
  assert.equal(rows('SELECT * FROM runs WHERE job_id=3').length,1);
  assert.equal(globalRun.status,'pass');
  assert.deepEqual(jobs()[2],disabledGlobal);
  assert.equal(globalRun.model,'test-model');
  assert.equal(globalRun.trigger_source,'manual');
  assert.equal((await start(3)).statusCode,409);

  run("UPDATE agent_profiles SET provider='ollama',model='test-model' WHERE role='clarify'");
  run("UPDATE settings SET value=? WHERE key='limits'",JSON.stringify({clarify:1,implement:0,test:0}));
  const queued=row('SELECT * FROM runs WHERE job_id=1')!;
  await tick();
  await new Promise(resolve=>setImmediate(resolve));
  const promoted=row('SELECT * FROM runs WHERE id=?',queued.id)!;
  assert.equal(promoted.status,'pass');
  assert.equal(promoted.role,'clarify');
  assert.equal(promoted.trigger_source,'manual');
  assert.equal(promoted.ticket_id,queued.ticket_id);
  assert.equal(rows('SELECT * FROM runs WHERE job_id=1').length,1);

  // Later stages of the job's ticket are ticket workflow runs that still link to the job.
  run("UPDATE agent_profiles SET provider='ollama',model='test-model' WHERE id=2");
  run("UPDATE settings SET value=? WHERE key='limits'",JSON.stringify({clarify:0,implement:1,test:0}));
  run("UPDATE tickets SET status='todo',flag='',wait_reason='' WHERE id=?",queued.ticket_id);
  await tick();
  const stages=rows('SELECT * FROM runs WHERE job_id=1 ORDER BY id');
  assert.deepEqual(stages.map(r=>[r.role,r.trigger_source,r.job_title]),[['clarify','manual','Check'],['implement',null,'Check']]);
  const history=async(source:string)=>(await app.inject(`/api/runs?source=${source}`)).json().runs.map((r:any)=>r.id);
  assert.ok((await history('workflow')).includes(stages[1].id));
  assert.ok(!(await history('manual')).includes(stages[1].id));
  for(let i=0;i<200&&row("SELECT 1 FROM runs WHERE status='running'");i++) await new Promise(resolve=>setTimeout(resolve,10));
});
