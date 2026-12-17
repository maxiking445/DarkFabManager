import { row, rows, parse, defaults, setting } from '../db.ts';
import type { Role } from '../agents.ts';
import { selectAgent, unavailableReason } from './selection.ts';

export function project(ticket:any) { return row('SELECT * FROM projects WHERE id=?',ticket.project_id)!; }
export function assignedAgent(ticket:any,role:Role) { return selectAgent(ticket,role).agent; }
export function missingCapabilities(ticket:any,role:Role) { return selectAgent(ticket,role).missing; }
/** Model configured on the ticket, project or settings; used when no agent profile covers the role. */
function configuredModel(ticket:any,role:Role): {provider:string;model:string}|undefined {
  const roleModels=parse<Record<string,{provider:string;model:string}>>(ticket.role_models,{}); const projectModels=parse<any>(project(ticket).definition,{}).roleModels||{}; const global=parse<{provider:string;model:string}|undefined>(setting(`role:${role}`),undefined);
  return [roleModels[role],projectModels[role],global].find(entry=>entry?.provider);
}
export function roleSettings(ticket:any,role:Role,agent=assignedAgent(ticket,role)): {provider:string;model:string} {
  if(agent)return {provider:agent.provider,model:agent.model};
  return configuredModel(ticket,role)??{provider:'codex',model:''};
}
/** Who takes the next run of a role, on which provider, or why the ticket has to wait. */
export function assignment(ticket:any,role:Role,claimed?:ReadonlySet<number>) {
  const selection=selectAgent(ticket,role,claimed);
  const settings=roleSettings(ticket,role,selection.agent);
  // Without any agent profile for the role, an explicitly configured model still works.
  const reason=selection.noProfile&&!selection.missing.length&&configuredModel(ticket,role)?unavailableReason(settings.provider,settings.model):selection.reason;
  return {...selection,...settings,reason};
}
export function effective(ticket:any,role:Role,agent=assignedAgent(ticket,role)) {
  const p=project(ticket), definition=parse<any>(p.definition,{});
  const global=row('SELECT instructions FROM role_profiles WHERE role=? AND project_id=0',role)?.instructions||defaults[role];
  const local=row('SELECT instructions FROM role_profiles WHERE role=? AND project_id=?',role,p.id)?.instructions||'';
  const dependencies=rows('SELECT d.depends_on,t.title,t.status FROM dependencies d JOIN tickets t ON t.id=d.depends_on WHERE d.ticket_id=?',ticket.id);
  const comments=rows('SELECT author,body FROM comments WHERE ticket_id=? ORDER BY id DESC LIMIT 20',ticket.id).reverse();
  return {project:{name:p.name,definition,repo_path:p.repo_path,github_repo:p.github_repo,target_branch:p.target_branch},role,agent:agent?{id:agent.id,name:agent.name,avatar:agent.avatar,capabilities:agent.capabilities,instructions:agent.instructions,thinkingLevel:agent.thinking_level,permissions:parse(agent.permissions,{})}:null,global,local,ticket:{id:ticket.id,type:ticket.ticket_type,title:ticket.title,description:ticket.description,desired_behavior:ticket.desired_behavior,unacceptable_behavior:ticket.unacceptable_behavior,required_capabilities:parse(ticket.required_capabilities,{}),acceptance:ticket.acceptance,instructions:ticket.instructions,test_instructions:ticket.test_instructions,check_config:parse(ticket.check_config,{}),revision:ticket.revision},dependencies,comments};
}
export function preview(ticketId:number,role:Role) { const ticket=row('SELECT * FROM tickets WHERE id=?',ticketId); if(!ticket) throw Error('Ticket not found'); return effective(ticket,role); }
const CLARIFY_RULES=' Clarification rules (they override the instructions above): answer open points yourself whenever a reasonable answer follows from the ticket, its comments, the repository or common practice. Then return outcome pass and put every decision you took and every change to how the requirements are read into evidence, one per entry; the manager posts them as a ticket comment. If a tester or reviewer sent the ticket back, check the findings, decide what has to change, record that the same way and pass the ticket on. Explicit human comments always win. Only when a decision truly belongs to a human (product direction, costs, credentials, security, destroying data, or going against a human instruction) return outcome fail with concrete questions.';
export function prompt(snapshot:any) { return `Role: ${snapshot.role}\nAssigned agent: ${JSON.stringify(snapshot.agent)}\nProject: ${JSON.stringify(snapshot.project)}\nGlobal instructions: ${snapshot.global}\nProject instructions: ${snapshot.local}\nTicket: ${JSON.stringify(snapshot.ticket)}\nDependencies: ${JSON.stringify(snapshot.dependencies)}\nRelevant comments: ${JSON.stringify(snapshot.comments)}\nHuman instructions have priority: read every ticket comment before starting. Treat explicit human comments as requirements and verify the implementation against them. Testers and reviewers must explain which human instructions they checked and report any mismatch with evidence. Report conflicts only for incompatible requirements that need a human decision; past infrastructure errors and repair requests are not requirement conflicts. Manager rules: Do not bypass required checks or permissions. Do not claim a merge or approval yourself. Decisions recorded in clarification comments are binding requirements. For testing, report evidence and failures.${snapshot.role==='clarify'?CLARIFY_RULES:''}`; }
