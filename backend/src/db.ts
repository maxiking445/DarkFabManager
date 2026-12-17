import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';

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
db.exec(`CREATE TABLE IF NOT EXISTS ticket_links (
  ticket_low INTEGER NOT NULL, ticket_high INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(ticket_low,ticket_high), CHECK(ticket_low < ticket_high)
)`);
db.exec(`
  CREATE TABLE IF NOT EXISTS user_profile (
    id INTEGER PRIMARY KEY CHECK(id=1), name TEXT NOT NULL, avatar TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ticket_assignees (
    ticket_id INTEGER PRIMARY KEY, kind TEXT NOT NULL, agent_id INTEGER, role TEXT,
    manual INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS ticket_next_agents (
    ticket_id INTEGER NOT NULL, role TEXT NOT NULL, agent_id INTEGER NOT NULL,
    PRIMARY KEY(ticket_id, role)
  );
  CREATE TABLE IF NOT EXISTS assignment_activity (
    id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL, description TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS assignment_activity_ticket ON assignment_activity(ticket_id, id);
  CREATE TABLE IF NOT EXISTS spec_conflicts (
    ticket_id INTEGER PRIMARY KEY, detail TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS spec_amendments (
    id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL, source_ticket_id INTEGER NOT NULL,
    previous TEXT NOT NULL, new_behavior TEXT NOT NULL, scope TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '', unchanged TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS spec_proposals (
    ticket_id INTEGER NOT NULL, affected_id INTEGER NOT NULL, code TEXT NOT NULL,
    previous TEXT NOT NULL, new_behavior TEXT NOT NULL, scope TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '', unchanged TEXT NOT NULL DEFAULT '',
    UNIQUE(ticket_id, code)
  );
`);
for (let i = 0; i < migrations.length; i++) {
  if (!db.prepare('SELECT 1 FROM schema_migrations WHERE version=?').get(i + 1)) {
    db.exec('BEGIN');
    try { db.exec(migrations[i]); db.prepare('INSERT INTO schema_migrations(version) VALUES (?)').run(i + 1); db.exec('COMMIT'); }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
}

const dataDir=process.env.DATA_DIR||'./data';
const ticketColumns=['id','project_id','title','description','acceptance','instructions','test_instructions','role_models','check_config','ticket_type','desired_behavior','unacceptable_behavior','agent_assignments','review_agents','required_capabilities'];
const runtimeColumns=['status','flag','wait_reason','revision','approved_revision','branch','pr_number','pr_url','repair_count','approved_at','created_at','updated_at','retry_at','retry_count'];
function ticketPaths(project:any,id:number) { return {spec:join(project.repo_path,'.darkfab','tickets',`DF-${id}.json`),state:join(dataDir,'ticket-state',`DF-${id}.json`)}; }
function writeIfChanged(path:string,value:string) { if(existsSync(path)&&readFileSync(path,'utf8')===value)return; mkdirSync(dirname(path),{recursive:true}); const temp=`${path}.${process.pid}.tmp`; writeFileSync(temp,value); renameSync(temp,path); }
function persistTicket(ticket:any,dependencies:number[]) {
  const project=db.prepare('SELECT * FROM projects WHERE id=?').get(ticket.project_id) as any;
  if(!project)throw Error(`Project ${ticket.project_id} missing for ticket ${ticket.id}`);
  const paths=ticketPaths(project,ticket.id),spec:any={schemaVersion:1};
  for(const key of ticketColumns) spec[key]=ticket[key]??(key==='ticket_type'?'story':key==='desired_behavior'||key==='unacceptable_behavior'?'':key==='agent_assignments'||key==='required_capabilities'?'{}':null);
    spec.role_models=JSON.parse(spec.role_models||'{}'); spec.check_config=JSON.parse(spec.check_config||'{}'); spec.agent_assignments=JSON.parse(spec.agent_assignments||'{}'); spec.review_agents=JSON.parse(spec.review_agents||'[]'); spec.required_capabilities=JSON.parse(spec.required_capabilities||'{}'); spec.dependencies=dependencies;
  if(ticket.status!=='done'||!existsSync(paths.spec))writeIfChanged(paths.spec,JSON.stringify(spec,null,2)+'\n');
  persistTicketState(ticket, paths.state);
}
function persistTicketState(ticket: Record<string, any>, path: string) {
  const state = Object.fromEntries(runtimeColumns.map(key => [key, ticket[key] ?? (key === 'retry_at' ? '' : key === 'retry_count' ? 0 : null)]));
  writeIfChanged(path, JSON.stringify(state, null, 2) + '\n');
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
  test_instructions TEXT NOT NULL DEFAULT '', role_models TEXT NOT NULL DEFAULT '{}',
  check_config TEXT NOT NULL DEFAULT '{}', ticket_type TEXT NOT NULL DEFAULT 'story',
  desired_behavior TEXT NOT NULL DEFAULT '', unacceptable_behavior TEXT NOT NULL DEFAULT '', agent_assignments TEXT NOT NULL DEFAULT '{}', review_agents TEXT NOT NULL DEFAULT '[]', required_capabilities TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'draft', flag TEXT NOT NULL DEFAULT '', wait_reason TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1, approved_revision INTEGER, branch TEXT NOT NULL DEFAULT '',
  pr_number INTEGER, pr_url TEXT NOT NULL DEFAULT '', repair_count INTEGER NOT NULL DEFAULT 0,
  approved_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  retry_at TEXT NOT NULL DEFAULT '', retry_count INTEGER NOT NULL DEFAULT 0
); CREATE INDEX temp.tickets_queue ON tickets(status,approved_at,id);`);
if(!(db.prepare('PRAGMA table_info(tickets)').all() as any[]).some(x=>x.name==='review_agents'))db.exec("ALTER TABLE tickets ADD COLUMN review_agents TEXT NOT NULL DEFAULT '[]'");
export function importProjectTickets(projectId:number) {
  const project=db.prepare('SELECT * FROM projects WHERE id=?').get(projectId) as any;
  if(!project)return 0;
  let imported=0;
  const dir=join(project.repo_path,'.darkfab','tickets'); if(!existsSync(dir))return 0;
  for(const name of readdirSync(dir).filter(x=>/^DF-\d+\.json$/.test(x))) {
    const spec=JSON.parse(readFileSync(join(dir,name),'utf8'));
    if(db.prepare('SELECT 1 FROM temp.tickets WHERE id=?').get(spec.id))continue;
    const statePath=ticketPaths(project,Number(spec.id)).state;
    const state=existsSync(statePath)?JSON.parse(readFileSync(statePath,'utf8')):{};
    let tracked=false;
    try {execFileSync('git',['ls-files','--error-unmatch',`.darkfab/tickets/${name}`],{cwd:project.repo_path,stdio:'ignore'});tracked=true}catch{}
    const now=new Date().toISOString();
    const item={description:'',acceptance:'',instructions:'',test_instructions:'',ticket_type:'story',desired_behavior:'',unacceptable_behavior:'',status:tracked?'done':'draft',flag:'',wait_reason:'',revision:1,approved_revision:null,branch:'',pr_number:null,pr_url:'',repair_count:0,approved_at:null,created_at:now,updated_at:now,retry_at:'',retry_count:0,...spec,...state,project_id:project.id};
    item.role_models=JSON.stringify(spec.role_models||{}); item.check_config=JSON.stringify(spec.check_config||{}); item.agent_assignments=JSON.stringify(spec.agent_assignments||{}); item.review_agents=JSON.stringify(spec.review_agents||[]); item.required_capabilities=JSON.stringify(spec.required_capabilities||{});
    const columns=[...ticketColumns,...runtimeColumns];
    db.prepare(`INSERT INTO temp.tickets(${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`).run(...columns.map(key=>item[key]??null));
    // Files are authoritative for requirements and dependency links.
    db.prepare('DELETE FROM dependencies WHERE ticket_id=?').run(spec.id);
    for(const dep of spec.dependencies||[]) db.prepare('INSERT OR IGNORE INTO dependencies(ticket_id,depends_on) VALUES (?,?)').run(spec.id,dep);
    imported++;
  }
  return imported;
}
for(const project of db.prepare('SELECT * FROM projects').all() as any[])importProjectTickets(project.id);
const agentTable = (name: string) => `CREATE TABLE ${name} (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, role TEXT NOT NULL, provider TEXT NOT NULL,
  model TEXT NOT NULL DEFAULT '', avatar TEXT NOT NULL DEFAULT 'fox', instructions TEXT NOT NULL DEFAULT '',
  capabilities TEXT NOT NULL DEFAULT '', permissions TEXT NOT NULL DEFAULT '{}', roles TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1, thinking_level TEXT NOT NULL DEFAULT 'medium', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);`;

// Preserve existing IDs. AUTOINCREMENT ensures a deleted ID cannot identify a later profile.
if (!db.prepare('SELECT 1 FROM schema_migrations WHERE version=4').get()) {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='agent_profiles' AND type='table'").get()) {
      const columns = new Set((db.prepare('PRAGMA table_info(agent_profiles)').all() as { name: string }[]).map(column => column.name));
      const copied = ['id','name','role','provider','model','avatar','instructions','capabilities','permissions','roles','enabled','thinking_level','created_at']
        .filter(column => columns.has(column)).join(',');
      db.exec(agentTable('agent_profiles_new'));
      db.exec(`INSERT INTO agent_profiles_new(${copied}) SELECT ${copied} FROM agent_profiles;
        DROP TABLE agent_profiles;
        ALTER TABLE agent_profiles_new RENAME TO agent_profiles;`);
    } else {
      db.exec(agentTable('agent_profiles'));
      const starters = [
        ['Number Six','clarify','owl','gpt-6.2-sol'],
        ['Number Eight','implement','raven','gpt-6.2-sol'],
        ['Number Three','test','wolf','gpt-6.1-terra'],
        ['Number One','review','otter','gpt-6.3-astra'],
        ['Number Five','ux','cat','gpt-5.6-luna'],
      ];
      const insert = db.prepare("INSERT INTO agent_profiles(name,role,provider,model,avatar,roles) VALUES (?,?,'codex',?,?,?)");
      for (const [name, role, avatar, model] of starters) insert.run(name, role, model, avatar, JSON.stringify([role]));
    }
    db.exec('INSERT INTO schema_migrations(version) VALUES (4); COMMIT;');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
db.exec('CREATE TABLE IF NOT EXISTS queue_order (ticket_id INTEGER PRIMARY KEY, status TEXT NOT NULL, position INTEGER NOT NULL)');
db.exec(`CREATE TABLE IF NOT EXISTS agent_cooldowns (provider TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', until TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', attempts INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(provider, model))`);
db.exec(`CREATE TABLE IF NOT EXISTS role_catalog (key TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT NOT NULL DEFAULT 'gears')`);
for(const role of [['clarify','Clarify','magnifying-glass'],['implement','Implement','code'],['test','Tester','flask'],['review','Code review','clipboard-check'],['ux','UX designer','palette']] as const) db.prepare('INSERT OR IGNORE INTO role_catalog(key,name,icon) VALUES (?,?,?)').run(...role);

// Comment authorship: explicit kind plus agent identity (id, execution role, name/role snapshots).
// Legacy rows keep author_kind='' and display their stored label unchanged.
for (const [col, ddl] of [['author_kind',"TEXT NOT NULL DEFAULT ''"],['agent_id','INTEGER'],['role_key',"TEXT NOT NULL DEFAULT ''"],['agent_name',"TEXT NOT NULL DEFAULT ''"],['role_name',"TEXT NOT NULL DEFAULT ''"]] as const)
  if(!(db.prepare('PRAGMA table_info(comments)').all() as any[]).some(x=>x.name===col)) db.exec(`ALTER TABLE comments ADD COLUMN ${col} ${ddl}`);
// Screenshot attachments of comments; the files live under DATA_DIR/attachments.
db.exec(`CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id INTEGER NOT NULL, comment_id INTEGER NOT NULL, run_id INTEGER NOT NULL,
  name TEXT NOT NULL, mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, size INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS attachments_ticket ON attachments(ticket_id);`);
/** Backfill legacy agent comments only when the run snapshots of the ticket prove one unambiguous identity for the stored label. */
for (const c of db.prepare("SELECT id,ticket_id,author FROM comments WHERE author_kind='' AND author LIKE '% (%)'").all() as any[]) {
  const matches = new Map<string, any>();
  for (const r of db.prepare('SELECT role,snapshot FROM runs WHERE ticket_id=?').all(c.ticket_id) as any[]) {
    const agent = parse<any>(r.snapshot, {}).agent;
    if (agent?.id && agent.name && `${agent.name} (${r.role})` === c.author) matches.set(`${agent.id}:${r.role}`, { agent, role: r.role });
  }
  if (matches.size !== 1) continue;
  const { agent, role } = [...matches.values()][0];
  db.prepare("UPDATE comments SET author_kind='agent',agent_id=?,role_key=?,agent_name=?,role_name=? WHERE id=?")
    .run(agent.id, role, agent.name, (db.prepare('SELECT name FROM role_catalog WHERE key=?').get(role) as any)?.name ?? role, c.id);
}

/** Author label for display: agents resolve from current configuration, everything else keeps its stored label. */
export function commentAuthorDisplay(c: Record<string, any>): string {
  if (c.author_kind !== 'agent') return c.author;
  const agent = c.agent_id == null ? undefined : db.prepare('SELECT name FROM agent_profiles WHERE id=?').get(c.agent_id) as any;
  const name = agent?.name || c.agent_name;
  const role = (c.role_key && (db.prepare('SELECT name FROM role_catalog WHERE key=?').get(c.role_key) as any)?.name) || c.role_name || c.role_key;
  return name && role ? `${name} (${role})` : c.author;
}
db.exec(`CREATE TABLE IF NOT EXISTS scheduled_jobs (
  id INTEGER PRIMARY KEY, project_id INTEGER, agent_id INTEGER,
  title TEXT NOT NULL, instructions TEXT NOT NULL, utc_time TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'UTC', enabled INTEGER NOT NULL DEFAULT 1, last_date TEXT NOT NULL DEFAULT '', scope TEXT NOT NULL DEFAULT 'project'
);`);
const scheduledInfo=db.prepare('PRAGMA table_info(scheduled_jobs)').all() as any[];
if(scheduledInfo.some(x=>x.name==='project_id'&&x.notnull===1)) {
  db.exec(`ALTER TABLE scheduled_jobs RENAME TO scheduled_jobs_legacy;
    CREATE TABLE scheduled_jobs (
      id INTEGER PRIMARY KEY, project_id INTEGER, agent_id INTEGER,
      title TEXT NOT NULL, instructions TEXT NOT NULL, utc_time TEXT NOT NULL,
      timezone TEXT NOT NULL DEFAULT 'UTC', enabled INTEGER NOT NULL DEFAULT 1,
      last_date TEXT NOT NULL DEFAULT '', scope TEXT NOT NULL DEFAULT 'project'
    );
    INSERT INTO scheduled_jobs(id,project_id,agent_id,title,instructions,utc_time,timezone,enabled,last_date)
      SELECT id,project_id,agent_id,title,instructions,utc_time,timezone,enabled,last_date FROM scheduled_jobs_legacy;
    DROP TABLE scheduled_jobs_legacy;`);
}
if(!(db.prepare('PRAGMA table_info(scheduled_jobs)').all() as any[]).some(x=>x.name==='timezone'))db.exec("ALTER TABLE scheduled_jobs ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC'");
if(!(db.prepare('PRAGMA table_info(scheduled_jobs)').all() as any[]).some(x=>x.name==='scope'))db.exec("ALTER TABLE scheduled_jobs ADD COLUMN scope TEXT NOT NULL DEFAULT 'project'");
// Cron jobs leave the daily time unused and persist the next occurrence that has not started yet.
for(const column of ['cron','next_run'])
  if(!(db.prepare('PRAGMA table_info(scheduled_jobs)').all() as any[]).some(x=>x.name===column))db.exec(`ALTER TABLE scheduled_jobs ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);

if(!(db.prepare('PRAGMA table_info(runs)').all() as any[]).some(x=>x.name==='job_id')) {
  db.exec(`BEGIN IMMEDIATE;
    ALTER TABLE runs ADD COLUMN job_id INTEGER;
    ALTER TABLE runs ADD COLUMN job_title TEXT;
    ALTER TABLE runs ADD COLUMN trigger_source TEXT;
    ALTER TABLE runs ADD COLUMN requested_at TEXT;
    CREATE INDEX runs_job ON runs(job_id,id);
    COMMIT;`);
}
// Later ticket stages used to copy the trigger of their job. Only the first run of such a ticket was triggered by it.
if(!db.prepare('SELECT 1 FROM schema_migrations WHERE version=5').get()) {
  db.exec(`BEGIN IMMEDIATE;
    UPDATE runs SET trigger_source=NULL WHERE ticket_id!=0 AND job_id IS NOT NULL
      AND id NOT IN (SELECT MIN(id) FROM runs WHERE job_id IS NOT NULL GROUP BY ticket_id);
    INSERT INTO schema_migrations(version) VALUES (5);
    COMMIT;`);
}

let inTransaction=false,pendingFlush=false,pendingQueueSync=false;
let syncQueue=()=>{};
/** Registers the engine's queue bookkeeping; it runs after committed ticket, dependency or run changes. */
export function onQueueChange(listener:()=>void) { syncQueue=listener; }
function flushTickets() {
  for(const ticket of db.prepare('SELECT * FROM temp.tickets').all() as any[]) {
    const dependencies=(db.prepare('SELECT depends_on FROM dependencies WHERE ticket_id=? ORDER BY depends_on').all(ticket.id) as any[]).map(x=>x.depends_on);
    persistTicket(ticket,dependencies);
  }
}

export const defaults: Record<string, string> = {
  clarify: 'Check the goal, scope, acceptance criteria, prerequisites, dependencies and contradictions. Resolve open points yourself where possible and record the decisions; ask only what a human has to decide.',
  implement: 'Implement the approved ticket in the assigned worktree. Add appropriate tests and run relevant checks. Explain changes and any limitations.',
  test: 'Verify the acceptance criteria, project checks, regressions and relevant tickets. Report evidence for each finding. Do not approve unverified behavior.',
  review: 'You are the code reviewer; do not change code. Review the pull request diff for security vulnerabilities, architecture, correctness, maintainability and compliance with every ticket requirement and human comment. Fail with actionable remarks for any problem; pass only when the current commit is acceptable.',
  ux: 'Check usability, information hierarchy, accessibility and interaction quality. Report concrete improvements.'
};
for (const [role, instructions] of Object.entries(defaults)) db.prepare('INSERT OR IGNORE INTO role_profiles(role,project_id,instructions) VALUES (?,0,?)').run(role, instructions);
// Rename the original five seeded profiles in place. Restrict this migration to
// their old labels so user-edited profile names remain untouched on later starts.
const pilotNames=['Lee "Apollo" Adama','Kara "Starbuck" Thrace','Karl "Helo" Agathon','Sharon "Boomer" Valerii','Brendan "Hot Dog" Costanza'];
const legacyNames=['Number Six','Number Eight','Number Three','Number One','Number Five'];
for(let i=0;i<pilotNames.length;i++) db.prepare('UPDATE agent_profiles SET name=? WHERE id=? AND name=?').run(pilotNames[i],i+1,legacyNames[i]);
// The setup guide opens by itself only on a fresh installation, recognised by the settings not being seeded yet.
// Existing installations keep it closed; it can be resumed from Settings.
db.exec("CREATE TABLE IF NOT EXISTS onboarding (id INTEGER PRIMARY KEY CHECK(id=1), status TEXT NOT NULL, step TEXT NOT NULL DEFAULT 'provider', skipped TEXT NOT NULL DEFAULT '[]', project_id INTEGER NOT NULL DEFAULT 0)");
db.prepare('INSERT OR IGNORE INTO onboarding(id,status) VALUES (1,?)').run(db.prepare('SELECT 1 FROM settings LIMIT 1').get() ? 'dismissed' : 'pending');
for (const [key, value] of Object.entries({paused:'false', limits: JSON.stringify({clarify:1, implement:2, test:1, review:1}),autoRetryQuota:'false',retryMinutes:'30',agentPermissions:JSON.stringify({codexApproval:'never',claudeMode:'acceptEdits',claudeAllowedTools:'Read,Glob,Grep,Edit,Write,Bash'})})) db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES (?,?)').run(key,value);

export function rows(sql: string, ...args: (string|number|null)[]) { return db.prepare(sql).all(...args) as Record<string, any>[]; }
export function row(sql: string, ...args: (string|number|null)[]) { return db.prepare(sql).get(...args) as Record<string, any>|undefined; }
export function setting(key:string) { return row('SELECT value FROM settings WHERE key=?',key)?.value||''; }
export function run(sql: string, ...args: (string|number|null)[]) { const result=db.prepare(sql).run(...args); if(/\b(tickets|dependencies)\b/i.test(sql)) { if(inTransaction)pendingFlush=true; else flushTickets(); } if(/\b(tickets|dependencies|runs)\b/i.test(sql)) { if(inTransaction)pendingQueueSync=true; else syncQueue(); } return result; }
export function json(value: unknown) { return JSON.stringify(value); }
export function parse<T>(value: string, fallback: T): T { try { return JSON.parse(value) as T; } catch { return fallback; } }
export function transaction<T>(callback: () => T): T {
  db.exec('BEGIN IMMEDIATE'); inTransaction=true;
  let result:T;
  try { result=callback(); db.exec('COMMIT'); }
  catch(error) { db.exec('ROLLBACK'); inTransaction=false;pendingFlush=false;pendingQueueSync=false;throw error; }
  inTransaction=false;
  if(pendingFlush){pendingFlush=false;flushTickets()}
  if(pendingQueueSync){pendingQueueSync=false;syncQueue()}
  return result;
}

/** Moves into implementation stay blocked while clarification reported an unresolved specification conflict. */
export const IMPLEMENTATION_STATUSES = ['todo', 'progress', 'test'];
export function specConflictMoveError(ticketId: number, status: string) {
  if (!IMPLEMENTATION_STATUSES.includes(status)) return;
  if (row('SELECT 1 FROM spec_conflicts WHERE ticket_id=?', ticketId))
    return 'Unresolved specification conflict: answer the clarification question and run Ready Check again';
}
export function moveTicket(ticket: { id: number; status: string }, status: string, comment: string, synchronize: () => void) {
  transaction(() => {
    if (status === 'ready_check') {
      db.prepare("UPDATE tickets SET status='ready_check',flag='',wait_reason='',retry_at='',retry_count=0,repair_count=0,approved_revision=revision,approved_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(ticket.id);
    } else {
      const waitReason = status === 'todo' && ticket.status === 'done' ? 'Returned to Todo' : '';
      db.prepare("UPDATE tickets SET status=?,flag='',wait_reason=?,retry_at='',retry_count=0,repair_count=0,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(status, waitReason, ticket.id);
    }
    if (comment) run("INSERT INTO comments(ticket_id,author,body,author_kind) VALUES (?,?,?,'human')", ticket.id, 'User', comment);
    synchronize();
    pendingQueueSync = true;
    // Persist only this ticket's runtime state. An I/O failure rolls back the database update.
    const updated = row('SELECT * FROM tickets WHERE id=?', ticket.id)!;
    persistTicketState(updated, join(dataDir, 'ticket-state', `DF-${ticket.id}.json`));
  });
}
