import { join } from 'node:path';
import { row, rows, run, parse } from '../db.ts';
import { classify, command } from '../process.ts';
import { project } from './context.ts';
import { comment, update } from './events.ts';
import { redact, describeError } from '../redact.ts';
import { git, gh } from './git.ts';
import { merge, routeFailedChecks } from './pull-requests.ts';
import { failTicket } from './retry.ts';

export async function checks(ticket:any,p:any,cwd:string,head:string,base:string) {
  const definition=parse<any>(p.definition,{}); const required: string[]=definition.requiredChecks||[];
  if(!required.length) return 'pass';
  const data=JSON.parse(await gh(['pr','checks',String(ticket.pr_number),'--repo',p.github_repo,'--json','name,state,link'],cwd)) as any[];
  let state='pass';
  for(const name of required) {
    const check=data.find(x=>x.name===name);
    const status=!check?'missing':check.state==='SUCCESS'?'pass':['PENDING','IN_PROGRESS','QUEUED'].includes(check.state)?'pending':'fail';
    run('INSERT INTO checks(ticket_id,kind,status,evidence,head_sha,base_sha) VALUES (?,?,?,?,?,?)',ticket.id,`github:${name}`,status,check?.link||'Required check missing',head,base);
    if(status==='fail'||status==='missing') state='fail'; else if(status==='pending'&&state==='pass') state='pending';
  }
  return state;
}
export async function structuredChecks(ticket:any,p:any,cwd:string,runId:number,head:string,base:string) {
  const definition=parse<any>(p.definition,{}), config=parse<any>(ticket.check_config,{});
  const evidence:string[]=[]; let outcome:'pass'|'fail'|'blocked'='pass';
  let blocked: { category: ReturnType<typeof classify>; reason: string } | undefined;
  const recordBlocked = (reason: string, category = classify(reason)) => {
    if (!blocked || category === 'prerequisite') blocked = { category, reason };
  };
  const testCommand=config.testCommand||definition.testCommand;
  if(testCommand) {
    try { const result=await command('sh',['-lc',String(testCommand)],cwd,10*60*1000);
      const status=result.code===0?'pass':result.code===127?'blocked':'fail';
      const report=redact(`Command: ${testCommand}\nExit: ${result.code}\n`)+redact(result.stdout+'\n'+result.stderr).slice(-6000);
      run('INSERT INTO checks(ticket_id,run_id,kind,status,evidence,head_sha,base_sha) VALUES (?,?,?,?,?,?,?)',ticket.id,runId,'command',status,report,head,base); evidence.push(report); if(status==='fail') outcome='fail';
      if(status==='blocked') recordBlocked(result.stderr.trim() || 'The configured test command needs a missing executable', 'prerequisite');
    } catch(e) { const report=redact(describeError(e)); run('INSERT INTO checks(ticket_id,run_id,kind,status,evidence,head_sha,base_sha) VALUES (?,?,?,?,?,?,?)',ticket.id,runId,'command','blocked',report,head,base); evidence.push(report); recordBlocked(report); }
  }
  for(const item of Array.isArray(config.http)?config.http:[]) {
    let status:'pass'|'fail'|'blocked'='blocked',report='';
    try {
      const token=item.credentialEnv?process.env[item.credentialEnv]:undefined;
      if(item.credentialEnv&&!token) throw Error(`Missing credential environment variable ${item.credentialEnv}`);
      const response=await fetch(item.url,{method:item.method||'GET',headers:token?{Authorization:`Bearer ${token}`}:{},signal:AbortSignal.timeout(15000)});
      status=response.status===Number(item.expectedStatus||200)?'pass':'fail'; report=redact(`${item.method||'GET'} ${item.url}: HTTP ${response.status}; expected ${item.expectedStatus||200}`);
    } catch(e) {
      const reason=describeError(e);
      const category=classify(reason);
      report=redact(`${item.method||'GET'} ${item.url}: ${reason}`);
      recordBlocked(report, /fetch failed/i.test(reason) ? 'environment' : category);
    }
    run('INSERT INTO checks(ticket_id,run_id,kind,status,evidence,head_sha,base_sha) VALUES (?,?,?,?,?,?,?)',ticket.id,runId,'http',status,report,head,base); evidence.push(report);
    if(status==='fail') outcome='fail';
  }
  if (blocked && (outcome === 'pass' || blocked.category === 'prerequisite')) return { outcome: 'blocked' as const, evidence, blocked };
  return {outcome,evidence};
}
export async function pollChecks() {
  for(const ticket of rows("SELECT * FROM tickets WHERE status='review' AND flag='checks_pending'")) {
    try { const p=project(ticket), cwd=join(process.env.DATA_DIR||'./data','worktrees',`ticket-${ticket.id}`); await git(['fetch','origin',p.target_branch],cwd); const head=await git(['rev-parse','HEAD'],cwd), base=await git(['rev-parse','FETCH_HEAD'],cwd);
      // An approval is only valid for the commit and target branch it was given for.
      const approved=row("SELECT head_sha,base_sha FROM checks WHERE ticket_id=? AND kind='review' AND status='pass' ORDER BY id DESC LIMIT 1",ticket.id);
      if(approved?.head_sha!==head||approved.base_sha!==base) {
        run("DELETE FROM checks WHERE ticket_id=? AND kind='review'",ticket.id);
        comment(ticket.id,'Manager',`The approved commit or ${p.target_branch} changed while checks were pending; the ticket is tested and reviewed again.`);
        update(ticket.id,'test'); continue;
      }
      const state=await checks(ticket,p,cwd,head,base);
      if(state==='pass') await merge(ticket,p,cwd,head,base);
      if(state==='fail') routeFailedChecks(ticket.id);
    } catch(e) {
      const error = String(e);
      const category = classify(error);
      if (category === 'environment' || category === 'quota') continue;
      failTicket(ticket.id,'review',category,error);
    }
  }
}
