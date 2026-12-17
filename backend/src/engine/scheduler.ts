import { rows } from '../db.ts';
import { dispatchWorkers } from './dispatch.ts';
import { refreshProviderHealth } from './health.ts';
import { comment, setting, update } from './events.ts';
import { resumeFlag } from './assignees.ts';
import { triggerJob } from './jobs.ts';
import { pollChecks } from './verification.ts';
import { reconcilePullRequests, retryMerge } from './pull-requests.ts';
import { healStuckTickets } from './retry.ts';

let ticking=false;
let lastReconcile=0;

export async function tick() {
  if(ticking||setting('paused')==='true') return; ticking=true;
  try {
    const now=new Date();
    for(const job of rows('SELECT * FROM scheduled_jobs WHERE enabled=1')) {
      if(job.cron) {
        // Occurrences missed during downtime or a pause collapse into this one run.
        if(job.next_run&&job.next_run<=now.toISOString())triggerJob(job.id,job.next_run);
        continue;
      }
      const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:job.timezone||'UTC',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now).map(part=>[part.type,part.value]));
      const date=`${parts.year}-${parts.month}-${parts.day}`,time=`${parts.hour}:${parts.minute}`;
      if(job.last_date===date||job.utc_time>time)continue;
      triggerJob(job.id,date);
    }
    healStuckTickets(now);
    for(const ticket of rows("SELECT * FROM tickets WHERE retry_at!='' AND retry_at<=? AND status!='done'",now.toISOString())) {
      comment(ticket.id,'Manager','Automatic retry started');
      if(ticket.flag==='merge_wait') await retryMerge(ticket);
      else update(ticket.id,ticket.status==='progress'?'todo':ticket.status,resumeFlag(ticket));
    }
    await refreshProviderHealth();
    dispatchWorkers();
    await pollChecks();
    if(Date.now()-lastReconcile>60000) { lastReconcile=Date.now(); await reconcilePullRequests(); }
  } finally { ticking=false; }
}
