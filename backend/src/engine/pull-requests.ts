import { rows, run, parse } from '../db.ts';
import { join } from 'node:path';
import { assignedAgent, project } from './context.ts';
import { comment, update } from './events.ts';
import { git, gh, shellSafeBranch } from './git.ts';

const mergeQueues = new Map<string,Promise<void>>();
export async function createPr(ticket:any,p:any,cwd:string) {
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
export async function reconcilePullRequests() {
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
export async function merge(ticket:any,p:any,cwd:string,head:string,base:string) {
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
  if(remoteSha&&remoteSha!==base) { comment(ticket.id,'Manager',`${p.target_branch} advanced while this ticket was waiting to merge; it is re-tested against the new base.`); update(ticket.id,'test'); return; }
  const data=JSON.parse(await gh(['pr','view',String(ticket.pr_number),'--repo',p.github_repo,'--json','state,headRefOid'],cwd));
  if(data.state==='MERGED') { update(ticket.id,'done'); return; }
  if(data.state!=='OPEN'||data.headRefOid!==head) { update(ticket.id,'test','stale','PR changed or closed'); return; }
  const method=parse<any>(p.definition,{}).mergeMethod==='merge'?'--merge':'--squash';
  try { await gh(['pr','merge',String(ticket.pr_number),'--repo',p.github_repo,method],cwd); }
  catch(error) {
    if(/conflict|not mergeable/i.test(String(error))) { comment(ticket.id,'Manager','GitHub reports merge conflicts; the ticket is re-tested against the new base and conflicts go to the implementer.'); update(ticket.id,'test'); return; }
    update(ticket.id,'test','merge_wait',String(error)); return;
  }
  const after=JSON.parse(await gh(['pr','view',String(ticket.pr_number),'--repo',p.github_repo,'--json','state'],cwd));
  if(after.state==='MERGED') update(ticket.id,'done'); else update(ticket.id,'test','merge_wait','Merge awaits GitHub requirements');
}
