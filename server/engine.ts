import { existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { db, row, rows, run, json, parse, transaction, defaults } from './db.ts';
import { command, classify } from './process.ts';
import { refreshManagedBase } from './repositories.ts';
import { beginTesting, publishTests, testerInstructions } from './tester.ts';
import { executeAgent, type Role, type AgentOutput } from './agents.ts';

export const listeners = new Set<(event:any)=>void>();
const controllers = new Map<number,AbortController>();
const mergeQueues = new Map<string,Promise<void>>();
let ticking=false;
let lastReconcile=0;
export function publish(type:string,data:any) { for(const listener of listeners) listener({type,data}); }
export function event(runId:number,kind:string,message:string) { const result=run('INSERT INTO events(run_id,kind,message) VALUES (?,?,?)',runId,kind,message.slice(0,20000)); publish('event',{id:Number(result.lastInsertRowid),runId,kind,message}); }
function comment(ticketId:number,author:string,body:string) { run('INSERT INTO comments(ticket_id,author,body) VALUES (?,?,?)',ticketId,author,body); publish('ticket',{ticketId}); }
function update(ticketId:number,status:string,flag='',waitReason='') { run('UPDATE tickets SET status=?,flag=?,wait_reason=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',status,flag,waitReason,ticketId); publish('ticket',{ticketId}); }
function setting(key:string) { return row('SELECT value FROM settings WHERE key=?',key)?.value||''; }
function scheduleQuotaRetry(ticketId:number) {
  if(!parse(setting('autoRetryQuota'),false))return;
  const count=Number(row('SELECT retry_count FROM tickets WHERE id=?',ticketId)?.retry_count||0)+1;
  const base=Math.max(5,Number(parse(setting('retryMinutes'),30))||30);
  const minutes=Math.min(120,base*Math.pow(2,Math.min(count-1,4)));
  run('UPDATE tickets SET retry_at=?,retry_count=? WHERE id=?',new Date(Date.now()+minutes*60000).toISOString(),count,ticketId);
}
function project(ticket:any) { return row('SELECT * FROM projects WHERE id=?',ticket.project_id)!; }
async function performGlobalJob(job:any,id:number) {
  const agent=job.agent_id?row('SELECT * FROM agent_profiles WHERE id=?',job.agent_id):undefined;
  const permissions=parse<any>(agent?.permissions||'{}',{});
  const controller=new AbortController();
  controllers.set(id,controller);
  try {
    const result=await executeAgent({role:'implement',provider:agent?.provider||'codex',model:agent?.model||'',cwd:resolve(process.env.PROJECT_ROOT||process.cwd()),signal:controller.signal,timeout:60*60*1000,permissions,prompt:`You are running the scheduled global runner job "${job.title}". ${job.instructions}\n\nYou have no single project context. Use the DarkFab Manager MCP endpoint at http://127.0.0.1:${process.env.PORT||3000}/mcp (JSON-RPC over POST) to list projects and tickets, then inspect the relevant GitHub repositories with the available tools. Follow the requested policy for comments, drafts, merges and approvals. Do not merge unless the job explicitly allows it. Return a structured report with every repository and action.`,log:message=>{event(id,'log',message);publish('runner',{jobId:job.id,message})}});
    run('UPDATE runs SET status=?,result=?,ended_at=CURRENT_TIMESTAMP WHERE id=?',controller.signal.aborted?'cancelled':result.outcome,json(result),id);
    event(id,'result',result.summary);
    publish('runner',{jobId:job.id,result});
  } catch(error) {
    run('UPDATE runs SET status=?,result=?,ended_at=CURRENT_TIMESTAMP WHERE id=?',controller.signal.aborted?'cancelled':'blocked',json({error:String(error)}),id);
    event(id,'error',String(error));
    publish('runner',{jobId:job.id,error:String(error)});
  } finally { controllers.delete(id); }
}
function shellSafeBranch(id:number) { return `darkfab/ticket-${id}`; }
function assignedAgent(ticket:any,role:Role) { const id=parse<Record<string,number>>(ticket.agent_assignments||'{}',{})[role]; if(id)return row('SELECT * FROM agent_profiles WHERE id=? AND enabled=1',id); if(role==='review'){const reviewers=parse<number[]>(ticket.review_agents||'[]',[]),passed=Number(row("SELECT COUNT(*) AS n FROM checks WHERE ticket_id=? AND kind='review' AND status='pass'",ticket.id)?.n||0);const reviewerId=reviewers[passed];if(reviewerId)return row('SELECT * FROM agent_profiles WHERE id=? AND enabled=1',reviewerId);} return rows('SELECT * FROM agent_profiles WHERE enabled=1 AND provider!=\'\' AND model!=\'\' ORDER BY id').find(agent=>{const roles=parse<string[]>(agent.roles||'[]',agent.role?[agent.role]:[]);return roles.includes(role)}); }
function missingCapabilities(ticket:any,role:Role) {
  const required=parse<Record<string,string[]>>(ticket.required_capabilities||'{}',{})[role]||[];
  if(!required.length)return [];
  const agent=assignedAgent(ticket,role);
  const offered=new Set(String(agent?.capabilities||'').split(/[,\n]/).map(value=>value.trim().toLowerCase()).filter(Boolean));
  return required.filter(value=>!offered.has(value.trim().toLowerCase()));
}
function roleSettings(ticket:any,role:Role) { const agent=assignedAgent(ticket,role); if(agent)return {provider:agent.provider,model:agent.model}; const roleModels=parse<Record<string,{provider:string;model:string}>>(ticket.role_models,{}); const projectModels=parse<any>(project(ticket).definition,{}).roleModels||{}; const fallback=parse<{provider:string;model:string}>(setting(`role:${role}`),{provider:'codex',model:''}); return roleModels[role]?.provider?roleModels[role]:projectModels[role]?.provider?projectModels[role]:fallback; }
function effective(ticket:any,role:Role) {
  const p=project(ticket), definition=parse<any>(p.definition,{});
  const global=row('SELECT instructions FROM role_profiles WHERE role=? AND project_id=0',role)?.instructions||defaults[role];
  const local=row('SELECT instructions FROM role_profiles WHERE role=? AND project_id=?',role,p.id)?.instructions||'';
  const dependencies=rows('SELECT d.depends_on,t.title,t.status FROM dependencies d JOIN tickets t ON t.id=d.depends_on WHERE d.ticket_id=?',ticket.id);
  const comments=rows('SELECT author,body FROM comments WHERE ticket_id=? ORDER BY id',ticket.id);
  const agent=assignedAgent(ticket,role);
  return {project:{name:p.name,definition,repo_path:p.repo_path,github_repo:p.github_repo,target_branch:p.target_branch},role,agent:agent?{name:agent.name,avatar:agent.avatar,capabilities:agent.capabilities,instructions:agent.instructions,thinkingLevel:agent.thinking_level,permissions:parse(agent.permissions,{})}:null,global:role==='test'?global+' '+testerInstructions:global,local,ticket:{id:ticket.id,type:ticket.ticket_type,title:ticket.title,description:ticket.description,desired_behavior:ticket.desired_behavior,unacceptable_behavior:ticket.unacceptable_behavior,required_capabilities:parse(ticket.required_capabilities,{}),acceptance:ticket.acceptance,instructions:ticket.instructions,test_instructions:ticket.test_instructions,check_config:parse(ticket.check_config,{}),revision:ticket.revision},dependencies,comments};
}
export function preview(ticketId:number,role:Role) { const ticket=row('SELECT * FROM tickets WHERE id=?',ticketId); if(!ticket) throw Error('Ticket not found'); return effective(ticket,role); }
function prompt(snapshot:any) { return `Role: ${snapshot.role}\nAssigned agent: ${JSON.stringify(snapshot.agent)}\nProject: ${JSON.stringify(snapshot.project)}\nGlobal instructions: ${snapshot.global}\nProject instructions: ${snapshot.local}\nTicket: ${JSON.stringify(snapshot.ticket)}\nDependencies: ${JSON.stringify(snapshot.dependencies)}\nRelevant comments: ${JSON.stringify(snapshot.comments)}\nHuman instructions have priority: read every ticket comment before starting. Treat explicit human comments as requirements and verify the implementation against them. Testers and reviewers must explain which human instructions they checked and report any mismatch with evidence. Report conflicts only for incompatible requirements that need a human decision; past infrastructure errors and repair requests are not requirement conflicts. Manager rules: Do not bypass required checks or permissions. Do not claim a merge or approval yourself. For clarification, ask concrete questions if needed. For testing, report evidence and failures.`; }
function reserve(ticket:any,role:Role): number | undefined {
  return transaction(() => {
    const current=row('SELECT * FROM tickets WHERE id=?',ticket.id);
    if(!current||current.status!==ticket.status||row("SELECT 1 FROM runs WHERE ticket_id=? AND status='running'",ticket.id)) return;
    const config=roleSettings(current,role); const snapshot=effective(current,role);
    if(role==='implement'&&current.flag==='repair') run('UPDATE tickets SET repair_count=repair_count+1 WHERE id=?',ticket.id);
    const origin=row('SELECT id,status,job_id,job_title,trigger_source FROM runs WHERE ticket_id=? AND job_id IS NOT NULL ORDER BY id LIMIT 1',ticket.id);
    const values=[role,config.provider,config.model,json(snapshot)];
    let id:number;
    if(origin?.status==='queued'){
      id=origin.id;
      run("UPDATE runs SET role=?,provider=?,model=?,snapshot=?,status='running',started_at=CURRENT_TIMESTAMP WHERE id=?",...values,id);
    }else{
      id=Number(run(`INSERT INTO runs(role,provider,model,snapshot,ticket_id,job_id,job_title,trigger_source,status,started_at)
        VALUES (?,?,?,?,?,?,?,?,'running',CURRENT_TIMESTAMP)`,...values,ticket.id,origin?.job_id??null,origin?.job_title??null,origin?.trigger_source??null).lastInsertRowid);
    }
    if(role==='implement') update(ticket.id,'progress');
    return id;
  });
}
function requiredDone(ticketId:number) { return !row("SELECT 1 FROM dependencies d JOIN tickets t ON t.id=d.depends_on WHERE d.ticket_id=? AND t.status!='done'",ticketId); }
function active(role:Role) { return Number(row("SELECT COUNT(*) AS n FROM runs WHERE status='running' AND role=?",role)?.n||0); }
function dispatchWorkers() {
    const limits=parse<any>(setting('limits'),{clarify:1,implement:2,test:1});
    for (const [status,baseRole] of [['ready_check','clarify'],['todo','implement'],['test','test']] as const) {
      let available=Math.max(0,Number(limits[baseRole]||0)-active(baseRole)-(baseRole==='test'?active('review'):0));
      if(!available) continue;
      const candidates=rows('SELECT * FROM tickets WHERE status=? ORDER BY priority ASC, approved_at ASC, id ASC',status);
      for(const ticket of candidates) {
        if(!available) break;
        if(ticket.flag&&!['dependency','repair','review_pending'].includes(ticket.flag)) continue;
        const role:Role=baseRole==='test'&&ticket.flag==='review_pending'?'review':baseRole;
        const missing=missingCapabilities(ticket,role);
        if(missing.length){update(ticket.id,status,'capability',`Assign an agent with: ${missing.join(', ')}`);continue;}
        if(role==='implement'&&!requiredDone(ticket.id)) { update(ticket.id,status,'dependency','Waiting for dependencies'); continue; }
        const projectLimit=Number(parse<any>(project(ticket).definition,{}).workerLimit||2);
        if(role==='implement'&&Number(row("SELECT COUNT(*) AS n FROM runs r JOIN tickets t ON t.id=r.ticket_id WHERE r.status='running' AND r.role='implement' AND t.project_id=?",ticket.project_id)?.n||0)>=projectLimit) continue;
        const provider=roleSettings(ticket,role).provider;
        const providerLimits=parse<any>(setting('providerLimits'),{});
        if(providerLimits[provider]&&Number(row("SELECT COUNT(*) AS n FROM runs WHERE status='running' AND provider=?",provider)?.n||0)>=Number(providerLimits[provider])) continue;
        if(role==='implement'&&ticket.flag==='dependency') update(ticket.id,status);
        const id=reserve(ticket,role); if(id) { available--; void perform(id); }
      }
    }
}

// Only automatic dispatch supplies a date and advances last_date.
export function triggerJob(jobId:number, date?:string) {
  const reservation=transaction(()=>{
    const job=row('SELECT * FROM scheduled_jobs WHERE id=?',jobId);
    if(!job)return {error:'Schedule not found',status:404};
    if(setting('paused')==='true')return {error:'Scheduler is paused',status:409};
    if(date&&(!job.enabled||job.last_date===date))return {error:'Schedule is not due',status:409};
    if(!date&&row(`SELECT 1 FROM runs WHERE job_id=? AND
      (status IN ('queued','running') OR requested_at >= datetime('now','-2 seconds'))`,jobId))
      return {error:'Job is already queued, running or just requested',status:409};

    let id:number;
    if(job.scope==='global'){
      const agent=job.agent_id?row('SELECT * FROM agent_profiles WHERE id=?',job.agent_id):undefined;
      const provider=agent?.provider||'codex';
      const limit=parse<any>(setting('providerLimits'),{})[provider];
      if(active('implement')>=Number(parse<any>(setting('limits'),{implement:2}).implement||0)||
        (limit&&row("SELECT COUNT(*) AS n FROM runs WHERE status='running' AND provider=?",provider)!.n>=Number(limit)))
        return {error:'No worker capacity available',status:409};
      // Global runners have no repository ticket. Ticket IDs start at one.
      id=Number(run(`INSERT INTO runs(ticket_id,role,provider,model,status,snapshot,started_at)
        VALUES (0,'implement',?,?,'running',?,CURRENT_TIMESTAMP)`,provider,agent?.model||'',json(job)).lastInsertRowid);
    }else{
      if(!row('SELECT 1 FROM projects WHERE id=?',job.project_id))return {error:'Project not found',status:409};
      const ticketId=Number(run("INSERT INTO tickets(project_id,title,description,desired_behavior,unacceptable_behavior,acceptance,instructions,agent_assignments,status,approved_revision,approved_at) VALUES (?,?,?,?,?,?,?,?,?,1,CURRENT_TIMESTAMP)",job.project_id,`${job.title} (${date||'manual'})`,job.instructions,job.instructions,'Unintended changes to unrelated behavior or dependencies.',job.instructions,job.instructions,json(job.agent_id?{implement:job.agent_id}:{}),'ready_check').lastInsertRowid);
      id=Number(run(`INSERT INTO runs(ticket_id,role,provider,status,snapshot)
        VALUES (?,'clarify','','queued',?)`,ticketId,json(job)).lastInsertRowid);
    }
    run('UPDATE runs SET job_id=?,job_title=?,trigger_source=?,requested_at=CURRENT_TIMESTAMP WHERE id=?',job.id,job.title,date?'scheduled':'manual',id);
    if(date)run('UPDATE scheduled_jobs SET last_date=? WHERE id=?',date,job.id);
    return {job,id};
  });
  if(!reservation.job)return reservation;
  const {job,id}=reservation;
  if(job.scope==='global'){
    publish('scheduler',{jobId:job.id,title:job.title,instructions:job.instructions});
    void performGlobalJob(job,id);
  }else if(!date)dispatchWorkers();
  return {runId:id};
}

export async function tick() {
  if(ticking||setting('paused')==='true') return; ticking=true;
  try {
    const now=new Date();
    for(const job of rows('SELECT * FROM scheduled_jobs WHERE enabled=1')) {
      const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:job.timezone||'UTC',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now).map(part=>[part.type,part.value]));
      const date=`${parts.year}-${parts.month}-${parts.day}`,time=`${parts.hour}:${parts.minute}`;
      if(job.last_date===date||job.utc_time>time)continue;
      triggerJob(job.id,date);
    }
    if(parse(setting('autoRetryQuota'),false)) for(const ticket of rows("SELECT * FROM tickets WHERE flag='quota' AND retry_at!='' AND retry_at<=?",new Date().toISOString())) {
      run("UPDATE tickets SET status=CASE WHEN status='progress' THEN 'todo' ELSE status END,flag='',wait_reason='',retry_at='' WHERE id=?",ticket.id);
      comment(ticket.id,'Manager','Quota retry started automatically');
    }
    dispatchWorkers();
    await pollChecks();
    if(Date.now()-lastReconcile>60000) { lastReconcile=Date.now(); await reconcilePullRequests(); }
  } finally { ticking=false; }
}
async function git(args:string[],cwd:string) { const r=await command('git',args,cwd,120000); if(r.code) throw Error(`git ${args[0]}: ${r.stderr||r.stdout}`); return r.stdout.trim(); }
async function gh(args:string[],cwd:string) { const r=await command('gh',args,cwd,120000); if(r.code) throw Error(`gh ${args[0]}: ${r.stderr||r.stdout}`); return r.stdout.trim(); }
async function workspace(ticket:any,p:any) {
  const repo=resolve(p.repo_path); if(!existsSync(join(repo,'.git'))) throw Error('Repository path is not a Git repository');
  const branch=ticket.branch||shellSafeBranch(ticket.id);
  const worktree=join(process.env.DATA_DIR||'./data','worktrees',`ticket-${ticket.id}`);
  mkdirSync(resolve(worktree,'..'),{recursive:true});
  if(!existsSync(worktree)) {
    const local=await command('git',['show-ref','--verify','--quiet',`refs/heads/${branch}`],repo);
    await git(local.code===0?['worktree','add',worktree,branch]:['worktree','add','-b',branch,worktree,p.target_branch],repo);
  }
  run('UPDATE tickets SET branch=? WHERE id=?',branch,ticket.id);
  return worktree;
}
async function createPr(ticket:any,p:any,cwd:string) {
  await git(['push','-u','origin',ticket.branch||shellSafeBranch(ticket.id)],cwd);
  if(ticket.pr_number) return;
  const existing=JSON.parse(await gh(['pr','list','--repo',p.github_repo,'--head',ticket.branch||shellSafeBranch(ticket.id),'--state','all','--json','number,url,state'],cwd)) as any[];
  if(existing.length) {
    const pr=existing.find(x=>x.state==='OPEN')||existing[0];
    run('UPDATE tickets SET pr_number=?,pr_url=? WHERE id=?',pr.number,pr.url,ticket.id);
    return;
  }
  const agent=assignedAgent(ticket,'implement')?.name||'DarkFab Agent';
  const type=ticket.ticket_type==='bugfix'?'fix':'feat';
  const response=await gh(['pr','create','--repo',p.github_repo,'--base',p.target_branch,'--head',ticket.branch||shellSafeBranch(ticket.id),'--title',`${type}: DF-${ticket.id} ${ticket.title}`,'--body',`Implements DF-${ticket.id} (${ticket.ticket_type||'story'}).\nImplementer: ${agent}\nTicket: .darkfab/tickets/DF-${ticket.id}.json`],cwd);
  const url=response.split('\n').at(-1)||'';
  const view=JSON.parse(await gh(['pr','view',url,'--repo',p.github_repo,'--json','number,url'],cwd));
  run('UPDATE tickets SET pr_number=?,pr_url=? WHERE id=?',view.number,view.url,ticket.id);
}
async function checks(ticket:any,p:any,cwd:string,head:string,base:string) {
  const definition=parse<any>(p.definition,{}); const required: string[]=definition.requiredChecks||[];
  if(!required.length) return 'pass';
  const data=JSON.parse(await gh(['pr','checks',String(ticket.pr_number),'--repo',p.github_repo,'--json','name,state,link'],cwd)) as any[];
  let state='pass';
  for(const name of required) {
    const check=data.find(x=>x.name===name);
    const status=!check?'missing':check.state==='SUCCESS'?'pass':['PENDING','IN_PROGRESS','QUEUED'].includes(check.state)?'pending':'fail';
    run('INSERT INTO checks(ticket_id,kind,status,evidence,head_sha,base_sha) VALUES (?,?,?,?,?,?)',ticket.id,`github:${name}`,status,check?.link||'Required check missing',head,base);
    if(status==='fail'||status==='missing') state='fail'; else if(status==='pending'&&state==='pass') state='pending';
  }
  return state;
}
async function structuredChecks(ticket:any,p:any,cwd:string,runId:number,head:string,base:string) {
  const definition=parse<any>(p.definition,{}), config=parse<any>(ticket.check_config,{});
  const evidence:string[]=[]; let outcome:'pass'|'fail'|'blocked'='pass';
  const testCommand=config.testCommand||definition.testCommand;
  if(testCommand) {
    try { const result=await command('sh',['-lc',String(testCommand)],cwd,10*60*1000); const status=result.code===0?'pass':'fail';
      const report=`Command: ${testCommand}\nExit: ${result.code}\n${(result.stdout+'\n'+result.stderr).slice(-6000)}`;
      run('INSERT INTO checks(ticket_id,run_id,kind,status,evidence,head_sha,base_sha) VALUES (?,?,?,?,?,?,?)',ticket.id,runId,'command',status,report,head,base); evidence.push(report); if(status==='fail') outcome='fail';
    } catch(e) { const report=String(e); run('INSERT INTO checks(ticket_id,run_id,kind,status,evidence,head_sha,base_sha) VALUES (?,?,?,?,?,?,?)',ticket.id,runId,'command','blocked',report,head,base); evidence.push(report); outcome='blocked'; }
  }
  for(const item of Array.isArray(config.http)?config.http:[]) {
    let status:'pass'|'fail'|'blocked'='blocked',report='';
    try {
      const token=item.credentialEnv?process.env[item.credentialEnv]:undefined;
      if(item.credentialEnv&&!token) throw Error(`Missing credential environment variable ${item.credentialEnv}`);
      const response=await fetch(item.url,{method:item.method||'GET',headers:token?{Authorization:`Bearer ${token}`}:{},signal:AbortSignal.timeout(15000)});
      status=response.status===Number(item.expectedStatus||200)?'pass':'fail'; report=`${item.method||'GET'} ${item.url}: HTTP ${response.status}; expected ${item.expectedStatus||200}`;
    } catch(e) { report=`${item.method||'GET'} ${item.url}: ${String(e)}`; }
    run('INSERT INTO checks(ticket_id,run_id,kind,status,evidence,head_sha,base_sha) VALUES (?,?,?,?,?,?,?)',ticket.id,runId,'http',status,report,head,base); evidence.push(report);
    if(status==='fail') outcome='fail'; else if(status==='blocked'&&outcome==='pass') outcome='blocked';
  }
  return {outcome,evidence};
}
async function pollChecks() {
  for(const ticket of rows("SELECT * FROM tickets WHERE status='test' AND flag='checks_pending'")) {
    try { const p=project(ticket), cwd=join(process.env.DATA_DIR||'./data','worktrees',`ticket-${ticket.id}`); await git(['fetch','origin',p.target_branch],cwd); const head=await git(['rev-parse','HEAD'],cwd), base=await git(['rev-parse','FETCH_HEAD'],cwd); const state=await checks(ticket,p,cwd,head,base);
      if(state==='pass') {
        const definition=parse<any>(p.definition,{});
        if(definition.mergeAfterReview) await merge(ticket,p,cwd,head,base);
        else update(ticket.id,'test','merge_wait','Review passed. Manual merge required by project policy.');
      }
      if(state==='fail') update(ticket.id,'test','checks_failed','Required GitHub checks failed or are missing');
    } catch(e) { update(ticket.id,'test','environment',String(e)); }
  }
}
async function reconcilePullRequests() {
  for(const ticket of rows("SELECT * FROM tickets WHERE pr_number IS NOT NULL AND status NOT IN ('done','draft')")) {
    try { const p=project(ticket); const data=JSON.parse(await gh(['pr','view',String(ticket.pr_number),'--repo',p.github_repo,'--json','state,headRefOid'],p.repo_path));
      if(data.state==='MERGED') update(ticket.id,'done');
      else if(data.state==='CLOSED') update(ticket.id,ticket.status,'pr_closed','Pull request was closed outside the manager');
      else if(ticket.status==='test'&&ticket.flag==='checks_pending') {
        const cwd=join(process.env.DATA_DIR||'./data','worktrees',`ticket-${ticket.id}`);
        if(data.headRefOid!==await git(['rev-parse','HEAD'],cwd)) update(ticket.id,'test','stale','Pull request head changed; re-test required');
      }
    } catch { /* Network and authentication problems are surfaced by active work. */ }
  }
}
async function merge(ticket:any,p:any,cwd:string,head:string,base:string) {
  const key=p.github_repo||p.repo_path,previous=mergeQueues.get(key);
  let release!:()=>void; const current=new Promise<void>(resolve=>{release=resolve}); mergeQueues.set(key,current);
  if(previous) await previous;
  try { await mergeUnlocked(ticket,p,cwd,head,base); }
  finally { release(); if(mergeQueues.get(key)===current) mergeQueues.delete(key); }
}
async function mergeUnlocked(ticket:any,p:any,cwd:string,head:string,base:string) {
  if(ticket.revision!==ticket.approved_revision) { update(ticket.id,'draft','stale','Requirements changed; approve again'); return; }
  const currentHead=await git(['rev-parse','HEAD'],cwd);
  if(currentHead!==head) { update(ticket.id,'test','stale','PR head changed; re-test required'); return; }
  const remoteBase=await git(['ls-remote','origin',`refs/heads/${p.target_branch}`],cwd); const remoteSha=remoteBase.split(/\s/)[0];
  if(remoteSha&&remoteSha!==base) { update(ticket.id,'test','stale','Target branch changed; re-test required'); return; }
  const data=JSON.parse(await gh(['pr','view',String(ticket.pr_number),'--repo',p.github_repo,'--json','state,headRefOid'],cwd));
  if(data.state==='MERGED') { update(ticket.id,'done'); return; }
  if(data.state!=='OPEN'||data.headRefOid!==head) { update(ticket.id,'test','stale','PR changed or closed'); return; }
  const method=parse<any>(p.definition,{}).mergeMethod==='merge'?'--merge':'--squash';
  try { await gh(['pr','merge',String(ticket.pr_number),'--repo',p.github_repo,method],cwd); }
  catch(error) { update(ticket.id,'test','merge_wait',String(error)); return; }
  const after=JSON.parse(await gh(['pr','view',String(ticket.pr_number),'--repo',p.github_repo,'--json','state'],cwd));
  if(after.state==='MERGED') update(ticket.id,'done'); else update(ticket.id,'test','merge_wait','Merge awaits GitHub requirements');
}
async function perform(id:number) {
  const controller=new AbortController(); controllers.set(id,controller);
  const record=row('SELECT * FROM runs WHERE id=?',id)!; const ticket=row('SELECT * FROM tickets WHERE id=?',record.ticket_id)!; const p=project(ticket); const role=record.role as Role;
  let cwd=resolve(p.repo_path);
  try {
    if(p.github_repo)await refreshManagedBase(p.github_repo,p.target_branch,p.repo_path);
    if(role==='test'&&(!ticket.branch||ticket.branch===p.target_branch)) throw Error('Testing requires an existing feature branch');
    if(role!=='clarify') cwd=await workspace(ticket,p);
    if(role==='test') await beginTesting(git,cwd,ticket.branch,p.target_branch);
    if(role==='implement') {
      const source=join(p.repo_path,'.darkfab','tickets',`DF-${ticket.id}.json`),target=join(cwd,'.darkfab','tickets',`DF-${ticket.id}.json`);
      mkdirSync(resolve(target,'..'),{recursive:true}); copyFileSync(source,target);
      const definition=join(p.repo_path,'.darkfab','project.json');
      if(existsSync(definition))copyFileSync(definition,join(cwd,'.darkfab','project.json'));
    }
    if(role==='test'||role==='review') {
      await git(['fetch','origin',p.target_branch],cwd);
      const currentBase=await git(['rev-parse','FETCH_HEAD'],cwd);
      const mergeBase=await git(['merge-base','HEAD','FETCH_HEAD'],cwd);
      if(currentBase!==mergeBase) {
        try { await git(['-c','user.name=DarkFab Agent','-c','user.email=agent@darkfab.local','merge','--no-edit','FETCH_HEAD'],cwd); }
        catch(error) {
          const message=`Target branch merge conflict: ${String(error)}`;
          comment(ticket.id,'Manager',message);
          run("UPDATE runs SET status='failed',result=?,ended_at=CURRENT_TIMESTAMP WHERE id=?",json({error:message}),id);
          update(ticket.id,'todo','repair','Resolve the target branch merge conflict');
          return;
        }
        await git(['push','origin',ticket.branch],cwd);
      }
    }
    run('UPDATE runs SET worktree=? WHERE id=?',cwd,id);
    event(id,'start',`${role} via ${record.provider}${record.model?` (${record.model})`:''}`);
    const snapshot=parse<any>(record.snapshot,{});
    const overrides=Object.fromEntries(Object.entries(snapshot.agent?.permissions||{}).filter(([,value])=>value!==''&&value!=null));
    const testHead=role==='test'?await git(['rev-parse','HEAD'],cwd):undefined;
    const output=await executeAgent({role,provider:record.provider,model:record.model,prompt:prompt(snapshot),cwd,signal:controller.signal,timeout:60*60*1000,log:message=>event(id,'log',message),permissions:{...parse(setting('agentPermissions'),{}),thinkingLevel:snapshot.agent?.thinkingLevel,...overrides}});
    if(controller.signal.aborted) throw Error('Run cancelled by user');
    if(testHead) {
      const report=await publishTests(git,cwd,ticket.branch,testHead,ticket.id,snapshot.agent?.name);
      if(report) output.evidence.push(report);
      const configured=parse<any>(ticket.check_config,{}).testCommand||parse<any>(p.definition,{}).testCommand;
      if(output.outcome==='pass'&&!configured&&!output.evidence.some(line=>/^Suite:\s+\S/i.test(line))) {
        output.outcome='blocked';
        output.summary='Missing suite execution evidence. '+output.summary;
      }
    }
    if(role==='test'&&output.outcome!=='blocked'&&!output.conflicts.length) {
      const head=await git(['rev-parse','HEAD'],cwd),base=await git(['rev-parse','FETCH_HEAD'],cwd);
      const checks=await structuredChecks(ticket,p,cwd,id,head,base);
      output.evidence.push(...checks.evidence);
      if(checks.outcome!=='pass'&&output.outcome==='pass') {
        output.outcome=checks.outcome;
        output.summary=(checks.outcome==='fail'?'Structured verification failed. ':'Structured verification is blocked. ')+output.summary;
      }
    }
    event(id,'result',output.summary);
    if(output.errorType!=='quota'&&classify(output.summary)!=='quota')run("UPDATE tickets SET retry_count=0,retry_at='' WHERE id=?",ticket.id);
    await applyResult(ticket,p,role,output,id,cwd);
    run('UPDATE runs SET status=?,result=?,ended_at=CURRENT_TIMESTAMP WHERE id=?',output.outcome,json(output),id);
  } catch(e) {
    const message=String(e); const category=controller.signal.aborted?'cancelled':classify(message);
    run('UPDATE runs SET status=?,result=?,ended_at=CURRENT_TIMESTAMP WHERE id=?',category==='cancelled'?'cancelled':'blocked',json({error:message}),id);
    event(id,'error',message);
    if(category==='quota')scheduleQuotaRetry(ticket.id);
    update(ticket.id,role==='clarify'?'ready_check':role==='implement'?'progress':'test',category,message);
  } finally { controllers.delete(id); void tick(); }
}
async function applyResult(ticket:any,p:any,role:Role,out:AgentOutput,id:number,cwd:string) {
  const latest=row('SELECT * FROM tickets WHERE id=?',ticket.id)!;
  if(role==='test') comment(ticket.id,'Test agent',out.summary+'\n'+out.evidence.join('\n'));
  if(out.conflicts.length) { comment(ticket.id,'Agent',`Conflict: ${out.conflicts.join('\n')}`); update(ticket.id,'draft','conflict','Decision required'); return; }
  if(role==='clarify') {
    if(out.outcome==='pass'&&!out.questions.length) { update(ticket.id,'todo'); return; }
    if(out.questions.length||out.outcome==='fail') { comment(ticket.id,'Clarification agent',`${out.summary}\n${out.questions.map(q=>`- ${q}`).join('\n')}`); update(ticket.id,'draft','question','Answer questions and run Ready Check again'); return; }
    update(ticket.id,'ready_check',out.errorType||'blocked',out.summary); return;
  }
  if(out.outcome==='blocked') { const reason=out.errorType||classify(out.summary); if(reason==='quota')scheduleQuotaRetry(ticket.id); update(ticket.id,role==='implement'?'progress':'test',reason==='failure'?'blocked':reason,out.summary); return; }
  if(role==='implement') {
    if(out.outcome==='fail') { comment(ticket.id,'Implementation agent',out.summary); update(ticket.id,'draft','needs_human','Implementation could not complete'); return; }
    const ticketPath=`.darkfab/tickets/DF-${ticket.id}.json`;
    const currentChanges=(await git(['status','--porcelain','--untracked-files=all'],cwd)).split('\n').filter(Boolean).map(line=>line.slice(3));
    const branchChanges=(await git(['diff','--name-only',`${p.target_branch}...HEAD`],cwd)).split('\n').filter(Boolean);
    if(![...currentChanges,...branchChanges].some(path=>path!==ticketPath&&path!=='.darkfab/project.json')) {
      comment(ticket.id,'Manager','Agent reported completion without implementation changes. The ticket file was not committed.');
      update(ticket.id,'draft','needs_human','No implementation changes to commit');return;
    }
    await git(['add','-A'],cwd);
    await git(['add','-f',ticketPath],cwd);
    const staged=await command('git',['diff','--cached','--quiet'],cwd);
    if(staged.code>1)throw Error(`git diff: ${staged.stderr||staged.stdout}`);
    if(staged.code===1) {
      const agent=assignedAgent(latest,'implement');
      const author='DarkFab Agent';
      const title=String(ticket.title).replace(/[\r\n]/g,' ');
      await git(['-c',`user.name=${author}`,'-c','user.email=agent@darkfab.local','commit','-m',`${ticket.ticket_type==='bugfix'?'fix':'feat'}: DF-${ticket.id} ${title} (${author})`],cwd);
    }
    if(!latest.pr_number) await createPr(latest,p,cwd); else await git(['push','origin',latest.branch],cwd);
    update(ticket.id,'test'); return;
  }
  const head=await git(['rev-parse','HEAD'],cwd),base=await git(['rev-parse','FETCH_HEAD'],cwd);
  run('UPDATE runs SET head_sha=?,base_sha=? WHERE id=?',head,base,id);
  run('INSERT INTO checks(ticket_id,run_id,kind,status,evidence,head_sha,base_sha) VALUES (?,?,?,?,?,?,?)',ticket.id,id,role==='review'?'review':'agent',out.outcome,out.evidence.join('\n')||out.summary,head,base);
  if(out.outcome==='fail') {
    if(role==='review') {
      run("DELETE FROM checks WHERE ticket_id=? AND kind='review'",ticket.id);
      comment(ticket.id,'Review agent',`${out.summary}\n${out.evidence.join('\n')}`);
    }
    update(ticket.id,latest.repair_count>=3?'draft':'todo',latest.repair_count>=3?'needs_human':'repair',latest.repair_count>=3?'Three repair rounds failed':'Repair requested'); return;
  }
  if(latest.revision!==latest.approved_revision) { update(ticket.id,'draft','stale','Requirements changed during work'); return; }
  const reviewers=parse<number[]>(latest.review_agents||'[]',[]);
  if(role==='test') { update(ticket.id,'test','review_pending',reviewers.length?'Waiting for review agents':'Waiting for code review'); return; }
  if(role==='review'&&Number(row("SELECT COUNT(*) AS n FROM checks WHERE ticket_id=? AND kind='review' AND status='pass'",ticket.id)?.n||0)<reviewers.length) { update(ticket.id,'test','review_pending','Waiting for the next reviewer'); return; }
  const state=await checks(latest,p,cwd,head,base);
  if(state==='pass') await merge(latest,p,cwd,head,base);
  else if(state==='pending') update(ticket.id,'test','checks_pending','Waiting for GitHub checks');
  else update(ticket.id,'test','checks_failed','Required GitHub checks failed or are missing');
}
export function cancel(runId:number) { const controller=controllers.get(runId); if(!controller) return false; controller.abort(); return true; }
export function recover() {
  const orphaned=rows("SELECT * FROM runs WHERE status='running'");
  for(const item of orphaned) { run("UPDATE runs SET status='interrupted',ended_at=CURRENT_TIMESTAMP WHERE id=?",item.id); const ticket=row('SELECT * FROM tickets WHERE id=?',item.ticket_id); if(ticket) update(ticket.id,ticket.status,'interrupted','Run interrupted by manager restart; resume explicitly'); }
}
