import { row, run } from '../db.ts';

export const listeners = new Set<(event:any)=>void>();
export function publish(type:string,data:any) { for(const listener of listeners) listener({type,data}); }
export function event(runId:number,kind:string,message:string) { const result=run('INSERT INTO events(run_id,kind,message) VALUES (?,?,?)',runId,kind,message.slice(0,20000)); publish('event',{id:Number(result.lastInsertRowid),runId,kind,message}); }
export function comment(ticketId:number,author:string,body:string) { run('INSERT INTO comments(ticket_id,author,body) VALUES (?,?,?)',ticketId,author,body); publish('ticket',{ticketId}); }
export function update(ticketId:number,status:string,flag='',waitReason='') { run('UPDATE tickets SET status=?,flag=?,wait_reason=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',status,flag,waitReason,ticketId); publish('ticket',{ticketId}); }
export function setting(key:string) { return row('SELECT value FROM settings WHERE key=?',key)?.value||''; }
