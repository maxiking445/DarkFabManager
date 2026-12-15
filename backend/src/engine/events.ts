import { row, run, transaction } from '../db.ts';
import { syncAssignee } from './assignees.ts';

export { setting } from '../db.ts';

export const listeners = new Set<(event:any)=>void>();
export function publish(type:string,data:any) { for(const listener of listeners) listener({type,data}); }
export function event(runId:number,kind:string,message:string) { const result=run('INSERT INTO events(run_id,kind,message) VALUES (?,?,?)',runId,kind,message.slice(0,20000)); publish('event',{id:Number(result.lastInsertRowid),runId,kind,message}); }
export type CommentAgent={agentId?:number|null;roleKey:string;agentName?:string;roleName?:string};
/** Post a ticket comment. Pass `agent` for agent-authored comments so the identity is stored explicitly; others keep their plain label. */
export function comment(ticketId:number,author:string,body:string,agent?:CommentAgent) {
  if(agent) run("INSERT INTO comments(ticket_id,author,body,author_kind,agent_id,role_key,agent_name,role_name) VALUES (?,?,?,'agent',?,?,?,?)",ticketId,author,body,agent.agentId??null,agent.roleKey,agent.agentName??'',agent.roleName??'');
  else run("INSERT INTO comments(ticket_id,author,body,author_kind) VALUES (?,?,?,?)",ticketId,author,body,author==='User'?'human':'system');
  publish('ticket',{ticketId});
}
export function update(ticketId:number,status:string,flag='',waitReason='') {
  transaction(() => {
    const before = row('SELECT id,status,flag FROM tickets WHERE id=?',ticketId);
    // Entering another status group joins that queue at its end, so an explicit position is dropped.
    run('UPDATE tickets SET queue_order=CASE WHEN status=? THEN queue_order ELSE NULL END,status=?,flag=?,wait_reason=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',status,status,flag,waitReason,ticketId);
    syncAssignee(ticketId, undefined, before);
  });
  publish('ticket',{ticketId});
}
