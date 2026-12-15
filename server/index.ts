import Fastify from 'fastify';
import cors from '@fastify/cors';
import { existsSync, readFileSync, mkdirSync, writeFileSync, appendFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { row, rows, run, json, parse, transaction, defaults, importProjectTickets } from './db.ts';
import { availability } from './agents.ts';
import { triggerJob, tick, recover, cancel, listeners, preview } from './engine.ts';
import { command } from './process.ts';
import { ensureManagedClone, managedRepoPath } from './repositories.ts';
import { setupMcp } from './mcp-setup.ts';
import { startLogin, loginStatus } from './auth.ts';
import { z } from 'zod';

const app=Fastify({logger:process.env.NODE_ENV!=='test',bodyLimit:1024*1024});
await app.register(cors,{origin:false});
function bad(reply:any,message:string,status=400) { return reply.code(status).send({error:message}); }
function params(req:any) { return Number(req.params.id); }
function ticket(id:number) { return row('SELECT * FROM tickets WHERE id=?',id); }
function settings() { return Object.fromEntries(rows('SELECT * FROM settings').map(x=>[x.key,parse(x.value,x.value)])); }
function body(req:any) { return req.body as any||{}; }
function allowedPath(path:string) { const root=resolve(process.env.PROJECT_ROOT||'/'); const value=resolve(path); return root==='/'||value===root||value.startsWith(root+'/'); }
function isManagedProject(path:string,repo:string) { return !!repo&&resolve(path)===managedRepoPath(repo); }
const projectSchema=z.object({name:z.string().trim().min(1),repo_path:z.string().optional(),github_repo:z.string().optional(),target_branch:z.string().optional(),definition:z.record(z.string(),z.unknown()).optional()});
const ticketSchema=z.object({project_id:z.number().int().positive().optional(),title:z.string().trim().min(1),description:z.string().optional(),acceptance:z.string().optional(),instructions:z.string().optional(),test_instructions:z.string().optional(),ticket_type:z.enum(['story','bugfix','feature']).optional(),desired_behavior:z.string().trim().min(1),unacceptable_behavior:z.string().trim().min(1),agent_assignments:z.record(z.string(),z.number().int().nonnegative()).optional(),review_agents:z.array(z.number().int().positive()).optional(),required_capabilities:z.record(z.string(),z.array(z.string().trim().min(1))).optional(),priority:z.number().int().min(1).max(4).optional(),role_models:z.record(z.string(),z.unknown()).optional(),check_config:z.record(z.string(),z.unknown()).optional()});
app.get('/api/health',async()=>({ok:true}));
app.get('/api/state',async()=>({projects:rows('SELECT * FROM projects ORDER BY id DESC').map(p=>({...p,definition:parse(p.definition,{})})),tickets:rows('SELECT * FROM tickets ORDER BY priority,id').map(t=>({...t,role_models:parse(t.role_models,{}),agent_assignments:parse(t.agent_assignments,{}),review_agents:parse(t.review_agents,'[]'),required_capabilities:parse(t.required_capabilities,{})})),settings:settings(),roles:rows('SELECT * FROM role_profiles'),roleCatalog:rows('SELECT * FROM role_catalog ORDER BY key'),agents:rows('SELECT * FROM agent_profiles ORDER BY id').map(a=>normalizedAgent({...a,roles:parse(a.roles||'[]',[]),enabled:Boolean(a.enabled),permissions:parse(a.permissions,{})})),jobs:rows('SELECT * FROM scheduled_jobs ORDER BY id'),runs:rows('SELECT * FROM runs ORDER BY id DESC LIMIT 100').map(r=>({...r,snapshot:parse(r.snapshot,{}),result:parse(r.result,{})}))}));
app.get('/api/providers',async()=>availability());
app.get('/api/github/repos',async(_req:any,reply)=>{try{const result=await command('gh',['repo','list','--limit','200','--json','nameWithOwner,isPrivate,description'],process.cwd(),30000);if(result.code)return bad(reply,result.stderr||'GitHub login required',401);return JSON.parse(result.stdout).map((x:any)=>({...x,localPath:managedRepoPath(x.nameWithOwner)}));}catch(e){return bad(reply,String(e),401)}});
app.post('/api/github/clone',async(req:any,reply)=>{try{const repo=String(body(req).repo||'');return {path:await ensureManagedClone(repo),repo}}catch(e){return bad(reply,String(e),502)}});
app.post('/api/login/:provider',async(req:any,reply)=>{try{return {id:startLogin(String(req.params.provider))}}catch(e){return bad(reply,String(e))}});
app.get('/api/login/:id',async(req:any,reply)=>loginStatus(String(req.params.id))||bad(reply,'Login session not found',404));
app.get('/api/inspect',async(req:any,reply)=>{
  const path=String(req.query.path||''); if(!path||!allowedPath(path)) return bad(reply,'Invalid repository path');
  const root=resolve(path),result:any={git:existsSync(join(root,'.git')),suggestions:{}};
  if(existsSync(join(root,'package.json'))) {
    try { const pkg=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
      result.suggestions={languages:'TypeScript / JavaScript',runtime:'Node.js',packageManager:existsSync(join(root,'pnpm-lock.yaml'))?'pnpm':existsSync(join(root,'yarn.lock'))?'yarn':'npm',installCommand:'npm install',startCommand:pkg.scripts?.dev?'npm run dev':pkg.scripts?.start?'npm start':'',buildCommand:pkg.scripts?.build?'npm run build':'',testCommand:pkg.scripts?.test?'npm test':''};
    } catch { result.warning='Could not parse package.json'; }
  }
  if(existsSync(join(root,'pyproject.toml'))) result.suggestions={...result.suggestions,languages:'Python',packageManager:'pip'};
  if(existsSync(join(root,'Cargo.toml'))) result.suggestions={...result.suggestions,languages:'Rust',packageManager:'cargo',buildCommand:'cargo build',testCommand:'cargo test'};
  if(existsSync(join(root,'go.mod'))) result.suggestions={...result.suggestions,languages:'Go',buildCommand:'go build ./...',testCommand:'go test ./...'};
  return result;
});
app.get('/api/projects/:id/inspect',async(req:any,reply)=>{
  const p=row('SELECT * FROM projects WHERE id=?',params(req)); if(!p) return bad(reply,'Project not found',404);
  const found:any={};
  for(const name of ['package.json','pyproject.toml','Cargo.toml','go.mod','pom.xml']) {
    const path=join(p.repo_path,name); if(existsSync(path)) found[name]=name==='package.json'?JSON.parse((await import('node:fs')).readFileSync(path,'utf8')):{present:true};
  }
  return found;
});
app.post('/api/projects/:id/initialize',async(req:any,reply)=>{
  const p=row('SELECT * FROM projects WHERE id=?',params(req)); if(!p) return bad(reply,'Project not found',404);
  if(!allowedPath(p.repo_path)||!existsSync(join(p.repo_path,'.git'))) return bad(reply,'A local Git repository is required');
  const root=join(p.repo_path,'.darkfab'); mkdirSync(join(root,'tickets'),{recursive:true});
  const definition=join(root,'project.json'); if(!isManagedProject(p.repo_path,p.github_repo)&&!existsSync(definition)) writeFileSync(definition,JSON.stringify({schemaVersion:1,name:p.name,definition:parse(p.definition,{})},null,2)+'\n');
  const exclude=join(p.repo_path,'.git','info','exclude'); mkdirSync(join(p.repo_path,'.git','info'),{recursive:true});
  const rule='/.darkfab/tickets/DF-*.json'; if(!existsSync(exclude)||!readFileSync(exclude,'utf8').split(/\r?\n/).includes(rule)) appendFileSync(exclude,`\n${rule}\n`);
  return {ok:true,path:root,imported:importProjectTickets(p.id)};
});
app.post('/api/projects/:id/analyze',async(req:any,reply)=>{
  const p=row('SELECT * FROM projects WHERE id=?',params(req));if(!p)return bad(reply,'Project not found',404);
  if(!allowedPath(p.repo_path)||!existsSync(join(p.repo_path,'.git')))return bad(reply,'A local Git repository is required');
  const definition=parse<any>(p.definition,{}),readme=['README.md','README.MD','readme.md'].map(n=>join(p.repo_path,n)).find(existsSync);
  const overview=readme?readFileSync(readme,'utf8').slice(0,12000):'';
  const modules=readdirSync(p.repo_path,{withFileTypes:true}).filter(x=>x.isDirectory()&&!x.name.startsWith('.')&&!['node_modules','vendor','dist','build','target','data','coverage'].includes(x.name)).slice(0,12).map(x=>x.name);
  const scripts=existsSync(join(p.repo_path,'package.json'))?(()=>{try{return JSON.parse(readFileSync(join(p.repo_path,'package.json'),'utf8')).scripts||{}}catch{return {}}})():{};
  const updated={...definition,repositoryOverview:overview,modules,scripts,analysisNote:'Read-only baseline from repository names and README. Review every proposed ticket before approval.'};
  run('UPDATE projects SET definition=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',json(updated),p.id);
  const root=join(p.repo_path,'.darkfab');mkdirSync(join(root,'tickets'),{recursive:true});
  if(!isManagedProject(p.repo_path,p.github_repo))writeFileSync(join(root,'project.json'),JSON.stringify({schemaVersion:1,name:p.name,definition:updated},null,2)+'\n');
  const exclude=join(p.repo_path,'.git','info','exclude'),rule='/.darkfab/tickets/DF-*.json';
  mkdirSync(join(p.repo_path,'.git','info'),{recursive:true});
  if(!existsSync(exclude)||!readFileSync(exclude,'utf8').split(/\r?\n/).includes(rule))appendFileSync(exclude,`\n${rule}\n`);
  const created:number[]=[];
  for(const name of modules) {
    const title=`Document existing ${name} behavior`;
    if(row('SELECT 1 FROM tickets WHERE project_id=? AND title=?',p.id,title))continue;
    const files=readdirSync(join(p.repo_path,name)).filter(n=>!n.startsWith('.')).slice(0,20);
    const description=`Baseline for ${name}. Found: ${files.join(', ')||'no visible files'}. Review the implementation and replace this provisional description with observed behavior.`;
    const id=run('INSERT INTO tickets(project_id,title,description,desired_behavior,unacceptable_behavior,acceptance,status) VALUES (?,?,?,?,?,?,?)',p.id,title,description,'Preserve the current user-visible behavior of this component. Record concrete examples after review.','Unintentional changes to existing behavior or public interfaces.','Document observed behavior and verify existing checks.','draft').lastInsertRowid;
    created.push(Number(id));
  }
  return {ok:true,modules,created,definition:updated};
});
app.get('/api/projects/:id/issues',async(req:any,reply)=>{const p=row('SELECT * FROM projects WHERE id=?',params(req));if(!p?.github_repo)return bad(reply,'Project has no GitHub repository');try{const result=await command('gh',['issue','list','--repo',p.github_repo,'--state','open','--limit','200','--json','number,title,body,url,labels'],p.repo_path,30000);if(result.code)return bad(reply,result.stderr||'Could not read GitHub issues',502);return JSON.parse(result.stdout);}catch(e){return bad(reply,String(e),502)}});
app.post('/api/projects/:id/import-issues',async(req:any,reply)=>{const p=row('SELECT * FROM projects WHERE id=?',params(req));if(!p?.github_repo)return bad(reply,'Project has no GitHub repository');try{const result=await command('gh',['issue','list','--repo',p.github_repo,'--state','open','--limit','200','--json','number,title,body,url'],p.repo_path,30000);if(result.code)return bad(reply,result.stderr||'Could not read GitHub issues',502);const issues=JSON.parse(result.stdout),writer=row("SELECT id FROM agent_profiles WHERE role='writer' ORDER BY id LIMIT 1"),created=[];for(const issue of issues){if(row('SELECT 1 FROM tickets WHERE project_id=? AND title=?',p.id,issue.title))continue;const id=run('INSERT INTO tickets(project_id,title,description,desired_behavior,unacceptable_behavior,acceptance,instructions,agent_assignments,status) VALUES (?,?,?,?,?,?,?,?,?)',p.id,issue.title,issue.body||'',`Resolve the behavior described by GitHub issue #${issue.number}.`,'Do not regress unrelated behavior.',`Issue: ${issue.url}`,'Story Writer: check for duplicates, normalize the story and preserve the original issue context.',json(writer?{clarify:writer.id}:{}),'draft').lastInsertRowid;created.push(Number(id));}return {created,found:issues.length,role:writer?'writer':'default'};}catch(e){return bad(reply,String(e),502)}});
app.post('/api/projects',async(req:any,reply)=>{
  const parsed=projectSchema.safeParse(body(req)); if(!parsed.success) return bad(reply,'Invalid project fields'); const b=parsed.data;
  let path:string;
  if(b.github_repo) { try { path=await ensureManagedClone(b.github_repo); } catch(e) { return bad(reply,String(e),502); } }
  else { if(!b.repo_path||!allowedPath(b.repo_path)||!existsSync(join(b.repo_path,'.git')))return bad(reply,'A local Git repository under PROJECT_ROOT is required');path=resolve(b.repo_path); }
  const saved=join(path,'.darkfab','project.json');
  const savedDefinition=existsSync(saved)?parse<any>(readFileSync(saved,'utf8'),{}).definition||{}:{};
  const definition=Object.keys(b.definition||{}).length?b.definition:savedDefinition;
  const id=run('INSERT INTO projects(name,definition,repo_path,github_repo,target_branch) VALUES (?,?,?,?,?)',b.name.trim(),json(definition||{}),path,b.github_repo||'',b.target_branch||'main').lastInsertRowid;
  return reply.code(201).send({id:Number(id),imported:importProjectTickets(Number(id))});
});
app.put('/api/projects/:id',async(req:any,reply)=>{
  const parsed=projectSchema.safeParse(body(req)),id=params(req); if(!parsed.success) return bad(reply,'Invalid project fields'); const b=parsed.data; if(!row('SELECT 1 FROM projects WHERE id=?',id)) return bad(reply,'Project not found',404);
  let path:string;
  if(b.github_repo) { try { path=await ensureManagedClone(b.github_repo); } catch(e) { return bad(reply,String(e),502); } }
  else { if(!b.repo_path||!allowedPath(b.repo_path)||!existsSync(join(b.repo_path,'.git')))return bad(reply,'A local Git repository under PROJECT_ROOT is required');path=resolve(b.repo_path); }
  const previous=row('SELECT repo_path FROM projects WHERE id=?',id)!;
  if(path!==previous.repo_path&&row('SELECT 1 FROM tickets WHERE project_id=?',id))return bad(reply,'Move ticket files before changing the repository path');
  run('UPDATE projects SET name=?,definition=?,repo_path=?,github_repo=?,target_branch=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',b.name.trim(),json(b.definition||{}),path,b.github_repo||'',b.target_branch||'main',id);
  const definitionPath=join(path,'.darkfab','project.json');
  if(!isManagedProject(path,b.github_repo||'')&&existsSync(definitionPath))writeFileSync(definitionPath,JSON.stringify({schemaVersion:1,name:b.name,definition:b.definition||{}},null,2)+'\n');
  return {ok:true};
});
app.post('/api/tickets',async(req:any,reply)=>{
  const parsed=ticketSchema.safeParse(body(req)); if(!parsed.success) return bad(reply,'Title, desired behavior and unacceptable behavior are required'); const b=parsed.data; if(!row('SELECT 1 FROM projects WHERE id=?',Number(b.project_id))) return bad(reply,'Project required');
  const id=run('INSERT INTO tickets(project_id,title,description,acceptance,instructions,test_instructions,priority,role_models,check_config,ticket_type,desired_behavior,unacceptable_behavior,agent_assignments,review_agents,required_capabilities) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',Number(b.project_id),b.title.trim(),b.description||'',b.acceptance||'',b.instructions||'',b.test_instructions||'',Number(b.priority)||2,json(b.role_models||{}),json(b.check_config||{}),b.ticket_type||'story',b.desired_behavior||'',b.unacceptable_behavior||'',json(b.agent_assignments||{}),json(b.review_agents||[]),json(b.required_capabilities||{})).lastInsertRowid;
  return reply.code(201).send({id:Number(id)});
});
app.put('/api/tickets/:id',async(req:any,reply)=>{
  const id=params(req),t=ticket(id),parsed=ticketSchema.safeParse(body(req)); if(!t) return bad(reply,'Ticket not found',404); if(!parsed.success) return bad(reply,'Title, desired behavior and unacceptable behavior are required'); const b=parsed.data;
  if(t.status==='done') return bad(reply,'Merged ticket cannot be edited');
  if(!b.title?.trim()) return bad(reply,'Title required');
  run('UPDATE tickets SET title=?,description=?,acceptance=?,instructions=?,test_instructions=?,priority=?,role_models=?,check_config=?,ticket_type=?,desired_behavior=?,unacceptable_behavior=?,agent_assignments=?,review_agents=?,required_capabilities=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE id=?',b.title.trim(),b.description||'',b.acceptance||'',b.instructions||'',b.test_instructions||'',Number(b.priority)||2,json(b.role_models||{}),json(b.check_config||{}),b.ticket_type||'story',b.desired_behavior||'',b.unacceptable_behavior||'',json(b.agent_assignments||{}),json(b.review_agents||[]),json(b.required_capabilities||{}),id);
  if(t.status!=='draft') run("UPDATE tickets SET flag='stale',wait_reason='Requirements changed during work' WHERE id=?",id);
  return {ok:true};
});
app.get('/api/tickets/:id',async(req:any,reply)=>{
  const id=params(req),t=ticket(id); if(!t) return bad(reply,'Ticket not found',404);
  return {...t,role_models:parse(t.role_models,{}),check_config:parse(t.check_config,{}),agent_assignments:parse(t.agent_assignments,{}),review_agents:parse(t.review_agents,'[]'),required_capabilities:parse(t.required_capabilities,{}),dependencies:rows('SELECT depends_on FROM dependencies WHERE ticket_id=?',id).map(x=>x.depends_on),links:rows(`SELECT t.id,t.project_id,t.title,t.status,p.name AS project_name FROM ticket_links l JOIN tickets t ON t.id=CASE WHEN l.ticket_low=? THEN l.ticket_high ELSE l.ticket_low END JOIN projects p ON p.id=t.project_id WHERE l.ticket_low=? OR l.ticket_high=? ORDER BY p.name,t.id`,id,id,id),comments:rows('SELECT * FROM comments WHERE ticket_id=? ORDER BY id',id),runs:rows('SELECT * FROM runs WHERE ticket_id=? ORDER BY id',id).map(r=>({...r,snapshot:parse(r.snapshot,{}),result:parse(r.result,{})})),checks:rows('SELECT * FROM checks WHERE ticket_id=? ORDER BY id DESC',id)};
});
app.get('/api/tickets/search',async(req:any)=>{
  const query=String((req.query as any)?.q||'').trim(),projectFilter=Number((req.query as any)?.project_id)||0,current=Number((req.query as any)?.current_project_id)||0;
  if(!query)return [];
  const like=`%${query.replace(/[\\%_]/g,'\\$&')}%`,idQuery=query.replace(/^DF-/i,''),idLike=`%${idQuery.replace(/[\\%_]/g,'\\$&')}%`;
  return rows(`SELECT t.id,t.project_id,t.title,t.status,p.name AS project_name FROM tickets t JOIN projects p ON p.id=t.project_id
    WHERE (?=0 OR t.project_id=?) AND (CAST(t.id AS TEXT) LIKE ? ESCAPE '\\' OR t.title LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\')
    ORDER BY CASE WHEN t.project_id=? THEN 0 ELSE 1 END, CASE WHEN CAST(t.id AS TEXT)=? THEN 0 ELSE 1 END, p.name,t.id LIMIT 30`,projectFilter,projectFilter,idLike,like,like,current,idQuery);
});
app.post('/api/tickets/:id/links',async(req:any,reply)=>{
  const id=params(req),other=Number(body(req).ticket_id);
  if(!ticket(id)||!Number.isInteger(other)||other<=0||!ticket(other))return bad(reply,'Ticket not found',404);
  if(id===other)return bad(reply,'A ticket cannot link to itself');
  const low=Math.min(id,other),high=Math.max(id,other);
  run('INSERT OR IGNORE INTO ticket_links(ticket_low,ticket_high) VALUES (?,?)',low,high);
  return reply.code(201).send({ok:true});
});
app.delete('/api/tickets/:id/links/:otherId',async(req:any,reply)=>{
  const id=params(req),other=Number(req.params.otherId);
  if(!ticket(id)||!Number.isInteger(other)||!ticket(other))return bad(reply,'Ticket not found',404);
  run('DELETE FROM ticket_links WHERE ticket_low=? AND ticket_high=?',Math.min(id,other),Math.max(id,other));
  return {ok:true};
});
app.put('/api/tickets/:id/dependencies',async(req:any,reply)=>{
  const id=params(req),ids=body(req).ids,current=ticket(id); if(!current||!Array.isArray(ids)||ids.some((v:any)=>!Number.isInteger(v)||v===id||ticket(v)?.project_id!==current.project_id)) return bad(reply,'Invalid dependencies');
  try { transaction(()=>{run('DELETE FROM dependencies WHERE ticket_id=?',id); for(const dep of ids) run('INSERT INTO dependencies(ticket_id,depends_on) VALUES (?,?)',id,dep);
      const cycle=row(`WITH RECURSIVE reach(x) AS (SELECT depends_on FROM dependencies WHERE ticket_id=? UNION SELECT d.depends_on FROM dependencies d JOIN reach r ON d.ticket_id=r.x) SELECT 1 AS cycle FROM reach WHERE x=? LIMIT 1`,id,id);
      if(cycle) throw Error('Dependency cycle'); });
  } catch(e) { return bad(reply,String(e)); }
  return {ok:true};
});
app.post('/api/tickets/:id/comments',async(req:any,reply)=>{
  const id=params(req),b=body(req); if(!ticket(id)||!b.body?.trim()) return bad(reply,'Ticket and comment required');
  run('INSERT INTO comments(ticket_id,author,body) VALUES (?,?,?)',id,'User',b.body.trim()); return reply.code(201).send({ok:true});
});
app.post('/api/tickets/:id/move',async(req:any,reply)=>{const id=params(req),t=ticket(id),status=String(body(req).status||'');if(!t||!['draft','ready_check','todo','progress','test','done'].includes(status))return bad(reply,'Invalid ticket move');if(status==='done')return bad(reply,'Done is controlled by verification and merge');const commentText=String(body(req).comment||'').trim();if(status==='ready_check')run("UPDATE tickets SET status='ready_check',flag='',wait_reason='',approved_revision=revision,approved_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=?",id);else run('UPDATE tickets SET status=?,flag=?,wait_reason=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',status,'',status==='todo'&&t.status==='done'?'Returned to Todo':'',id);if(commentText)run('INSERT INTO comments(ticket_id,author,body) VALUES (?,?,?)',id,'User',commentText);void tick();return {ok:true};});
app.delete('/api/tickets/:id',async(req:any,reply)=>{const id=params(req),t=ticket(id);if(!t)return bad(reply,'Ticket not found',404);if(row("SELECT 1 FROM runs WHERE ticket_id=? AND status='running'",id))return bad(reply,'Cannot delete a running ticket');transaction(()=>{run('DELETE FROM comments WHERE ticket_id=?',id);run('DELETE FROM dependencies WHERE ticket_id=? OR depends_on=?',id,id);run('DELETE FROM checks WHERE ticket_id=?',id);run('DELETE FROM runs WHERE ticket_id=?',id);run('DELETE FROM ticket_links WHERE ticket_low=? OR ticket_high=?',id,id);run('DELETE FROM tickets WHERE id=?',id)});return {ok:true};
});
app.post('/api/tickets/:id/approve',async(req:any,reply)=>{
  const id=params(req),t=ticket(id); if(!t) return bad(reply,'Ticket not found',404);
  if(t.status!=='draft') return bad(reply,'Only draft tickets can enter Ready Check');
  run("UPDATE tickets SET status='ready_check',flag='',wait_reason='',repair_count=0,approved_revision=revision,approved_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=?",id); void tick(); return {ok:true};
});
app.post('/api/tickets/:id/resume',async(req:any,reply)=>{
  const id=params(req),t=ticket(id); if(!t) return bad(reply,'Ticket not found',404);
  if(!['interrupted','cancelled','blocked','auth','quota','environment','model','approval_needed','capability','checks_failed','merge_wait','stale'].includes(t.flag)) return bad(reply,'Ticket is not resumable');
  run("UPDATE tickets SET status=CASE WHEN status='progress' THEN 'todo' ELSE status END,flag='',wait_reason='' WHERE id=?",id); void tick(); return {ok:true};
});
app.post('/api/tickets/:id/pause',async(req:any,reply)=>{const id=params(req);if(!ticket(id))return bad(reply,'Ticket not found',404);run("UPDATE tickets SET flag='paused',wait_reason='Paused by user' WHERE id=?",id);return {ok:true};});
app.get('/api/tickets/:id/instructions/:role',async(req:any,reply)=>{try{return preview(params(req),req.params.role)}catch(e){return bad(reply,String(e),404)}});
app.get('/api/runs/:id',async(req:any,reply)=>
  row('SELECT id,ticket_id,role,provider,model,status FROM runs WHERE id=?',params(req)) ?? bad(reply,'Run unavailable',404));
app.get('/api/runs/:id/events',async(req:any)=>rows('SELECT * FROM events WHERE run_id=? ORDER BY id',params(req)));
app.post('/api/runs/:id/cancel',async(req:any,reply)=>cancel(params(req))?{ok:true}:bad(reply,'Run is not active',404));
const agentSchema=z.object({name:z.string().trim().min(1).max(80),role:z.string().trim().max(40).optional(),roles:z.array(z.string().trim().min(1).max(40)).default([]),provider:z.enum(['','codex','claude','ollama']),model:z.string().max(100).default(''),avatar:z.enum(['fox','owl','wolf','cat','bear','rabbit','otter','raven']).default('fox'),instructions:z.string().default(''),capabilities:z.string().default(''),permissions:z.record(z.string(),z.unknown()).optional(),enabled:z.union([z.boolean(),z.number()]).default(true),thinking_level:z.enum(['low','medium','high','xhigh']).default('medium')});
function normalizedAgent(value:any){const roles=[...new Set([...(value.roles||[]),...(value.role?[value.role]:[])])];return {...value,role:roles[0]||'',roles};}
app.post('/api/agents',async(req:any,reply)=>{const parsed=agentSchema.safeParse(body(req));if(!parsed.success)return bad(reply,'Invalid agent profile');const a=normalizedAgent(parsed.data);const id=run('INSERT INTO agent_profiles(name,role,provider,model,avatar,instructions,capabilities,permissions,roles,enabled,thinking_level) VALUES (?,?,?,?,?,?,?,?,?,?,?)',a.name,a.role,a.provider,a.model,a.avatar,a.instructions,a.capabilities,json(a.permissions||{}),json(a.roles),a.enabled===false||a.enabled===0?0:1,a.thinking_level).lastInsertRowid;return reply.code(201).send({id:Number(id)});});
app.put('/api/agents/:id',async(req:any,reply)=>{const parsed=agentSchema.safeParse(body(req));if(!parsed.success)return bad(reply,'Invalid agent profile');if(!row('SELECT 1 FROM agent_profiles WHERE id=?',params(req)))return bad(reply,'Agent not found',404);const a=normalizedAgent(parsed.data);run('UPDATE agent_profiles SET name=?,role=?,provider=?,model=?,avatar=?,instructions=?,capabilities=?,permissions=?,roles=?,enabled=?,thinking_level=? WHERE id=?',a.name,a.role,a.provider,a.model,a.avatar,a.instructions,a.capabilities,json(a.permissions||{}),json(a.roles),a.enabled===false||a.enabled===0?0:1,a.thinking_level,params(req));return {ok:true};});
app.post('/api/mcp/setup',async(req:any,reply)=>{const provider=body(req).provider;if(!['codex','claude'].includes(provider))return bad(reply,'Unsupported provider');return setupMcp(provider);});
const jobSchema=z.object({project_id:z.number().int().positive().nullable().optional(),agent_id:z.number().int().positive().nullable().optional(),scope:z.enum(['project','global']).default('project'),title:z.string().trim().min(1),instructions:z.string().trim().min(1),utc_time:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),timezone:z.string().default('UTC').refine(value=>{try{new Intl.DateTimeFormat('en-US',{timeZone:value});return true}catch{return false}}),enabled:z.union([z.boolean(),z.number()]).optional()});
app.post('/api/jobs/:id/run',async(req:any,reply)=>{
  const result=triggerJob(params(req));
  if('error' in result && result.error)return bad(reply,result.error,result.status);
  return reply.code(202).send(result);
});
app.post('/api/jobs',async(req:any,reply)=>{const parsed=jobSchema.safeParse(body(req));if(!parsed.success)return bad(reply,'Invalid schedule');const j=parsed.data;if(j.scope==='project'&&!j.project_id)return bad(reply,'Project required for project scope');if(j.project_id&&!row('SELECT 1 FROM projects WHERE id=?',j.project_id)||j.agent_id&&!row('SELECT 1 FROM agent_profiles WHERE id=?',j.agent_id))return bad(reply,'Project or agent not found');const id=run('INSERT INTO scheduled_jobs(project_id,agent_id,title,instructions,utc_time,timezone,enabled,scope) VALUES (?,?,?,?,?,?,?,?)',j.project_id??null,j.agent_id??null,j.title,j.instructions,j.utc_time,j.timezone,j.enabled===false||j.enabled===0?0:1,j.scope);return reply.code(201).send({id:Number(id.lastInsertRowid)});});
app.put('/api/jobs/:id',async(req:any,reply)=>{const parsed=jobSchema.safeParse(body(req));if(!parsed.success)return bad(reply,'Invalid schedule');const j=parsed.data;if(!row('SELECT 1 FROM scheduled_jobs WHERE id=?',params(req)))return bad(reply,'Schedule not found',404);run('UPDATE scheduled_jobs SET project_id=?,agent_id=?,title=?,instructions=?,utc_time=?,timezone=?,enabled=?,scope=? WHERE id=?',j.project_id??null,j.agent_id??null,j.title,j.instructions,j.utc_time,j.timezone,j.enabled===false||j.enabled===0?0:1,j.scope,params(req));return {ok:true};});
app.get('/mcp',async()=>({name:'DarkFab Manager',version:'1.0',transport:'streamable-http',message:'Use POST /mcp for JSON-RPC tools'}));
app.post('/mcp',async(req:any,reply)=>{const message=body(req),id=message.id??null;const result=(value:any)=>reply.send({jsonrpc:'2.0',id,result:value});try{if(message.method==='initialize')return result({protocolVersion:'2025-03-26',serverInfo:{name:'DarkFab Manager',version:'1.0'},capabilities:{tools:{}}});if(message.method==='notifications/initialized')return reply.code(204).send();if(message.method==='tools/list')return result({tools:[{name:'list_projects',description:'List DarkFab projects',inputSchema:{type:'object',properties:{}}},{name:'list_tickets',description:'List tickets, optionally by project',inputSchema:{type:'object',properties:{project_id:{type:'number'}}}},{name:'create_ticket',description:'Create a draft ticket for an existing project',inputSchema:{type:'object',required:['project_id','title','desired_behavior','unacceptable_behavior'],properties:{project_id:{type:'number'},title:{type:'string'},description:{type:'string'},desired_behavior:{type:'string'},unacceptable_behavior:{type:'string'},acceptance:{type:'string'}}}},{name:'create_schedule',description:'Create a project or global scheduled runner job',inputSchema:{type:'object',required:['title','instructions','utc_time'],properties:{project_id:{type:'number'},scope:{type:'string',enum:['project','global']},title:{type:'string'},instructions:{type:'string'},utc_time:{type:'string'},timezone:{type:'string'}}}}]});if(message.method==='tools/call'){const name=message.params?.name,args=message.params?.arguments||{};if(name==='list_projects')return result({content:[{type:'text',text:JSON.stringify(rows('SELECT id,name,repo_path,github_repo,target_branch FROM projects'))}]});if(name==='list_tickets')return result({content:[{type:'text',text:JSON.stringify(args.project_id?rows('SELECT id,project_id,title,status,flag FROM tickets WHERE project_id=?',Number(args.project_id)):rows('SELECT id,project_id,title,status,flag FROM tickets'))}]});if(name==='create_ticket'){const parsed=ticketSchema.safeParse({...args,project_id:Number(args.project_id)});if(!parsed.success)throw Error('Invalid ticket fields');const t=parsed.data,id2=run('INSERT INTO tickets(project_id,title,description,desired_behavior,unacceptable_behavior,acceptance) VALUES (?,?,?,?,?,?)',Number(t.project_id),t.title,t.description||'',t.desired_behavior,t.unacceptable_behavior,t.acceptance||'').lastInsertRowid;return result({content:[{type:'text',text:JSON.stringify({id:Number(id2),status:'draft'})}]});}if(name==='create_schedule'){const j=jobSchema.parse({...args,scope:args.scope||'global',project_id:args.project_id||null});const id2=run('INSERT INTO scheduled_jobs(project_id,title,instructions,utc_time,timezone,enabled,scope) VALUES (?,?,?,?,?,?,?)',j.project_id??null,j.title,j.instructions,j.utc_time,j.timezone,1,j.scope).lastInsertRowid;return result({content:[{type:'text',text:JSON.stringify({id:Number(id2)})}]});}throw Error('Unknown MCP tool');}throw Error('Unsupported MCP method');}catch(e){return reply.send({jsonrpc:'2.0',id,error:{code:-32603,message:String(e)}})}});
app.post('/api/roles/catalog',async(req:any,reply)=>{const key=String(body(req).key||'').trim().toLowerCase().replace(/[^a-z0-9_-]+/g,'-');const name=String(body(req).name||'').trim();if(!key||!name)return bad(reply,'Role name required');run('INSERT OR REPLACE INTO role_catalog(key,name,icon) VALUES (?,?,?)',key,name,String(body(req).icon||'✦'));run('INSERT OR IGNORE INTO role_profiles(role,project_id,instructions) VALUES (?,0,?)',key,'Define the responsibilities and quality bar for this role.');return {key,name};});
app.put('/api/roles/:role/:project',async(req:any,reply)=>{const {role,project}=req.params; if(!/^[a-z0-9_-]+$/.test(role)||typeof body(req).instructions!=='string')return bad(reply,'Invalid role');run('INSERT OR IGNORE INTO role_catalog(key,name,icon) VALUES (?,?,?)',role,role,'✦');run('INSERT INTO role_profiles(role,project_id,instructions) VALUES (?,?,?) ON CONFLICT(role,project_id) DO UPDATE SET instructions=excluded.instructions',role,Number(project),body(req).instructions);return {ok:true};});
app.post('/api/roles/:role/:project/reset',async(req:any,reply)=>{const {role,project}=req.params;if(!row('SELECT 1 FROM role_catalog WHERE key=?',role))return bad(reply,'Invalid role');if(Number(project)===0)run('UPDATE role_profiles SET instructions=? WHERE role=? AND project_id=0',defaults[role]||'Define the responsibilities and quality bar for this role.',role);else run('DELETE FROM role_profiles WHERE role=? AND project_id=?',role,Number(project));return {ok:true};});
app.put('/api/settings',async(req:any,reply)=>{const b=body(req);for(const [key,value] of Object.entries(b)){if(!['paused','limits','providerLimits','autoRetryQuota','retryMinutes','agentPermissions','role:clarify','role:implement','role:test','role:review','role:ux'].includes(key))return bad(reply,'Invalid setting');run('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',key,json(value));}void tick();return {ok:true};});
app.get('/api/events',async(_req,reply)=>{
  reply.hijack(); reply.raw.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'});
  const listener=(data:any)=>reply.raw.write(`data: ${JSON.stringify(data)}\n\n`); listeners.add(listener);
  const heartbeat=setInterval(()=>reply.raw.write(': keepalive\n\n'),20000);
  reply.raw.on('close',()=>{clearInterval(heartbeat);listeners.delete(listener)});
});
const dist=resolve('dist');
app.get('/',async(_req,reply)=>reply.type('text/html').send((await import('node:fs')).readFileSync(join(dist,'index.html'))));
app.get('/*',async(req:any,reply)=>{const path=resolve(dist,'.'+req.url);if(!path.startsWith(dist+'/')||!existsSync(path))return bad(reply,'Not found',404);const ext=path.split('.').at(-1);reply.type(({js:'application/javascript',css:'text/css',svg:'image/svg+xml',png:'image/png'} as any)[ext||'']||'application/octet-stream');return reply.send((await import('node:fs')).createReadStream(path));});
if(process.env.NODE_ENV!=='test') {
  recover(); setInterval(()=>void tick(),5000); void tick();
  await app.listen({host:process.env.HOST||'127.0.0.1',port:Number(process.env.PORT)||3000});
}
export { app };
