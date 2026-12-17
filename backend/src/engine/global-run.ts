import { resolve } from 'node:path';
import { row, run, json, parse, transaction } from '../db.ts';
import { executeAgent } from '../agents.ts';
import { blockedServers, mcpUrl, toolActive } from '../tool-catalog.ts';
import { redact, describeError, failureReport } from '../redact.ts';
import { classify } from '../process.ts';
import { clearCooldown, deferTrial, pauseAgent, pauseMark, pauseReason, providerSucceeded } from './cooldown.ts';
import { event, publish, setting } from './events.ts';
import { providerDisabled } from './providers.ts';
import { controllers } from './run-control.ts';
import { tick } from './scheduler.ts';

/** Agent that will execute a queued global job run, resolved from the job as it was requested. */
export function globalRunAgent(record:Record<string,any>) {
  const job=parse<any>(record.snapshot,{});
  const agent=job.agent_id?row('SELECT * FROM agent_profiles WHERE id=?',job.agent_id):undefined;
  return {job,agent,provider:String(agent?.provider||'codex'),model:String(agent?.model||'')};
}

/** Why the provider of a global run cannot take it now, or undefined. */
export function providerBlock(provider:string,model:string) {
  if(providerDisabled(provider)) return {reason:`Provider ${provider} is disabled`,until:undefined,paused:false,disabled:true};
  const pause=pauseReason(provider,model);
  if(pause) return {reason:pause.reason,until:pause.until,paused:true};
  const limit=Number(parse<any>(setting('providerLimits'),{})[provider]||0);
  if(limit&&Number(row("SELECT COUNT(*) AS n FROM runs WHERE status='running' AND provider=?",provider)?.n||0)>=limit)
    return {reason:`Provider limit reached for ${provider}`,until:undefined,paused:false};
}

/** Starts a queued global run when its provider accepts work. The caller has checked for a free worker. */
export function startGlobalRun(runId:number) {
  const reserved=transaction(()=>{
    const record=row("SELECT * FROM runs WHERE id=? AND ticket_id=0 AND status='queued'",runId);
    if(!record) return;
    const target=globalRunAgent(record);
    if(providerBlock(target.provider,target.model)) return;
    run("UPDATE runs SET status='running',provider=?,model=?,started_at=CURRENT_TIMESTAMP WHERE id=?",target.provider,target.model,runId);
    return target;
  });
  if(!reserved) return false;
  publish('runner',{jobId:reserved.job.id,runId});
  void performGlobalJob(runId,reserved);
  return true;
}

async function performGlobalJob(id:number,{job,agent,provider,model}:ReturnType<typeof globalRunAgent>) {
  const permissions=parse<any>(agent?.permissions||'{}',{});
  const controller=new AbortController();
  controllers.set(id,controller);
  const mark=pauseMark();
  const request=redact(`global job "${job.title}" via ${agent?.provider||'codex'}${agent?.model?` (${agent.model})`:''}`);
  try {
    const result=await executeAgent({role:'implement',blockedTools:blockedServers(provider),provider,model,cwd:resolve(process.env.PROJECT_ROOT||process.cwd()),signal:controller.signal,timeout:60*60*1000,permissions,prompt:`You are running the scheduled global runner job "${job.title}". ${job.instructions}\n\nYou have no single project context. ${toolActive('darkfab',provider)?`Use the DarkFab Manager MCP endpoint at ${mcpUrl()} (JSON-RPC over POST) to list projects and tickets`:'The DarkFab MCP tool is not enabled for your provider; do not call it'}, then inspect the relevant GitHub repositories with the available tools. Follow the requested policy for comments, drafts, merges and approvals. Do not merge unless the job explicitly allows it. Return a structured report with every repository and action.`,log:message=>{event(id,'log',message);publish('runner',{jobId:job.id,message})}});
    if(!controller.signal.aborted) {
      if(providerSucceeded(result)) clearCooldown(provider,model,mark);
      else if(result.errorType==='quota'||classify(result.summary)==='quota') pauseAgent(provider,model,result.summary);
      else deferTrial(provider,model,mark);
    }
    run('UPDATE runs SET status=?,result=?,ended_at=CURRENT_TIMESTAMP WHERE id=?',controller.signal.aborted?'cancelled':result.outcome,json(result.outcome==='pass'?result:{...result,request}),id);
    event(id,'result',result.summary);
    if(result.outcome!=='pass') event(id,'error',failureReport(request,result));
    publish('runner',{jobId:job.id,result});
  } catch(error) {
    const raw=describeError(error), message=redact(raw);
    if(!controller.signal.aborted) {
      if(classify(raw)==='quota') pauseAgent(provider,model,message);
      else deferTrial(provider,model,mark);
    }
    run('UPDATE runs SET status=?,result=?,ended_at=CURRENT_TIMESTAMP WHERE id=?',controller.signal.aborted?'cancelled':'blocked',json({error:message,request}),id);
    event(id,'error',failureReport(request,{summary:message}));
    publish('runner',{jobId:job.id,error:message});
  } finally { controllers.delete(id); void tick(); }
}
