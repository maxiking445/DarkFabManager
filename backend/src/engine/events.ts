import { row, run, transaction } from '../db.ts';
import { needsAttention, syncAssignee } from './assignees.ts';
import { rememberFailure } from './notifications.ts';
import { redact } from '../redact.ts';

export { setting } from '../db.ts';

export const listeners = new Set<(event:any)=>void>();
export function publish(type:string,data:any) { for(const listener of listeners) listener({type,data}); }
export function event(runId:number,kind:string,raw:string) { const message=redact(raw).slice(0,20000); const result=run('INSERT INTO events(run_id,kind,message) VALUES (?,?,?)',runId,kind,message); publish('event',{id:Number(result.lastInsertRowid),runId,kind,message}); }
export type CommentAgent={agentId?:number|null;roleKey:string;agentName?:string;roleName?:string};
/** Post a ticket comment. Pass `agent` for agent-authored comments so the identity is stored explicitly; others keep their plain label. */
export function comment(ticketId:number,author:string,text:string,agent?:CommentAgent) {
  const body=author==='User'?text:redact(text);
  const inserted=agent
    ? run("INSERT INTO comments(ticket_id,author,body,author_kind,agent_id,role_key,agent_name,role_name) VALUES (?,?,?,'agent',?,?,?,?)",ticketId,author,body,agent.agentId??null,agent.roleKey,agent.agentName??'',agent.roleName??'')
    : run("INSERT INTO comments(ticket_id,author,body,author_kind) VALUES (?,?,?,?)",ticketId,author,body,author==='User'?'human':'system');
  publish('ticket',{ticketId});
  return Number(inserted.lastInsertRowid);
}
/** `retry` marks a flag that is cleared only to try again, which does not resolve an open failure. */
export function update(ticketId:number,status:string,flag='',reason='',retryAt='',retry=false) {
  const waitReason=redact(reason);
  transaction(() => {
    const before = row('SELECT * FROM tickets WHERE id=?',ticketId);
    // Clearing a flag that waited for a human resolves it; any other change keeps an open failure.
    if(!retry&&!flag&&before&&needsAttention(before)) run("UPDATE tickets SET failure='' WHERE id=?",ticketId);
    else rememberFailure(ticketId);
    run('UPDATE tickets SET status=?,flag=?,wait_reason=?,retry_at=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',status,flag,waitReason,retryAt,ticketId);
    // The retry budget starts over once the ticket has really moved on.
    const advanced=status==='done'||status==='draft'||(status==='test'&&before?.status!=='test')||(status==='todo'&&before?.status==='ready_check');
    if(advanced) run('UPDATE tickets SET retry_count=0 WHERE id=?',ticketId);
    syncAssignee(ticketId, undefined, before);
  });
  publish('ticket',{ticketId});
}
