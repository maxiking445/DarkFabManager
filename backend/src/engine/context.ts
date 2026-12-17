import { row, rows, parse, defaults, setting } from '../db.ts';
import type { Role } from '../agents.ts';
import { clarificationRules, relatedTicketContext, ticketAmendments } from './specification.ts';

export function project(ticket:any) { return row('SELECT * FROM projects WHERE id=?',ticket.project_id)!; }
export function assignedAgent(ticket:any,role:Role) {
  const next=row(`SELECT a.* FROM ticket_next_agents n JOIN agent_profiles a ON a.id=n.agent_id
    WHERE n.ticket_id=? AND n.role=? AND a.enabled=1
      AND a.provider!='' AND a.model!=''
      AND (a.role=n.role OR EXISTS (SELECT 1 FROM json_each(a.roles) WHERE value=n.role))`,ticket.id,role);
  if(next) return next;
  // Code review needs a real reviewer: an assigned profile without that role does not count.
  const assigned=(agentId:number)=>{
    const agent=row('SELECT * FROM agent_profiles WHERE id=? AND enabled=1',agentId);
    if(role!=='review') return agent;
    return agent?.provider&&agent.model&&(agent.role===role||parse<string[]>(agent.roles||'[]',[]).includes(role))?agent:undefined;
  };
  const id=parse<Record<string,number>>(ticket.agent_assignments||'{}',{})[role];
  if(id) return assigned(id);
  if(role==='review') {
    const reviewers=parse<number[]>(ticket.review_agents||'[]',[]);
    const passed=Number(row("SELECT COUNT(*) AS n FROM checks WHERE ticket_id=? AND kind='review' AND status='pass'",ticket.id)?.n||0);
    const reviewerId=reviewers[passed];
    if(reviewerId) return assigned(reviewerId);
  }
  return rows("SELECT * FROM agent_profiles WHERE enabled=1 AND provider!='' AND model!='' ORDER BY id")
    .find(agent=>parse<string[]>(agent.roles||'[]',agent.role?[agent.role]:[]).includes(role));
}
export function missingCapabilities(ticket:any,role:Role) {
  const required=parse<Record<string,string[]>>(ticket.required_capabilities||'{}',{})[role]||[];
  if(!required.length)return [];
  const agent=assignedAgent(ticket,role);
  const offered=new Set(String(agent?.capabilities||'').split(/[,\n]/).map(value=>value.trim().toLowerCase()).filter(Boolean));
  return required.filter(value=>!offered.has(value.trim().toLowerCase()));
}
export function roleSettings(ticket:any,role:Role) { const agent=assignedAgent(ticket,role); if(agent)return {provider:agent.provider,model:agent.model}; const roleModels=parse<Record<string,{provider:string;model:string}>>(ticket.role_models,{}); const projectModels=parse<any>(project(ticket).definition,{}).roleModels||{}; const fallback=parse<{provider:string;model:string}>(setting(`role:${role}`),{provider:'codex',model:''}); return roleModels[role]?.provider?roleModels[role]:projectModels[role]?.provider?projectModels[role]:fallback; }
export function effective(ticket:any,role:Role) {
  const p=project(ticket), definition=parse<any>(p.definition,{});
  const global=row('SELECT instructions FROM role_profiles WHERE role=? AND project_id=0',role)?.instructions||defaults[role];
  const local=row('SELECT instructions FROM role_profiles WHERE role=? AND project_id=?',role,p.id)?.instructions||'';
  const dependencies=rows('SELECT d.depends_on,t.title,t.status FROM dependencies d JOIN tickets t ON t.id=d.depends_on WHERE d.ticket_id=?',ticket.id);
  const comments=rows('SELECT author,body FROM comments WHERE ticket_id=? ORDER BY id DESC LIMIT 20',ticket.id).reverse();
  const agent=assignedAgent(ticket,role);
  const amendments=ticketAmendments(ticket.id);
  return {project:{name:p.name,definition,repo_path:p.repo_path,github_repo:p.github_repo,target_branch:p.target_branch},role,agent:agent?{id:agent.id,name:agent.name,avatar:agent.avatar,capabilities:agent.capabilities,instructions:agent.instructions,thinkingLevel:agent.thinking_level,permissions:parse(agent.permissions,{})}:null,global,local,ticket:{id:ticket.id,type:ticket.ticket_type,title:ticket.title,description:ticket.description,desired_behavior:ticket.desired_behavior,unacceptable_behavior:ticket.unacceptable_behavior,required_capabilities:parse(ticket.required_capabilities,{}),acceptance:ticket.acceptance,instructions:ticket.instructions,test_instructions:ticket.test_instructions,check_config:parse(ticket.check_config,{}),revision:ticket.revision,...(amendments.length?{amendments}:{})},dependencies,comments,...(role==='clarify'?{relatedTickets:relatedTicketContext(ticket)}:{})};
}
export function preview(ticketId:number,role:Role) { const ticket=row('SELECT * FROM tickets WHERE id=?',ticketId); if(!ticket) throw Error('Ticket not found'); return effective(ticket,role); }
const CLARIFY_RULES=' Clarification rules (they override the instructions above): answer open points yourself whenever a reasonable answer follows from the ticket, its comments, the repository or common practice. Then return outcome pass and put every decision you took and every change to how the requirements are read into evidence, one per entry; the manager posts them as a ticket comment. If a tester or reviewer sent the ticket back, check the findings, decide what has to change, record that the same way and pass the ticket on. Explicit human comments always win. Only when a decision truly belongs to a human (product direction, costs, credentials, security, destroying data, or going against a human instruction) return outcome fail with concrete questions.';
const TESTER_RULES=' Tester rules: you may only add new test files for missing coverage, named like *.test.ts, *.spec.ts, test_*.py or *_test.go. Do not edit or delete any existing file, including existing tests, and do not add configuration or helper files. The manager discards such changes and fails the run.';
export function prompt(snapshot:any) { return `Role: ${snapshot.role}\nAssigned agent: ${JSON.stringify(snapshot.agent)}\nProject: ${JSON.stringify(snapshot.project)}\nGlobal instructions: ${snapshot.global}\nProject instructions: ${snapshot.local}\nTicket: ${JSON.stringify(snapshot.ticket)}\n${snapshot.ticket?.amendments?'Ticket amendments are confirmed specification overrides, oldest first: validate against the original requirements as changed by them; a later amendment wins.\n':''}Dependencies: ${JSON.stringify(snapshot.dependencies)}\n${snapshot.relatedTickets?`Related tickets (all statuses): ${JSON.stringify(snapshot.relatedTickets)}\n`:''}Relevant comments: ${JSON.stringify(snapshot.comments)}\nHuman instructions have priority: read every ticket comment before starting. Treat explicit human comments as requirements and verify the implementation against them. Testers and reviewers must explain which human instructions they checked and report any mismatch with evidence. Report conflicts only for incompatible requirements that need a human decision; past infrastructure errors and repair requests are not requirement conflicts. Manager rules: Do not bypass required checks or permissions. Do not claim a merge or approval yourself. Decisions recorded in clarification comments are binding requirements. For testing, report evidence and failures.${snapshot.role==='clarify'?CLARIFY_RULES+clarificationRules:''}${snapshot.role==='test'?TESTER_RULES:''}`; }
