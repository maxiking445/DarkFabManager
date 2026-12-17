import { row, rows, run, parse } from '../db.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { project } from './context.ts';
import { comment, update } from './events.ts';
import { git, gh, pushBranch, shellSafeBranch, workspace } from './git.ts';
import { failTicket, needHuman } from './retry.ts';
import { activeTicketRun } from './assignees.ts';
import { prepareSummary, reportSummaryError, SummaryError, syncSummary, type CurrentRun } from './pr-summary.ts';

export const CONFLICT_LIMIT = 3;
/** Sends a conflicted ticket back to the implementer (counts as a repair round) or, once the shared limit is used up, to a human. Returns true when escalated. */
export function routeConflict(ticketId:number,detail:string) {
  const count=Number(row('SELECT repair_count FROM tickets WHERE id=?',ticketId)?.repair_count||0);
  if(count>=CONFLICT_LIMIT) {
    needHuman(ticketId,'draft',`Automatic merge conflict resolution gave up after ${CONFLICT_LIMIT} attempts. ${detail}`);
    return true;
  }
  comment(ticketId,'Manager',`${detail} Conflict resolution attempt ${count+1} of ${CONFLICT_LIMIT} goes to the implementation agent; the existing pull request is updated and the ticket is re-tested afterwards.`);
  run('UPDATE tickets SET repair_count=repair_count+1 WHERE id=?',ticketId);
  update(ticketId,'todo','repair','Resolve the target branch merge conflict');
  return false;
}
/** Failing GitHub checks go back to the implementer like any other test failure. */
export function routeFailedChecks(ticketId:number) {
  const detail='Required GitHub checks failed or are missing.';
  if(Number(row('SELECT repair_count FROM tickets WHERE id=?',ticketId)?.repair_count||0)>=CONFLICT_LIMIT) return needHuman(ticketId,'test',detail);
  comment(ticketId,'Manager',`${detail} The implementation agent repairs the pull request.`);
  run('UPDATE tickets SET repair_count=repair_count+1 WHERE id=?',ticketId);
  update(ticketId,'todo','repair',detail);
}
/** Another merge attempt for an already verified ticket, without running the tester again. */
export async function retryMerge(ticket:any) {
  update(ticket.id,'test','merge_wait','Merging the pull request');
  try {
    const p=project(ticket),cwd=await workspace(ticket,p);
    await git(['fetch','origin',p.target_branch],cwd);
    const head=await git(['rev-parse','HEAD'],cwd);
    const verified=row("SELECT head_sha,base_sha FROM runs WHERE ticket_id=? AND head_sha!='' ORDER BY id DESC LIMIT 1",ticket.id);
    if(verified?.head_sha!==head) { update(ticket.id,'test'); return; }
    await merge(ticket,p,cwd,head,verified!.base_sha);
  } catch(error) { failTicket(ticket.id,'test','merge_wait',String(error)); }
}
const mergeQueues = new Map<string,Promise<void>>();
export async function createPr(ticket:any,p:any,cwd:string,current?:CurrentRun) {
  await pushBranch(cwd,ticket.branch||shellSafeBranch(ticket.id));
  if(ticket.pr_number) return;
  const existing=JSON.parse(await gh(['pr','list','--repo',p.github_repo,'--head',ticket.branch||shellSafeBranch(ticket.id),'--state','all','--json','number,url,state'],cwd)) as any[];
  if(existing.length) {
    const pr=existing.find(x=>x.state==='OPEN')||existing[0];
    run('UPDATE tickets SET pr_number=?,pr_url=? WHERE id=?',pr.number,pr.url,ticket.id);
    return;
  }
  const type=ticket.ticket_type==='bugfix'?'fix':'feat';
  const response=await gh(['pr','create','--repo',p.github_repo,'--base',p.target_branch,'--head',ticket.branch||shellSafeBranch(ticket.id),'--title',`${type}: DF-${ticket.id} ${ticket.title}`,'--body',(await prepareSummary(ticket,p,cwd,undefined,current))()],cwd);
  const url=response.split('\n').at(-1)||'';
  const view=JSON.parse(await gh(['pr','view',url,'--repo',p.github_repo,'--json','number,url'],cwd));
  run('UPDATE tickets SET pr_number=?,pr_url=? WHERE id=?',view.number,view.url,ticket.id);
}
export async function reconcilePullRequests() {
  for(const ticket of rows("SELECT * FROM tickets WHERE pr_number IS NOT NULL AND status NOT IN ('done','draft')")) {
    try { const p=project(ticket); const data=JSON.parse(await gh(['pr','view',String(ticket.pr_number),'--repo',p.github_repo,'--json','state,headRefOid'],p.repo_path));
      if(data.state==='MERGED') update(ticket.id,'done');
      else if(data.state==='CLOSED') update(ticket.id,ticket.status,'pr_closed','Pull request was closed outside the manager');
      else {
        const cwd=join(process.env.DATA_DIR||'./data','worktrees',`ticket-${ticket.id}`);
        if(ticket.status==='test'&&ticket.flag==='checks_pending'&&data.headRefOid!==await git(['rev-parse','HEAD'],cwd)) update(ticket.id,'test');
        // GitHub checks finish on their own time; an active run updates the description itself.
        if(!activeTicketRun(ticket.id)&&existsSync(cwd)) await syncSummary(ticket.id,cwd).catch(error=>{
          if(error instanceof SummaryError) return reportSummaryError(ticket.id,error);
          // Reported once per distinct problem; the next reconciliation tries again.
          const message=`Pull request description not updated: ${String(error)}`.slice(0,500);
          if(!row('SELECT 1 FROM comments WHERE ticket_id=? AND body=?',ticket.id,message)) comment(ticket.id,'Manager',message);
        });
      }
    } catch { /* Network and authentication problems are surfaced by active work. */ }
  }
}
export async function merge(ticket:any,p:any,cwd:string,head:string,base:string,live?:CurrentRun) {
  const key=p.github_repo||p.repo_path,previous=mergeQueues.get(key);
  let release!:()=>void; const current=new Promise<void>(resolve=>{release=resolve}); mergeQueues.set(key,current);
  if(previous) await previous;
  try { await mergeUnlocked(ticket,p,cwd,head,base,live); }
  finally { release(); if(mergeQueues.get(key)===current) mergeQueues.delete(key); }
}
async function mergeUnlocked(ticket:any,p:any,cwd:string,head:string,base:string,live?:CurrentRun) {
  if(ticket.revision!==ticket.approved_revision) { update(ticket.id,'draft','stale','Requirements changed; approve again'); return; }
  const currentHead=await git(['rev-parse','HEAD'],cwd);
  if(currentHead!==head) { update(ticket.id,'test'); return; }
  const remoteBase=await git(['ls-remote','origin',`refs/heads/${p.target_branch}`],cwd); const remoteSha=remoteBase.split(/\s/)[0];
  if(remoteSha&&remoteSha!==base) { comment(ticket.id,'Manager',`${p.target_branch} advanced while this ticket was waiting to merge; it is re-tested against the new base.`); update(ticket.id,'test'); return; }
  const data=JSON.parse(await gh(['pr','view',String(ticket.pr_number),'--repo',p.github_repo,'--json','state,headRefOid'],cwd));
  if(data.state==='MERGED') { update(ticket.id,'done'); return; }
  if(data.state!=='OPEN') { update(ticket.id,'test','pr_closed','Pull request was closed outside the manager'); return; }
  if(data.headRefOid!==head) { update(ticket.id,'test'); return; }
  // Never merge with a stale description; a failure here stops the merge.
  await syncSummary(ticket.id,cwd,live);
  const method=parse<any>(p.definition,{}).mergeMethod==='merge'?'--merge':'--squash';
  try { await gh(['pr','merge',String(ticket.pr_number),'--repo',p.github_repo,method],cwd); }
  catch(error) { failTicket(ticket.id,'test','merge_wait',String(error)); return; }
  const after=JSON.parse(await gh(['pr','view',String(ticket.pr_number),'--repo',p.github_repo,'--json','state'],cwd));
  if(after.state==='MERGED') update(ticket.id,'done'); else failTicket(ticket.id,'test','merge_wait','Merge awaits GitHub requirements');
}
