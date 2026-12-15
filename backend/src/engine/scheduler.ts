import { rows, run, parse } from '../db.ts';
import { dispatchWorkers } from './dispatch.ts';
import { comment, setting, update } from './events.ts';
import { resumeFlag } from './assignees.ts';
import { triggerJob } from './jobs.ts';
import { pollChecks } from './verification.ts';
import { reconcilePullRequests } from './pull-requests.ts';

let ticking=false;
let lastReconcile=0;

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
      run("UPDATE tickets SET retry_at='' WHERE id=?",ticket.id);
      update(ticket.id,ticket.status==='progress'?'todo':ticket.status,resumeFlag(ticket));
      comment(ticket.id,'Manager','Quota retry started automatically');
    }
    dispatchWorkers();
    await pollChecks();
    if(Date.now()-lastReconcile>60000) { lastReconcile=Date.now(); await reconcilePullRequests(); }
  } finally { ticking=false; }
}
