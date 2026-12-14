import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const file = join(process.env.DATA_DIR || './data', 'manager.sqlite');
mkdirSync(dirname(file), { recursive: true });
export const db = new DatabaseSync(file);
// Ticket requirements live in repository files. Legacy foreign keys refer to the
// removed on-disk tickets table, so ticket references are validated by the API.
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=OFF;');

const migrations = [
  `CREATE TABLE projects (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, definition TEXT NOT NULL DEFAULT '{}',
    repo_path TEXT NOT NULL, github_repo TEXT NOT NULL DEFAULT '', target_branch TEXT NOT NULL DEFAULT 'main',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE tickets (
    id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '', acceptance TEXT NOT NULL DEFAULT '', instructions TEXT NOT NULL DEFAULT '',
    test_instructions TEXT NOT NULL DEFAULT '', priority INTEGER NOT NULL DEFAULT 2,
    status TEXT NOT NULL DEFAULT 'draft', flag TEXT NOT NULL DEFAULT '', wait_reason TEXT NOT NULL DEFAULT '',
    role_models TEXT NOT NULL DEFAULT '{}', revision INTEGER NOT NULL DEFAULT 1,
    approved_revision INTEGER, branch TEXT NOT NULL DEFAULT '', pr_number INTEGER, pr_url TEXT NOT NULL DEFAULT '',
    repair_count INTEGER NOT NULL DEFAULT 0, approved_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE dependencies (ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    depends_on INTEGER NOT NULL REFERENCES tickets(id), PRIMARY KEY(ticket_id, depends_on));
  CREATE TABLE comments (id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    author TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE role_profiles (role TEXT NOT NULL, project_id INTEGER NOT NULL DEFAULT 0,
    instructions TEXT NOT NULL, PRIMARY KEY(role, project_id));
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE runs (id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id),
    role TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'queued',
    snapshot TEXT NOT NULL, result TEXT NOT NULL DEFAULT '{}', worktree TEXT NOT NULL DEFAULT '',
    head_sha TEXT NOT NULL DEFAULT '', base_sha TEXT NOT NULL DEFAULT '', started_at TEXT, ended_at TEXT);
  CREATE TABLE events (id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES runs(id),
    kind TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE checks (id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id),
    run_id INTEGER REFERENCES runs(id), kind TEXT NOT NULL, status TEXT NOT NULL, evidence TEXT NOT NULL DEFAULT '',
    head_sha TEXT NOT NULL DEFAULT '', base_sha TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
  CREATE INDEX tickets_queue ON tickets(status, priority, approved_at);
  CREATE INDEX runs_ticket ON runs(ticket_id, id);
  CREATE INDEX events_run ON events(run_id, id);`,
  `ALTER TABLE tickets ADD COLUMN check_config TEXT NOT NULL DEFAULT '{}';`
];
db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');
for (let i = 0; i < migrations.length; i++) {
  if (!db.prepare('SELECT 1 FROM schema_migrations WHERE version=?').get(i + 1)) {
    db.exec('BEGIN');
    try { db.exec(migrations[i]); db.prepare('INSERT INTO schema_migrations(version) VALUES (?)').run(i + 1); db.exec('COMMIT'); }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
}

const dataDir=process.env.DATA_DIR||'./data';
const ticketColumns=['id','project_id','title','description','acceptance','instructions','test_instructions','priority','role_models','check_config','ticket_type','desired_behavior','unacceptable_behavior','agent_assignments'];
const runtimeColumns=['status','flag','wait_reason','revision','approved_revision','branch','pr_number','pr_url','repair_count','approved_at','created_at','updated_at','retry_at','retry_count'];
function ticketPaths(project:any,id:number) { return {spec:join(project.repo_path,'.darkfab','tickets',`DF-${id}.json`),state:join(dataDir,'ticket-state',`DF-${id}.json`)}; }
function writeIfChanged(path:string,value:string) { if(existsSync(path)&&readFileSync(path,'utf8')===value)return; mkdirSync(dirname(path),{recursive:true}); const temp=`${path}.${process.pid}.tmp`; writeFileSync(temp,value); renameSync(temp,path); }
function persistTicket(ticket:any,dependencies:number[]) {
  const project=db.prepare('SELECT * FROM projects WHERE id=?').get(ticket.project_id) as any;
  if(!project)throw Error(`Project ${ticket.project_id} missing for ticket ${ticket.id}`);
  const paths=ticketPaths(project,ticket.id),spec:any={schemaVersion:1};
  for(const key of ticketColumns) spec[key]=ticket[key]??(key==='ticket_type'?'story':key==='desired_behavior'||key==='unacceptable_behavior'?'':key==='agent_assignments'?'{}':null);
  spec.role_models=JSON.parse(spec.role_models||'{}'); spec.check_config=JSON.parse(spec.check_config||'{}'); spec.agent_assignments=JSON.parse(spec.agent_assignments||'{}'); spec.dependencies=dependencies;
  const state:any={}; for(const key of runtimeColumns) state[key]=ticket[key]??(key==='retry_at'?'':key==='retry_count'?0:null);
  writeIfChanged(paths.spec,JSON.stringify(spec,null,2)+'\n');
  writeIfChanged(paths.state,JSON.stringify(state,null,2)+'\n');
}
if(!db.prepare('SELECT 1 FROM schema_migrations WHERE version=3').get()) {
  const old=db.prepare('SELECT * FROM tickets').all() as any[];
  for(const ticket of old) {
    const dependencies=(db.prepare('SELECT depends_on FROM dependencies WHERE ticket_id=?').all(ticket.id) as any[]).map(x=>x.depends_on);
    persistTicket(ticket,dependencies);
  }
  db.exec('BEGIN');
  try { db.exec('DROP TABLE tickets'); db.prepare('INSERT INTO schema_migrations(version) VALUES (3)').run(); db.exec('COMMIT'); }
  catch(error) { db.exec('ROLLBACK'); throw error; }
}
db.exec(`CREATE TEMP TABLE tickets (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '', acceptance TEXT NOT NULL DEFAULT '', instructions TEXT NOT NULL DEFAULT '',
  test_instructions TEXT NOT NULL DEFAULT '', priority INTEGER NOT NULL DEFAULT 2, role_models TEXT NOT NULL DEFAULT '{}',
  check_config TEXT NOT NULL DEFAULT '{}', ticket_type TEXT NOT NULL DEFAULT 'story',
  desired_behavior TEXT NOT NULL DEFAULT '', unacceptable_behavior TEXT NOT NULL DEFAULT '', agent_assignments TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'draft', flag TEXT NOT NULL DEFAULT '', wait_reason TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1, approved_revision INTEGER, branch TEXT NOT NULL DEFAULT '',
  pr_number INTEGER, pr_url TEXT NOT NULL DEFAULT '', repair_count INTEGER NOT NULL DEFAULT 0,
  approved_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  retry_at TEXT NOT NULL DEFAULT '', retry_count INTEGER NOT NULL DEFAULT 0
); CREATE INDEX temp.tickets_queue ON tickets(status,priority,approved_at);`);
for(const project of db.prepare('SELECT * FROM projects').all() as any[]) {
  const dir=join(project.repo_path,'.darkfab','tickets'); if(!existsSync(dir))continue;
  for(const name of readdirSync(dir).filter(x=>/^DF-\d+\.json$/.test(x))) {
    const spec=JSON.parse(readFileSync(join(dir,name),'utf8'));
    const statePath=ticketPaths(project,Number(spec.id)).state;
    const state=existsSync(statePath)?JSON.parse(readFileSync(statePath,'utf8')):{};
    const item={retry_at:'',retry_count:0,...spec,...state,project_id:project.id};
    item.role_models=JSON.stringify(spec.role_models||{}); item.check_config=JSON.stringify(spec.check_config||{}); item.agent_assignments=JSON.stringify(spec.agent_assignments||{});
    const columns=[...ticketColumns,...runtimeColumns];
    db.prepare(`INSERT INTO temp.tickets(${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`).run(...columns.map(key=>item[key]??null));
    // Files are authoritative for requirements and dependency links.
    db.prepare('DELETE FROM dependencies WHERE ticket_id=?').run(spec.id);
    for(const dep of spec.dependencies||[]) db.prepare('INSERT OR IGNORE INTO dependencies(ticket_id,depends_on) VALUES (?,?)').run(spec.id,dep);
  }
}
db.exec(`CREATE TABLE IF NOT EXISTS agent_profiles (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, provider TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '', avatar TEXT NOT NULL DEFAULT 'fox', instructions TEXT NOT NULL DEFAULT '',
  capabilities TEXT NOT NULL DEFAULT '', permissions TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);`);
if(!(db.prepare('PRAGMA table_info(agent_profiles)').all() as any[]).some(x=>x.name==='permissions'))db.exec("ALTER TABLE agent_profiles ADD COLUMN permissions TEXT NOT NULL DEFAULT '{}'");
db.exec(`CREATE TABLE IF NOT EXISTS scheduled_jobs (
  id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, agent_id INTEGER,
  title TEXT NOT NULL, instructions TEXT NOT NULL, utc_time TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'UTC', enabled INTEGER NOT NULL DEFAULT 1, last_date TEXT NOT NULL DEFAULT ''
);`);
if(!(db.prepare('PRAGMA table_info(scheduled_jobs)').all() as any[]).some(x=>x.name==='timezone'))db.exec("ALTER TABLE scheduled_jobs ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC'");

let inTransaction=false,pendingFlush=false;
function flushTickets() {
  for(const ticket of db.prepare('SELECT * FROM temp.tickets').all() as any[]) {
    const dependencies=(db.prepare('SELECT depends_on FROM dependencies WHERE ticket_id=? ORDER BY depends_on').all(ticket.id) as any[]).map(x=>x.depends_on);
    persistTicket(ticket,dependencies);
  }
}

export const defaults: Record<string, string> = {
  clarify: 'Check the goal, scope, acceptance criteria, prerequisites, dependencies and contradictions. Return clear questions if anything important is unresolved.',
  implement: 'Implement the approved ticket in the assigned worktree. Add appropriate tests and run relevant checks. Explain changes and any limitations.',
  test: 'Verify the acceptance criteria, project checks, regressions and relevant tickets. Report evidence for each finding. Do not approve unverified behavior.',
  review: 'Review architecture, maintainability and notable security concerns. Report actionable findings.'
};
for (const [role, instructions] of Object.entries(defaults)) db.prepare('INSERT OR IGNORE INTO role_profiles(role,project_id,instructions) VALUES (?,0,?)').run(role, instructions);
for (const [key, value] of Object.entries({paused:'false', limits: JSON.stringify({clarify:1, implement:2, test:1}),autoRetryQuota:'false',retryMinutes:'30',agentPermissions:JSON.stringify({codexApproval:'never',claudeMode:'acceptEdits',claudeAllowedTools:'Read,Glob,Grep,Edit,Write'})})) db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES (?,?)').run(key,value);

export function rows(sql: string, ...args: (string|number|null)[]) { return db.prepare(sql).all(...args) as Record<string, any>[]; }
export function row(sql: string, ...args: (string|number|null)[]) { return db.prepare(sql).get(...args) as Record<string, any>|undefined; }
export function run(sql: string, ...args: (string|number|null)[]) { const result=db.prepare(sql).run(...args); if(/\b(tickets|dependencies)\b/i.test(sql)) { if(inTransaction)pendingFlush=true; else flushTickets(); } return result; }
export function json(value: unknown) { return JSON.stringify(value); }
export function parse<T>(value: string, fallback: T): T { try { return JSON.parse(value) as T; } catch { return fallback; } }
export function transaction<T>(callback: () => T): T { db.exec('BEGIN IMMEDIATE'); inTransaction=true; try { const result=callback(); db.exec('COMMIT'); inTransaction=false; if(pendingFlush){pendingFlush=false;flushTickets()} return result; } catch(error) { db.exec('ROLLBACK'); inTransaction=false;pendingFlush=false;throw error; } }
