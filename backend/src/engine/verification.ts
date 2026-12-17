import { join } from 'node:path';
import { rows, run, parse } from '../db.ts';
import { classify, command } from '../process.ts';
import { project } from './context.ts';
import { update } from './events.ts';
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
/**
 * Evidence that an assertion failed. A bare failure count is not enough for runners that also count
 * any thrown error, such as a database that would not start, as a failed test.
 */
const ASSERTION_FAILURES = [
  /\bAssertionError\b/, // node:assert, Chai, Vitest, Python
  /^not ok\b.*\n(?:[ \t]+.*\n)*?[ \t]+expected:/m, // TAP with assertion diagnostics
  /\bexpect\((?:received|jest\.fn\(\))\)/, // Jest
  /\bassertion (?:`[^`\n]*` )?failed\b/, // Rust
  /^\s*Failure\/Error:.*\bexpect\b/m, // RSpec
  /\bAssert\.\w+(?:\(\))? (?:Failure|failed)\b/, // dotnet
  /^\s*--- FAIL:/m, // Go
  // These runners report failed assertions separately from errors.
  /\bTests run: \d+, Failures: [1-9]/, // JUnit, Maven
  /\bTests: \d+, Assertions: \d+.*\bFailures: [1-9]/, // PHPUnit
  /^FAILED \(failures=[1-9]/m // unittest
];
/** A test file or fixture broke outside of any test, so its tests never ran. */
const TESTS_NOT_RUN = [
  /^[ \t]+'test failed'$/m, // node:test file that failed to load (spec reporter)
  /^[ \t]+exitCode: \d+\n(?:[ \t]+.*\n)*?[ \t]+error: 'test failed'$/m, // the same in TAP
  /\bTest suite failed to run\b/, // Jest
  /^_+ ERROR (?:collecting|at setup of)\b/m // pytest
];
/** Signs that the tests could not run properly, which outweigh any reported failure. */
const BROKEN_ENVIRONMENT = /\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EADDRINUSE|ENOSPC|ENOMEM|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ModuleNotFoundError)\b|Cannot find (?:module|package)|command not found|heap out of memory|segmentation fault|\bhookFailed\b|"(?:before|after) (?:all|each)" hook/i;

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
      const output=`${result.stdout}\n${result.stderr}`.replace(/\x1b\[[0-9;]*m/g,'');
      const broken=BROKEN_ENVIRONMENT.test(output);
      // -1 (killed, for example by the timeout) and 126 or above (not runnable, missing, or ended by a signal)
      // never count, whatever was printed before.
      const asserted=result.code>0&&result.code<126&&!broken&&!TESTS_NOT_RUN.some(pattern=>pattern.test(output))&&ASSERTION_FAILURES.some(pattern=>pattern.test(output));
      const status=result.code===0?'pass':asserted?'fail':'blocked';
      const report=`Command: ${testCommand}\nExit: ${result.code}\n${(result.stdout+'\n'+result.stderr).slice(-6000)}`;
      run('INSERT INTO checks(ticket_id,run_id,kind,status,evidence,head_sha,base_sha) VALUES (?,?,?,?,?,?,?)',ticket.id,runId,'command',status,report,head,base); evidence.push(report); if(status==='fail') outcome='fail';
      if(result.code===127) recordBlocked(result.stderr.trim() || 'The configured test command needs a missing executable', 'prerequisite');
      else if(result.code===-1) recordBlocked('The configured test command was terminated before it finished', 'environment');
      else if(status==='blocked') recordBlocked(`The configured test command exited with code ${result.code} without a reliable test result:\n${output.trim().slice(-2000)}`, broken?'environment':'failure');
    } catch(e) { const report=String(e); run('INSERT INTO checks(ticket_id,run_id,kind,status,evidence,head_sha,base_sha) VALUES (?,?,?,?,?,?,?)',ticket.id,runId,'command','blocked',report,head,base); evidence.push(report); recordBlocked(report); }
  }
  for(const item of Array.isArray(config.http)?config.http:[]) {
    let status:'pass'|'fail'|'blocked'='blocked',report='';
    try {
      const token=item.credentialEnv?process.env[item.credentialEnv]:undefined;
      if(item.credentialEnv&&!token) throw Error(`Missing credential environment variable ${item.credentialEnv}`);
      const response=await fetch(item.url,{method:item.method||'GET',headers:token?{Authorization:`Bearer ${token}`}:{},signal:AbortSignal.timeout(15000)});
      status=response.status===Number(item.expectedStatus||200)?'pass':'fail'; report=`${item.method||'GET'} ${item.url}: HTTP ${response.status}; expected ${item.expectedStatus||200}`;
    } catch(e) {
      const reason=String(e);
      const category=classify(reason);
      report=`${item.method||'GET'} ${item.url}: ${reason}`;
      recordBlocked(report, /fetch failed/i.test(reason) ? 'environment' : category);
    }
    run('INSERT INTO checks(ticket_id,run_id,kind,status,evidence,head_sha,base_sha) VALUES (?,?,?,?,?,?,?)',ticket.id,runId,'http',status,report,head,base); evidence.push(report);
    if(status==='fail') outcome='fail';
  }
  // Unreliable verification takes precedence over a negative verdict.
  if (blocked) return { outcome: 'blocked' as const, evidence, blocked };
  return {outcome,evidence};
}
export async function pollChecks() {
  for(const ticket of rows("SELECT * FROM tickets WHERE status='test' AND flag='checks_pending'")) {
    try { const p=project(ticket), cwd=join(process.env.DATA_DIR||'./data','worktrees',`ticket-${ticket.id}`); await git(['fetch','origin',p.target_branch],cwd); const head=await git(['rev-parse','HEAD'],cwd), base=await git(['rev-parse','FETCH_HEAD'],cwd); const state=await checks(ticket,p,cwd,head,base);
      if(state==='pass') await merge(ticket,p,cwd,head,base);
      if(state==='fail') routeFailedChecks(ticket.id);
    } catch(e) {
      const error = String(e);
      const category = classify(error);
      if (category === 'environment' || category === 'quota') continue;
      failTicket(ticket.id,'test',category,error);
    }
  }
}
