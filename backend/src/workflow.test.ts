import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

test('approved ticket moves through isolated worktree, PR, verification and confirmed merge',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'darkfab-flow-')),bin=join(dir,'bin'),repo=join(dir,'repo'),remote=join(dir,'remote.git');
  mkdirSync(bin); mkdirSync(repo);
  const oldPath=process.env.PATH;
  process.env.DATA_DIR=join(dir,'data'); process.env.FAKE_GH_STATE=join(dir,'github.json'); process.env.PATH=`${bin}:${oldPath}`;
  const git=(args:string[],cwd=dir)=>execFileSync('git',args,{cwd,stdio:'pipe'}).toString().trim();
  git(['init','--bare',remote]); git(['init','-b','main'],repo); git(['config','user.name','Test'],repo); git(['config','user.email','test@example.invalid'],repo);
  writeFileSync(join(repo,'README.md'),'Test repository\n'); git(['add','.'],repo); git(['commit','-m','Initial'],repo); git(['remote','add','origin',remote],repo); git(['push','-u','origin','main'],repo);
  writeFileSync(join(bin,'codex'),`#!/usr/bin/env node
let input='';process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{const role=(input.match(/Role: (\\w+)/)||[])[1];if(role==='implement')require('fs').writeFileSync('feature.txt','implemented\\n');const result={outcome:'pass',summary:role+' passed',evidence:['simulated '+role],questions:[],conflicts:[]};process.stdout.write(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}})+'\\n')});
`);
  writeFileSync(join(bin,'gh'),`#!/usr/bin/env node
const fs=require('fs'),cp=require('child_process'),path=process.env.FAKE_GH_STATE,args=process.argv.slice(2);let state=fs.existsSync(path)?JSON.parse(fs.readFileSync(path,'utf8')):null;const save=()=>fs.writeFileSync(path,JSON.stringify(state));const head=()=>cp.execFileSync('git',['rev-parse','HEAD']).toString().trim();
if(args[0]==='pr'&&args[1]==='list')console.log(JSON.stringify(state?[state]:[]));
else if(args[0]==='pr'&&args[1]==='create'){state={number:1,body:args[args.indexOf('--body')+1],url:'https://github.invalid/owner/repo/pull/1',state:'OPEN'};save();console.log(state.url)}
else if(args[0]==='pr'&&args[1]==='view')console.log(JSON.stringify({...state,headRefOid:head()}));
else if(args[0]==='pr'&&args[1]==='merge'){Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,500);state.state='MERGED';save();console.log('merged')}
else if(args[0]==='api'&&args[1]==='--method'){state.history=state.history||[{createdAt:'1000',diff:state.body}];state.body=JSON.parse(fs.readFileSync(0,'utf8')).body;state.history.unshift({createdAt:String(1000+state.history.length),diff:state.body});save()}
else if(args[0]==='api'&&args[1]==='graphql')console.log(JSON.stringify({data:{repository:{pullRequest:{userContentEdits:{nodes:state.history||[]},closingIssuesReferences:{nodes:[]}}}}}));
else {console.error('Unsupported fake gh command',args.join(' '));process.exit(1)}
`);
  chmodSync(join(bin,'codex'),0o755); chmodSync(join(bin,'gh'),0o755);
  const {db,row,rows,run,json,parse}=await import('./db.ts');
  const {tick}=await import('./engine/index.ts');
  const {assigneeView,assignManually}=await import('./engine/assignees.ts');
  let pulse:ReturnType<typeof setInterval>|undefined;
  try {
    const project=Number(run('INSERT INTO projects(name,repo_path,github_repo,target_branch,definition) VALUES (?,?,?,?,?)','Demo',repo,'owner/repo','main','{}').lastInsertRowid);
    const reviewers = ['Second reviewer', 'Final reviewer', 'Replacement reviewer'].map(name =>
      Number(run(`INSERT INTO agent_profiles(name,role,roles,provider,model)
        VALUES (?,'review','["review"]','codex','m')`,name).lastInsertRowid));
    const ticket=Number(run("INSERT INTO tickets(project_id,title,description,acceptance,status,approved_revision,approved_at,review_agents) VALUES (?,?,?,?,?,?,CURRENT_TIMESTAMP,?)",project,'Build feature','Create feature.txt','File exists','ready_check',1,json([4,...reviewers.slice(0,2)])).lastInsertRowid);
    const current=()=>row('SELECT * FROM tickets WHERE id=?',ticket)!;
    assert.equal(assignManually(current(), { kind: 'agent', agent_id: reviewers[2], role: 'review' }), undefined);
    await tick();
    pulse=setInterval(()=>{void tick()},10);
    const deadline=Date.now()+15000;
    while(Date.now()<deadline) { const state=row('SELECT status,flag,wait_reason FROM tickets WHERE id=?',ticket)!; if(state.status==='done') break; if(state.flag&&!['repair','review_pending'].includes(state.flag)) throw Error(`Workflow stopped: ${JSON.stringify(state)}`); await new Promise(resolve=>setTimeout(resolve,100)); }
    assert.equal(row('SELECT status FROM tickets WHERE id=?',ticket)?.status,'done');
    const runs=rows('SELECT role,snapshot FROM runs WHERE ticket_id=? ORDER BY id',ticket);
    assert.deepEqual(runs.map(x=>[x.role,parse<any>(x.snapshot,{}).agent.id]),[
      ['clarify',1], ['implement',2], ['test',3], ['review',reviewers[2]], ['review',reviewers[0]], ['review',reviewers[1]]
    ]);
    assert.equal(assigneeView(current()).assignee.agent_id,reviewers[1]);
    const activity=rows('SELECT description FROM assignment_activity WHERE ticket_id=? ORDER BY id',ticket).map(entry=>entry.description);
    assert.ok(activity.some(description=>description.endsWith('to Final reviewer (review)')));
    assert.equal(readFileSync(join(dir,'data','worktrees',`ticket-${ticket}`,'feature.txt'),'utf8'),'implemented\n');
    const worktree=join(dir,'data','worktrees',`ticket-${ticket}`);
    assert.equal(JSON.parse(git(['show',`HEAD:.darkfab/tickets/DF-${ticket}.json`],worktree)).title,'Build feature');
    assert.match(git(['log','-1','--format=%s'],worktree),/^feat: DF-1 Build feature \(DarkFab Agent\)$/);
    assert.equal(git(['log','-1','--format=%an <%ae>'],worktree),'DarkFab Agent <agent@darkfab.local>');
    const pr=JSON.parse(readFileSync(process.env.FAKE_GH_STATE!,'utf8'));
    assert.equal(pr.state,'MERGED');
    assert.match(pr.body,/## DF-1: Build feature/);
    assert.match(pr.body,/> implement passed/);
    assert.match(pr.body,/Test agent, run \d+ \(commit \w{7}\): \*\*passed\*\* — test passed/);
    assert.doesNotMatch(pr.body,/\*\*pending\*\*/);
  } finally { if(pulse)clearInterval(pulse); db.close(); process.env.PATH=oldPath; rmSync(dir,{recursive:true,force:true}); }
});
