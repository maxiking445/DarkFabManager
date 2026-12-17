import { row, run, json, transaction } from '../db.ts';
import { dispatchWorkers } from './dispatch.ts';
import { publish, setting } from './events.ts';
import { syncAssignee } from './assignees.ts';
import { redact } from '../redact.ts';
import { nextRun } from './cron-jobs.ts';
import { globalRunAgent } from './global-run.ts';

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
      // Global runners have no repository ticket. Ticket IDs start at one.
      const {provider,model}=globalRunAgent({snapshot});
      id=Number(run(`INSERT INTO runs(ticket_id,role,provider,model,status,snapshot)
        VALUES (0,'implement',?,?,'queued',?)`,provider,model,snapshot).lastInsertRowid);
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
  publish('scheduler',{jobId:job.id,runId:id});
  // Scheduled runs are dispatched by the tick that triggered them, behind everything already waiting.
  if(!date)dispatchWorkers();
  return {runId:id};
}
