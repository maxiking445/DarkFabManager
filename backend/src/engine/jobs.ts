import { resolve } from 'node:path';
import { row, run, json, parse, transaction } from '../db.ts';
import { executeAgent } from '../agents.ts';
import { active, dispatchWorkers } from './dispatch.ts';
import { event, publish, setting } from './events.ts';
import { controllers } from './run-control.ts';
import { syncAssignee } from './assignees.ts';
import { redact, describeError, failureReport } from '../redact.ts';
import { nextRun } from './cron-jobs.ts';
import { classify } from '../process.ts';
import { clearCooldown, deferTrial, pauseAgent, pauseMark, pauseReason, providerSucceeded } from './cooldown.ts';
import { providerDisabled } from './providers.ts';

async function performGlobalJob(job:any,id:number) {
  const agent=job.agent_id?row('SELECT * FROM agent_profiles WHERE id=?',job.agent_id):undefined;
  const permissions=parse<any>(agent?.permissions||'{}',{});
  const controller=new AbortController();
  controllers.set(id,controller);
  const request=redact(`global job "${job.title}" via ${agent?.provider||'codex'}${agent?.model?` (${agent.model})`:''}`);
  const provider=agent?.provider||'codex', model=agent?.model||'';
  const mark=pauseMark();
  try {
    const result=await executeAgent({role:'implement',provider:agent?.provider||'codex',model:agent?.model||'',cwd:resolve(process.env.PROJECT_ROOT||process.cwd()),signal:controller.signal,timeout:60*60*1000,permissions,prompt:`You are running the scheduled global runner job "${job.title}". ${job.instructions}\n\nYou have no single project context. Use the DarkFab Manager MCP endpoint at http://127.0.0.1:${process.env.PORT||3000}/mcp (JSON-RPC over POST) to list projects and tickets, then inspect the relevant GitHub repositories with the available tools. Follow the requested policy for comments, drafts, merges and approvals. Do not merge unless the job explicitly allows it. Return a structured report with every repository and action.`,log:message=>{event(id,'log',message);publish('runner',{jobId:job.id,message})}});
    run('UPDATE runs SET status=?,result=?,ended_at=CURRENT_TIMESTAMP WHERE id=?',controller.signal.aborted?'cancelled':result.outcome,json(result.outcome==='pass'?result:{...result,request}),id);
    event(id,'result',result.summary);
    if(!controller.signal.aborted) {
      if(providerSucceeded(result)) clearCooldown(provider,model,mark);
      else if(result.errorType==='quota'||classify(result.summary)==='quota') pauseAgent(provider,model,result.summary);
      else deferTrial(provider,model,mark);
    }
    if(result.outcome!=='pass') event(id,'error',failureReport(request,result));
    publish('runner',{jobId:job.id,result});
  } catch(error) {
    const message=redact(describeError(error));
    if(!controller.signal.aborted) {
      if(classify(message)==='quota') pauseAgent(provider,model,message);
      else deferTrial(provider,model,mark);
    }
    run('UPDATE runs SET status=?,result=?,ended_at=CURRENT_TIMESTAMP WHERE id=?',controller.signal.aborted?'cancelled':'blocked',json({error:message,request}),id);
    event(id,'error',failureReport(request,{summary:message}));
    publish('runner',{jobId:job.id,error:message});
  } finally { controllers.delete(id); }
}
// Only automatic dispatch supplies the due occurrence: a local date for daily jobs, which advances
// last_date, or the next_run instant for cron jobs, which advances next_run.
export function triggerJob(jobId:number, date?:string) {
  const reservation=transaction(()=>{
    const job=row('SELECT * FROM scheduled_jobs WHERE id=?',jobId);
    if(!job)return {error:'Schedule not found',status:404};
    if(setting('paused')==='true')return {error:'Scheduler is paused',status:409};
    if(date&&(!job.enabled||(job.cron?job.next_run!==date:job.last_date===date)))return {error:'Schedule is not due',status:409};
    if(!date&&row(`SELECT 1 FROM runs WHERE job_id=? AND
      (status IN ('queued','running') OR requested_at >= datetime('now','-2 seconds'))`,jobId))
      return {error:'Job is already queued, running or just requested',status:409};

    let id:number;
    // Run history is persisted and shown in the Runs view; the schedule itself keeps what the user entered.
    const title=redact(job.title), instructions=redact(job.instructions);
    const snapshot=json({...job,title,instructions});
    const label=date&&job.cron?new Intl.DateTimeFormat('sv-SE',{timeZone:job.timezone||'UTC',dateStyle:'short',timeStyle:'short'}).format(new Date(date)):date||'manual';
    if(job.scope==='global'){
      const agent=job.agent_id?row('SELECT * FROM agent_profiles WHERE id=?',job.agent_id):undefined;
      const provider=agent?.provider||'codex';
      const limit=parse<any>(setting('providerLimits'),{})[provider];
      if(providerDisabled(provider))return {error:`Provider ${provider} is disabled`,status:409};
      const pause=pauseReason(provider,agent?.model||'');
      if(pause)return {error:`Provider ${provider} is paused: ${pause.reason}`,status:409};
      if(active('implement')>=Number(parse<any>(setting('limits'),{implement:2}).implement||0)||
        (limit&&row("SELECT COUNT(*) AS n FROM runs WHERE status='running' AND provider=?",provider)!.n>=Number(limit)))
        return {error:'No worker capacity available',status:409};
      // Global runners have no repository ticket. Ticket IDs start at one.
      id=Number(run(`INSERT INTO runs(ticket_id,role,provider,model,status,snapshot,started_at)
        VALUES (0,'implement',?,?,'running',?,CURRENT_TIMESTAMP)`,provider,agent?.model||'',snapshot).lastInsertRowid);
    }else{
      if(!row('SELECT 1 FROM projects WHERE id=?',job.project_id))return {error:'Project not found',status:409};
      const ticketId=Number(run("INSERT INTO tickets(project_id,title,description,desired_behavior,unacceptable_behavior,acceptance,instructions,agent_assignments,status,approved_revision,approved_at) VALUES (?,?,?,?,?,?,?,?,?,1,CURRENT_TIMESTAMP)",job.project_id,`${title} (${label})`,instructions,instructions,'Unintended changes to unrelated behavior or dependencies.',instructions,instructions,json(job.agent_id?{implement:job.agent_id}:{}),'ready_check').lastInsertRowid);
      syncAssignee(ticketId);
      id=Number(run(`INSERT INTO runs(ticket_id,role,provider,status,snapshot)
        VALUES (?,'clarify','','queued',?)`,ticketId,snapshot).lastInsertRowid);
    }
    run('UPDATE runs SET job_id=?,job_title=?,trigger_source=?,requested_at=CURRENT_TIMESTAMP WHERE id=?',job.id,title,date?'scheduled':'manual',id);
    if(date&&job.cron)run('UPDATE scheduled_jobs SET next_run=? WHERE id=?',nextRun(job,new Date(Math.max(Date.now(),Date.parse(date)))),job.id);
    else if(date)run('UPDATE scheduled_jobs SET last_date=? WHERE id=?',date,job.id);
    return {job,id};
  });
  if(!reservation.job)return reservation;
  const {job,id}=reservation;
  if(job.scope==='global'){
    publish('scheduler',{jobId:job.id,title:redact(job.title),instructions:redact(job.instructions)});
    void performGlobalJob(job,id);
  }else if(!date)dispatchWorkers();
  return {runId:id};
}
