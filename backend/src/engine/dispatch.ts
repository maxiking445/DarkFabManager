import { row, rows, run, json, parse, transaction } from '../db.ts';
import type { Role } from '../agents.ts';
import { effective, missingCapabilities, project, roleSettings } from './context.ts';
import { pauseReason } from './cooldown.ts';
import { publish, setting, update } from './events.ts';
import { activeTicketRun, syncAssignee } from './assignees.ts';
import { perform } from './runner.ts';

function reserve(ticket:any,role:Role): number | undefined {
  return transaction(() => {
    const current=row('SELECT * FROM tickets WHERE id=?',ticket.id);
    if(!current||current.status!==ticket.status||activeTicketRun(ticket.id)) return;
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
    if(role==='implement') run("UPDATE tickets SET status='progress',flag='',wait_reason='',updated_at=CURRENT_TIMESTAMP WHERE id=?",ticket.id);
    syncAssignee(ticket.id,{ role, agentId: snapshot.agent?.id });
    return id;
  });
}
export function requiredDone(ticketId:number) { return !row("SELECT 1 FROM dependencies d JOIN tickets t ON t.id=d.depends_on WHERE d.ticket_id=? AND t.status!='done'",ticketId); }
export function active(role:Role) { return Number(row("SELECT COUNT(*) AS n FROM runs WHERE status='running' AND role=?",role)?.n||0); }
export function workerCandidates(status: string) {
  return rows('SELECT * FROM tickets WHERE status=? ORDER BY approved_at ASC, id ASC', status);
}
export function dispatchWorkers() {
    const limits=parse<any>(setting('limits'),{clarify:1,implement:2,test:1});
    for (const [status,baseRole] of [['ready_check','clarify'],['todo','implement'],['test','test']] as const) {
      let available=Math.max(0,Number(limits[baseRole]||0)-active(baseRole)-(baseRole==='test'?active('review'):0));
      if(!available) continue;
      const candidates=workerCandidates(status);
      for(const ticket of candidates) {
        if(!available) break;
        if(activeTicketRun(ticket.id)) continue;
        if(baseRole!=='clarify'&&row('SELECT 1 FROM spec_conflicts WHERE ticket_id=?',ticket.id)) continue;
        if(ticket.flag&&!['dependency','repair','review_pending'].includes(ticket.flag)) continue;
        const role:Role=baseRole==='test'&&ticket.flag==='review_pending'?'review':baseRole;
        const missing=missingCapabilities(ticket,role);
        if(missing.length){update(ticket.id,status,'capability',`Assign an agent with: ${missing.join(', ')}`);continue;}
        if(role==='implement'&&!requiredDone(ticket.id)) {
          if(ticket.flag!=='dependency') update(ticket.id,status,'dependency','Waiting for dependencies');
          continue;
        }
        const projectLimit=Number(parse<any>(project(ticket).definition,{}).workerLimit||2);
        if(role==='implement'&&Number(row("SELECT COUNT(*) AS n FROM runs r JOIN tickets t ON t.id=r.ticket_id WHERE r.status='running' AND r.role='implement' AND t.project_id=?",ticket.project_id)?.n||0)>=projectLimit) continue;
        const { provider, model }=roleSettings(ticket,role);
        if(pauseReason(provider,model)) continue;
        const providerLimits=parse<any>(setting('providerLimits'),{});
        if(providerLimits[provider]&&Number(row("SELECT COUNT(*) AS n FROM runs WHERE status='running' AND provider=?",provider)?.n||0)>=Number(providerLimits[provider])) continue;
        if(role==='implement'&&ticket.flag==='dependency') update(ticket.id,status);
        const id=reserve(ticket,role);
        if(id) { available--; publish('ticket',{ticketId:ticket.id}); void perform(id); }
      }
    }
}
