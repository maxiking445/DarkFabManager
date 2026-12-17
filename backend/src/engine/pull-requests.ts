import { row, rows, run, parse } from '../db.ts';
import { join } from 'node:path';
import { assignedAgent, project } from './context.ts';
import { comment, update } from './events.ts';
import { git, gh, pushBranch, shellSafeBranch, workspace } from './git.ts';
import { failTicket, needHuman } from './retry.ts';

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
  if(Number(row('SELECT repair_count FROM tickets WHERE id=?',ticketId)?.repair_count||0)>=CONFLICT_LIMIT) return needHuman(ticketId,'draft',`Sent back ${CONFLICT_LIMIT} times and still failing. ${detail}`);
  comment(ticketId,'Manager',`${detail} The implementation agent repairs the pull request.`);
  run('UPDATE tickets SET repair_count=repair_count+1 WHERE id=?',ticketId);
  update(ticketId,'todo','repair',detail);
}
/** Another merge attempt for an already approved ticket, without running tester or reviewer again. */
export async function retryMerge(ticket:any) {
  update(ticket.id,'review','merge_wait','Merging the pull request');
  try {
    const p=project(ticket),cwd=await workspace(ticket,p);
    await git(['fetch','origin',p.target_branch],cwd);
    const head=await git(['rev-parse','HEAD'],cwd);
    const verified=row("SELECT head_sha,base_sha FROM runs WHERE ticket_id=? AND head_sha!='' ORDER BY id DESC LIMIT 1",ticket.id);
    if(verified?.head_sha!==head) { update(ticket.id,'test'); return; }
    await merge(ticket,p,cwd,head,verified!.base_sha);
  } catch(error) { failTicket(ticket.id,'review','merge_wait',String(error)); }
}
const mergeQueues = new Map<string,Promise<void>>();
export async function createPr(ticket:any,p:any,cwd:string) {
  await pushBranch(cwd,ticket.branch||shellSafeBranch(ticket.id));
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
export async function reconcilePullRequests() {
  for(const ticket of rows("SELECT * FROM tickets WHERE pr_number IS NOT NULL AND status NOT IN ('done','draft')")) {
    try { const p=project(ticket); const data=JSON.parse(await gh(['pr','view',String(ticket.pr_number),'--repo',p.github_repo,'--json','state,headRefOid'],p.repo_path));
      if(data.state==='MERGED') update(ticket.id,'done');
      else if(data.state==='CLOSED') update(ticket.id,ticket.status,'pr_closed','Pull request was closed outside the manager');
      else if(ticket.status==='review'&&ticket.flag==='checks_pending') {
        const cwd=join(process.env.DATA_DIR||'./data','worktrees',`ticket-${ticket.id}`);
        if(data.headRefOid!==await git(['rev-parse','HEAD'],cwd)) update(ticket.id,'test');
      }
    } catch { /* Network and authentication problems are surfaced by active work. */ }
  }
}
export function requiredReviews(ticket:any) { return Math.max(1,parse<number[]>(ticket.review_agents||'[]',[]).length); }
/** Approvals of this commit; with a base, only those given against that target branch commit. */
export function approvedReviews(ticketId:number,head:string,base?:string) { return Number(row("SELECT COUNT(*) AS n FROM checks WHERE ticket_id=? AND kind='review' AND status='pass' AND head_sha=? AND base_sha=COALESCE(?,base_sha)",ticketId,head,base??null)?.n||0); }
export async function merge(ticket:any,p:any,cwd:string,head:string,base:string) {
  const key=p.github_repo||p.repo_path,previous=mergeQueues.get(key);
  let release!:()=>void; const current=new Promise<void>(resolve=>{release=resolve}); mergeQueues.set(key,current);
  if(previous) await previous;
  try { await mergeUnlocked(ticket,p,cwd,head,base); }
  finally { release(); if(mergeQueues.get(key)===current) mergeQueues.delete(key); }
}
async function mergeUnlocked(ticket:any,p:any,cwd:string,head:string,base:string) {
  if(ticket.revision!==ticket.approved_revision) { update(ticket.id,'draft','stale','Requirements changed; approve again'); return; }
  // Only a reviewer-approved current commit may be merged.
  if(approvedReviews(ticket.id,head,base)<requiredReviews(ticket)) { update(ticket.id,'review','','Waiting for code review approval of the current commit'); return; }
  const currentHead=await git(['rev-parse','HEAD'],cwd);
  if(currentHead!==head) { update(ticket.id,'test'); return; }
  const remoteBase=await git(['ls-remote','origin',`refs/heads/${p.target_branch}`],cwd); const remoteSha=remoteBase.split(/\s/)[0];
  if(remoteSha&&remoteSha!==base) { comment(ticket.id,'Manager',`${p.target_branch} advanced while this ticket was waiting to merge; it is re-tested against the new base.`); update(ticket.id,'test'); return; }
  const data=JSON.parse(await gh(['pr','view',String(ticket.pr_number),'--repo',p.github_repo,'--json','state,headRefOid'],cwd));
  if(data.state==='MERGED') { update(ticket.id,'done'); return; }
  if(data.state!=='OPEN') { update(ticket.id,'review','pr_closed','Pull request was closed outside the manager'); return; }
  if(data.headRefOid!==head) { update(ticket.id,'test'); return; }
  const method=parse<any>(p.definition,{}).mergeMethod==='merge'?'--merge':'--squash';
  // GitHub refuses the merge if the pull request head moved after it was read above.
  try { await gh(['pr','merge',String(ticket.pr_number),'--repo',p.github_repo,method,'--match-head-commit',head],cwd); }
  catch(error) { failTicket(ticket.id,'review','merge_wait',String(error)); return; }
  const after=JSON.parse(await gh(['pr','view',String(ticket.pr_number),'--repo',p.github_repo,'--json','state'],cwd));
  if(after.state==='MERGED') update(ticket.id,'done'); else failTicket(ticket.id,'review','merge_wait','Merge awaits GitHub requirements');
}
