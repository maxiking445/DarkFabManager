import { existsSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { row, rows, run, json, parse } from '../db.ts';
import { command, classify } from '../process.ts';
import { refreshManagedBase } from '../repositories.ts';
import { executeAgent, type Role, type AgentOutput } from '../agents.ts';
import { project, prompt } from './context.ts';
import { comment, event, publish, setting, update } from './events.ts';
import { finishAgentAssignment } from './assignees.ts';
import { git, workspace } from './git.ts';
import { approvedReviews, createPr, merge, requiredReviews, routeConflict } from './pull-requests.ts';
import { clearCooldown, requeueAfterQuota } from './cooldown.ts';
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
const TEST_PATH=/(^|\/)(tests?|__tests__|spec|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]*\.py$|_test\.(py|go)$/;
/** Paths changed (committed, staged or untracked) since the given commit. NUL separated so no path is mangled. */
async function changedPaths(cwd:string,since:string) {
  const list=async(args:string[])=>{
    const result=await command('git',args,cwd,120000);
    if(result.code) throw Error(`git ${args[0]}: ${result.stderr||result.stdout}`);
    return result.stdout.split('\0').filter(Boolean);
  };
  const committed=await list(['diff','--name-only','--no-renames','-z',since,'HEAD']);
  const working=(await list(['status','--porcelain','--no-renames','--untracked-files=all','-z'])).map(entry=>entry.slice(3));
  return [...new Set([...committed,...working])].sort();
}
/** Paths the tester changed since the run started that are not test files. */
export async function nonTestChanges(cwd:string,since:string) {
  return (await changedPaths(cwd,since)).filter(path=>!TEST_PATH.test(path));
}
/** Removes what a tester or reviewer may not change: everything for a reviewer, everything but test files for a tester. */
export async function discardForbiddenChanges(role:Role,cwd:string,since:string) {
  const forbidden=role==='test'?await nonTestChanges(cwd,since):await changedPaths(cwd,since);
  if(!forbidden.length) return forbidden;
  // Drops commits and staging but keeps the files, so permitted tests survive.
  await git(['reset','-q','--mixed',since],cwd);
  const existing:string[]=[];
  for(const path of forbidden) {
    if((await command('git',['cat-file','-e',`${since}:${path}`],cwd)).code===0) existing.push(path);
    else rmSync(join(cwd,path),{recursive:true,force:true});
  }
  for(const path of existing) await git(['--literal-pathspecs','checkout','-q',since,'--',path],cwd);
  return forbidden;
}
export async function perform(id:number) {
  const controller=new AbortController(); controllers.set(id,controller);
  const record=row('SELECT * FROM runs WHERE id=?',id)!; const ticket=row('SELECT * FROM tickets WHERE id=?',record.ticket_id)!; const p=project(ticket); const role=record.role as Role;
  let cwd=resolve(p.repo_path);
  try {
    if(p.github_repo)await refreshManagedBase(p.github_repo,p.target_branch,p.repo_path);
    if(role!=='clarify') {
      cwd=await workspace(ticket,p);
      // A restart can cut off a tester or reviewer before its changes were checked.
      const previous=row('SELECT * FROM runs WHERE ticket_id=? AND id<? ORDER BY id DESC LIMIT 1',ticket.id,id);
      if(previous?.status==='interrupted'&&previous.head_sha&&(previous.role==='test'||previous.role==='review')) await discardForbiddenChanges(previous.role,cwd,previous.head_sha);
    }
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
          run("UPDATE runs SET status='failed',result=?,ended_at=CURRENT_TIMESTAMP WHERE id=?",json({error:message,files}),id);
          event(id,'error',message);
          routeConflict(ticket.id,message);
          return;
        }
        await git(['push','origin',ticket.branch],cwd);
      }
    }
    const headBefore=role==='test'||role==='review'?await git(['rev-parse','HEAD'],cwd):'';
    if(headBefore) run('UPDATE runs SET head_sha=? WHERE id=?',headBefore,id);
    let extraPrompt='';
    if(role==='implement') extraPrompt=await syncTargetBranch(ticket,p,cwd);
    run('UPDATE runs SET worktree=? WHERE id=?',cwd,id);
    event(id,'start',`${role} via ${record.provider}${record.model?` (${record.model})`:''}`);
    const snapshot=parse<any>(record.snapshot,{});
    const overrides=Object.fromEntries(Object.entries(snapshot.agent?.permissions||{}).filter(([,value])=>value!==''&&value!=null));
    let violations:string[]=[];
    const output=await executeAgent({role,provider:record.provider,model:record.model,prompt:prompt(snapshot)+extraPrompt,cwd,signal:controller.signal,timeout:60*60*1000,log:message=>event(id,'log',message),permissions:{...parse(setting('agentPermissions'),{}),thinkingLevel:snapshot.agent?.thinkingLevel,...overrides}}).finally(async()=>{
      // Checked for every outcome, including failed, blocked, cancelled and crashed runs.
      if(headBefore) violations=await discardForbiddenChanges(role,cwd,headBefore);
      if(violations.length) event(id,'error',`Discarded changes the ${role} agent may not make: ${violations.join(', ')}`);
    });
    if(controller.signal.aborted) throw Error('Run cancelled by user');
    if(role==='test'&&violations.length) {
      const remark=`Tester changed production files, which only the implementer may change (changes discarded): ${violations.join(', ')}`;
      output.evidence.push(remark);
      if(output.outcome==='pass') { output.outcome='fail'; output.summary=remark; }
    }
    if(role==='test'&&output.outcome==='pass') {
      // Tester-written tests must be part of the reviewed pull request commit.
      await git(['add','-A'],cwd);
      const staged=await command('git',['diff','--cached','--quiet'],cwd);
      if(staged.code>1) throw Error(`git diff: ${staged.stderr||staged.stdout}`);
      if(staged.code===1) await git(['-c','user.name=DarkFab Agent','-c','user.email=agent@darkfab.local','commit','-m',`test: DF-${ticket.id} Add missing tests (DarkFab Agent)`],cwd);
      if((await git(['rev-parse','HEAD'],cwd))!==headBefore) await git(['push','origin',ticket.branch],cwd);
    }
    if(role==='test'&&output.outcome==='pass') {
      const head=await git(['rev-parse','HEAD'],cwd),base=await git(['rev-parse','FETCH_HEAD'],cwd);
      const checks=await structuredChecks(ticket,p,cwd,id,head,base);
      output.evidence.push(...checks.evidence);
      if(checks.outcome!=='pass') {
        output.outcome=checks.outcome;
        output.summary=checks.outcome==='fail'?'Structured verification failed':'Structured verification is blocked';
        if(checks.blocked) {
          output.errorType=checks.blocked.category;
          output.summary=checks.blocked.reason;
        }
      }
    }
    event(id,'result',output.summary);
    if(output.errorType!=='quota'&&classify(output.summary)!=='quota') { run("UPDATE tickets SET retry_count=0,retry_at='' WHERE id=?",ticket.id); clearCooldown(record.provider,record.model); }
    await applyResult(ticket,p,role,output,id,cwd);
    run('UPDATE runs SET status=?,result=?,ended_at=CURRENT_TIMESTAMP WHERE id=?',output.outcome,json(output),id);
  } catch(e) {
    const message=String(e); const category=controller.signal.aborted?'cancelled':classify(message);
    run('UPDATE runs SET status=?,result=?,ended_at=CURRENT_TIMESTAMP WHERE id=?',category==='cancelled'?'cancelled':'blocked',json({error:message}),id);
    event(id,'error',message);
    if(category==='quota') { requeueAfterQuota(id,ticket,role,message); return; }
    update(ticket.id,roleStatus(role),category,message);
  } finally { controllers.delete(id); publish('ticket',{ticketId:ticket.id}); void tick(); }
}
const ROLE_STATUS:Record<Role,string>={clarify:'ready_check',implement:'progress',test:'test',review:'review'};
function roleStatus(role:Role) { return ROLE_STATUS[role]; }
export async function applyResult(ticket:any,p:any,role:Role,out:AgentOutput,id:number,cwd:string) {
  const latest=row('SELECT * FROM tickets WHERE id=?',ticket.id)!;
  const { agent }=parse<any>(row('SELECT snapshot FROM runs WHERE id=?',id)?.snapshot||'{}',{});
  const labels: Record<string,string> = { clarify: 'Clarification', implement: 'Implementation', test: 'Test', review: 'Review' };
  const roleName=row('SELECT name FROM role_catalog WHERE key=?',role)?.name||labels[role]||role;
  const author=agent?.name ? `${agent.name} (${roleName})` : `${labels[role] ?? role} agent`;
  const identity={agentId:agent?.id??null,roleKey:role,agentName:agent?.name||'',roleName};
  if(out.conflicts.length) { comment(ticket.id,author,`Conflict: ${out.conflicts.join('\n')}`,identity); update(ticket.id,'draft','conflict','Decision required'); return; }
  if(out.questions.length || (role==='clarify' && out.outcome==='fail')) {
    comment(ticket.id,author,[out.summary,...out.questions.map(question=>`- ${question}`)].join('\n'),identity);
    if(role==='clarify') update(ticket.id,'draft','question','Answer questions and run Ready Check again');
    else update(ticket.id,roleStatus(role),'question','Answer questions, then resume the ticket');
    return;
  }
  if(role==='clarify') {
    if(out.outcome==='pass') { finishAgentAssignment(ticket.id,role); update(ticket.id,'todo'); return; }
    const reason=out.errorType||classify(out.summary);
    if(reason==='quota') { requeueAfterQuota(id,ticket,role,out.summary); return; }
    update(ticket.id,'ready_check',reason==='failure'?'blocked':reason,out.summary); return;
  }
  if(out.outcome==='blocked') { const reason=out.errorType||classify(out.summary); if(reason==='quota') { requeueAfterQuota(id,ticket,role,out.summary); return; } update(ticket.id,roleStatus(role),reason==='failure'?'blocked':reason,out.summary); return; }
  if(role==='implement') {
    if(out.outcome==='fail') { comment(ticket.id,author,out.summary,identity); update(ticket.id,'draft','needs_human','Implementation could not complete'); return; }
    const ticketPath=`.darkfab/tickets/DF-${ticket.id}.json`;
    const currentChanges=(await git(['status','--porcelain','--untracked-files=all'],cwd)).split('\n').filter(Boolean).map(line=>line.slice(3));
    const branchChanges=(await git(['diff','--name-only',`${p.target_branch}...HEAD`],cwd)).split('\n').filter(Boolean);
    if(![...currentChanges,...branchChanges].some(path=>path!==ticketPath&&path!=='.darkfab/project.json')) {
      comment(ticket.id,'Manager','Agent reported completion without implementation changes. The ticket file was not committed.');
      update(ticket.id,'draft','needs_human','No implementation changes to commit');return;
    }
    const unresolved=await unresolvedConflicts(cwd);
    if(unresolved.length) { routeConflict(ticket.id,`The agent left unresolved conflict markers in: ${unresolved.join(', ')}.`); return; }
    await git(['add','-A'],cwd);
    await git(['add','-f',ticketPath],cwd);
    const staged=await command('git',['diff','--cached','--quiet'],cwd);
    if(staged.code>1)throw Error(`git diff: ${staged.stderr||staged.stdout}`);
    if(staged.code===1) {
      const author='DarkFab Agent';
      const title=String(ticket.title).replace(/[\r\n]/g,' ');
      await git(['-c',`user.name=${author}`,'-c','user.email=agent@darkfab.local','commit','-m',`${ticket.ticket_type==='bugfix'?'fix':'feat'}: DF-${ticket.id} ${title} (${author})`],cwd);
    }
    if(!latest.pr_number) await createPr(latest,p,cwd); else await git(['push','origin',latest.branch],cwd);
    finishAgentAssignment(ticket.id,role);
    update(ticket.id,'test'); return;
  }
  const head=await git(['rev-parse','HEAD'],cwd),base=await git(['rev-parse','FETCH_HEAD'],cwd);
  run('UPDATE runs SET head_sha=?,base_sha=? WHERE id=?',head,base,id);
  run('INSERT INTO checks(ticket_id,run_id,kind,status,evidence,head_sha,base_sha) VALUES (?,?,?,?,?,?,?)',ticket.id,id,role==='review'?'review':'agent',out.outcome,out.evidence.join('\n')||out.summary,head,base);
  if(out.outcome==='fail') {
    finishAgentAssignment(ticket.id,role);
    if(role==='review') run("DELETE FROM checks WHERE ticket_id=? AND kind='review'",ticket.id);
    comment(ticket.id,author,`${out.summary}\n${out.evidence.join('\n')}`,identity);
    update(ticket.id,latest.repair_count>=3?'draft':'todo',latest.repair_count>=3?'needs_human':'repair',latest.repair_count>=3?'Three repair rounds failed':'Repair requested'); return;
  }
  finishAgentAssignment(ticket.id,role);
  if(role==='review') comment(ticket.id,author,`Approved: ${out.summary}\n${out.evidence.join('\n')}`,identity);
  if(latest.revision!==latest.approved_revision) { update(ticket.id,'draft','stale','Requirements changed during work'); return; }
  if(role==='test') {
    // Code review is mandatory for every ticket; the tester never merges.
    run("DELETE FROM checks WHERE ticket_id=? AND kind='review'",ticket.id);
    update(ticket.id,'review','','Waiting for code review'); return;
  }
  if(approvedReviews(ticket.id,head)<requiredReviews(latest)) { update(ticket.id,'review','','Waiting for the next reviewer'); return; }
  const state=await checks(latest,p,cwd,head,base);
  if(state==='pass') await merge(latest,p,cwd,head,base);
  else if(state==='pending') update(ticket.id,'review','checks_pending','Waiting for GitHub checks');
  else update(ticket.id,'review','checks_failed','Required GitHub checks failed or are missing');
}
export function recover() {
  // Tickets that waited for review or merge inside the Test column belong to Code Review now.
  run("UPDATE tickets SET status='review',flag=CASE WHEN flag='review_pending' THEN '' ELSE flag END WHERE status='test' AND flag IN ('review_pending','checks_pending','checks_failed','merge_wait','stale')");
  // Work that a restart cut off goes straight back into the queue; no manual resume needed.
  const orphaned=rows("SELECT * FROM runs WHERE status='running'");
  for(const item of orphaned) {
    run("UPDATE runs SET status='interrupted',ended_at=CURRENT_TIMESTAMP WHERE id=?",item.id);
    const ticket=row('SELECT * FROM tickets WHERE id=?',item.ticket_id);
    if(ticket?.status==='progress' && !ticket.flag && item.role==='implement') {
      update(ticket.id,'todo');
    }
  }
}
