import { existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { row, rows, run, json, parse } from '../db.ts';
import { command, classify } from '../process.ts';
import { refreshManagedBase } from '../repositories.ts';
import { executeAgent, type Role, type AgentOutput } from '../agents.ts';
import { assignedAgent, project, prompt } from './context.ts';
import { comment, event, setting, update } from './events.ts';
import { git, workspace } from './git.ts';
import { createPr, merge } from './pull-requests.ts';
import { controllers } from './run-control.ts';
import { tick } from './scheduler.ts';
import { checks, structuredChecks } from './verification.ts';

async function conflictedFiles(cwd:string) {
  return (await command('git',['diff','--name-only','--diff-filter=U'],cwd)).stdout.split('\n').filter(Boolean);
}
async function unresolvedConflicts(cwd:string) {
  const unmerged=await conflictedFiles(cwd);
  const markers=(await command('git',['grep','-lE','^(<<<<<<< |>>>>>>> )','--','.'],cwd)).stdout.split('\n').filter(Boolean);
  return [...new Set([...unmerged.filter(file=>markers.includes(file)),...markers])];
}
/** Brings the target branch into the ticket branch before the implementer starts. Conflicts stay in the worktree for the agent to resolve. */
export async function syncTargetBranch(ticket:any,p:any,cwd:string) {
  await git(['fetch','origin',p.target_branch],cwd);
  const pending=(await command('git',['rev-parse','-q','--verify','MERGE_HEAD'],cwd)).code===0;
  if(!pending) {
    const base=await git(['rev-parse','FETCH_HEAD'],cwd);
    if(base===await git(['merge-base','HEAD','FETCH_HEAD'],cwd)) return '';
    const merged=await command('git',['-c','user.name=DarkFab Agent','-c','user.email=agent@darkfab.local','merge','--no-edit','FETCH_HEAD'],cwd);
    if(merged.code===0) return '';
  }
  const files=await conflictedFiles(cwd);
  if(!files.length) return '';
  comment(ticket.id,'Manager',`Merging ${p.target_branch} produced conflicts in: ${files.join(', ')}`);
  return `\n\nMERGE CONFLICT TASK: The latest ${p.target_branch} was merged into this branch and left conflicts in: ${files.join(', ')}. First resolve every conflict so that both the ticket's changes and the changes already on ${p.target_branch} keep working, and remove all conflict markers (<<<<<<<, =======, >>>>>>>). Then run the build and tests. Do not run git commit or git push; the manager commits.`;
}
export function scheduleQuotaRetry(ticketId:number) {
  if(!parse(setting('autoRetryQuota'),false))return;
  const count=Number(row('SELECT retry_count FROM tickets WHERE id=?',ticketId)?.retry_count||0)+1;
  const base=Math.max(5,Number(parse(setting('retryMinutes'),30))||30);
  const minutes=Math.min(120,base*Math.pow(2,Math.min(count-1,4)));
  run('UPDATE tickets SET retry_at=?,retry_count=? WHERE id=?',new Date(Date.now()+minutes*60000).toISOString(),count,ticketId);
}
export async function perform(id:number) {
  const controller=new AbortController(); controllers.set(id,controller);
  const record=row('SELECT * FROM runs WHERE id=?',id)!; const ticket=row('SELECT * FROM tickets WHERE id=?',record.ticket_id)!; const p=project(ticket); const role=record.role as Role;
  let cwd=resolve(p.repo_path);
  try {
    if(p.github_repo)await refreshManagedBase(p.github_repo,p.target_branch,p.repo_path);
    if(role!=='clarify') cwd=await workspace(ticket,p);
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
          const files=await conflictedFiles(cwd);
          await command('git',['merge','--abort'],cwd);
          const message=`Target branch merge conflict in ${files.join(', ')||'unknown files'}. The implementation agent resolves it next.`;
          comment(ticket.id,'Manager',message);
          run("UPDATE runs SET status='failed',result=?,ended_at=CURRENT_TIMESTAMP WHERE id=?",json({error:message,files}),id);
          update(ticket.id,'todo','repair','Resolve the target branch merge conflict');
          return;
        }
        await git(['push','origin',ticket.branch],cwd);
      }
    }
    let extraPrompt='';
    if(role==='implement') extraPrompt=await syncTargetBranch(ticket,p,cwd);
    run('UPDATE runs SET worktree=? WHERE id=?',cwd,id);
    event(id,'start',`${role} via ${record.provider}${record.model?` (${record.model})`:''}`);
    const snapshot=parse<any>(record.snapshot,{});
    const overrides=Object.fromEntries(Object.entries(snapshot.agent?.permissions||{}).filter(([,value])=>value!==''&&value!=null));
    const output=await executeAgent({role,provider:record.provider,model:record.model,prompt:prompt(snapshot)+extraPrompt,cwd,signal:controller.signal,timeout:60*60*1000,log:message=>event(id,'log',message),permissions:{...parse(setting('agentPermissions'),{}),thinkingLevel:snapshot.agent?.thinkingLevel,...overrides}});
    if(controller.signal.aborted) throw Error('Run cancelled by user');
    if(role==='test'&&output.outcome==='pass') {
      const head=await git(['rev-parse','HEAD'],cwd),base=await git(['rev-parse','FETCH_HEAD'],cwd);
      const checks=await structuredChecks(ticket,p,cwd,id,head,base);
      output.evidence.push(...checks.evidence);
      if(checks.outcome!=='pass') { output.outcome=checks.outcome; output.summary=checks.outcome==='fail'?'Structured verification failed':'Structured verification is blocked'; }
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
export async function applyResult(ticket:any,p:any,role:Role,out:AgentOutput,id:number,cwd:string) {
  const latest=row('SELECT * FROM tickets WHERE id=?',ticket.id)!;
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
    const unresolved=await unresolvedConflicts(cwd);
    if(unresolved.length) { comment(ticket.id,'Manager',`Merge conflict markers remain in: ${unresolved.join(', ')}`); update(ticket.id,'progress','blocked',`Unresolved merge conflicts: ${unresolved.join(', ')}`); return; }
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
    if(role==='review') run("DELETE FROM checks WHERE ticket_id=? AND kind='review'",ticket.id);
    comment(ticket.id,role==='review'?'Review agent':'Test agent',`${out.summary}\n${out.evidence.join('\n')}`);
    update(ticket.id,latest.repair_count>=3?'draft':'todo',latest.repair_count>=3?'needs_human':'repair',latest.repair_count>=3?'Three repair rounds failed':'Repair requested'); return;
  }
  if(latest.revision!==latest.approved_revision) { update(ticket.id,'draft','stale','Requirements changed during work'); return; }
  const reviewers=parse<number[]>(latest.review_agents||'[]',[]);
  if(role==='test'&&(parse<any>(p.definition,{}).codeReview||reviewers.length)) { update(ticket.id,'test','review_pending',reviewers.length?'Waiting for review agents':'Waiting for code review'); return; }
  if(role==='review'&&Number(row("SELECT COUNT(*) AS n FROM checks WHERE ticket_id=? AND kind='review' AND status='pass'",ticket.id)?.n||0)<reviewers.length) { update(ticket.id,'test','review_pending','Waiting for the next reviewer'); return; }
  const state=await checks(latest,p,cwd,head,base);
  if(state==='pass') await merge(latest,p,cwd,head,base);
  else if(state==='pending') update(ticket.id,'test','checks_pending','Waiting for GitHub checks');
  else update(ticket.id,'test','checks_failed','Required GitHub checks failed or are missing');
}
export function recover() {
  // Work that a restart cut off goes straight back into the queue; no manual resume needed.
  const orphaned=rows("SELECT * FROM runs WHERE status='running'");
  for(const item of orphaned) {
    run("UPDATE runs SET status='interrupted',ended_at=CURRENT_TIMESTAMP WHERE id=?",item.id);
    const ticket=row('SELECT * FROM tickets WHERE id=?',item.ticket_id);
    if(ticket) update(ticket.id,ticket.status==='progress'?'todo':ticket.status);
  }
}
