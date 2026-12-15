import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';

const exec = promisify(execFile);
const token = randomUUID();
const project = 'darkfab-test-' + randomUUID();
const composeArgs = ['compose', '-p', project, '-f', 'compose.yaml'];
const env = {...process.env, HOST_MCP_TOKEN:token};
const compose = (...args) => exec('docker', [...composeArgs,...args],{env,maxBuffer:16*1024*1024});
const inManager = (...args) => compose('exec','-T','manager',...args);
const checkout = './data/repos/smoke/sample';
const repo = '/data/repos/smoke/sample';
const baseUrl = 'http://127.0.0.1:3000';

async function request(path, body) {
  const response = await fetch(baseUrl + path, body === undefined ? undefined : {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
  });
  assert.ok(response.ok, `${path}: ${response.status} ${response.statusText}`);
  return response.json();
}

const host = createServer(async (req,res) => {
  if (req.url !== '/mcp' || req.headers.authorization !== 'Bearer ' + token)
    return res.writeHead(401).end();
  if (req.method !== 'POST') return res.writeHead(405).end();
  let body = '';
  for await (const chunk of req) body += chunk;
  const {id,method,params} = JSON.parse(body);
  if (method === 'notifications/initialized') return res.writeHead(202).end();
  let result;
  if (method === 'initialize') result = {protocolVersion:params.protocolVersion,
    serverInfo:{name:'smoke',version:'1.0'},capabilities:{tools:{}}};
  else if (method === 'tools/list') result = {tools:[{name:'ping',inputSchema:{type:'object',properties:{}}}]};
  else if (method === 'tools/call' && params?.name === 'ping') result = {content:[{type:'text',text:'pong'}]};
  else return res.writeHead(400).end();
  res.setHeader('content-type','application/json');
  res.end(JSON.stringify({jsonrpc:'2.0',id,result}));
});

async function callHostTool(worktree) {
  // An ephemeral Codex thread can call MCP directly without model credentials.
  const codex = spawn('docker', [...composeArgs,'exec','-T','-w',worktree,'manager',
    'codex','app-server','--listen','stdio://'], {env,stdio:['pipe','pipe','inherit']});
  const timeout = setTimeout(() => codex.kill(), 30_000);
  const messages = createInterface({input:codex.stdout});
  const send = (method,id,params) => codex.stdin.write(JSON.stringify({jsonrpc:'2.0',method,id,params})+'\n');
  try {
    send('initialize',1,{clientInfo:{name:'darkfab-smoke',version:'1.0'},capabilities:{experimentalApi:true}});
    for await (const line of messages) {
      const {id,result,error} = JSON.parse(line);
      if (!id) continue;
      assert.equal(error,undefined,JSON.stringify(error));
      if (id === 1) {
        send('initialized');
        send('thread/start',2,{cwd:worktree,ephemeral:true});
      }
      if (id === 2) send('mcpServer/tool/call',3,{threadId:result.thread.id,server:'host-tools',tool:'ping',arguments:{}});
      if (id === 3) return result;
    }
    throw Error('Codex exited or timed out before the MCP tool returned');
  } finally {
    clearTimeout(timeout);
    codex.stdin.end();
    codex.kill();
  }
}

async function ready() {
  for (let i=0;i<60;i++) {
    if (await fetch(baseUrl + '/api/health').then(r=>r.ok,()=>false)) return;
    await sleep(500);
  }
  throw Error('Manager did not become ready\n' + (await compose('logs','--tail','50','manager')).stdout);
}

await compose('version');
const gitStatus = async () => (await exec('git',['status','--porcelain','--untracked-files=all'])).stdout;
const initialStatus = await gitStatus();
assert.equal(existsSync(checkout), false);

try {
  const mounts = JSON.parse((await compose('config','--format','json')).stdout).services.manager.volumes;
  assert.deepEqual(mounts.map(v=>[v.type,v.source,v.target]), [['volume','darkfab-data','/data']]);
  await compose('up','--build','-d');
  await ready();
  await inManager('sh','-ec',`
    git init -b main /data/smoke-remote
    git -C /data/smoke-remote -c user.name=test -c user.email=test@example.invalid commit --allow-empty -m initial
    # npm start puts this directory on the manager's PATH. Stub only GitHub access.
    cat > /app/node_modules/.bin/gh <<'SH'
#!/bin/sh
set -eu
[ "$1 $2 $3" = "repo clone smoke/sample" ]
exec git clone /data/smoke-remote "$4"
SH
    chmod +x /app/node_modules/.bin/gh
  `);
  const {id:projectId} = await request('/api/projects',{name:'Docker smoke',github_repo:'smoke/sample'});
  const {id:ticketId} = await request('/api/tickets',{project_id:projectId,title:'Retained ticket',
    desired_behavior:'Keep the ticket through restarts',unacceptable_behavior:'Discard ticket state'});
  assert.ok(Number.isInteger(ticketId));
  await request(`/api/tickets/${ticketId}/comments`,{body:'Retained comment'});
  const worktree = `/data/worktrees/ticket-${ticketId}`;
  await inManager('sh','-ec','git -C "$1" worktree add -b smoke "$2"; echo retained > "$2/marker"',
    'smoke',repo,worktree);

  await new Promise((resolve,reject) => host.once('error',reject).listen(0,'0.0.0.0',resolve));
  const hostMcp = `http://host.docker.internal:${host.address().port}/mcp`;
  await inManager('codex','mcp','add','host-tools','--url',hostMcp,'--bearer-token-env-var','HOST_MCP_TOKEN');
  const {stdout:unauthenticated} = await inManager('curl','-sS','-o','/dev/null','-w','%{http_code}',hostMcp);
  assert.equal(unauthenticated,'401');
  assert.equal((await callHostTool(worktree)).content[0].text,'pong');

  await compose('restart','manager');
  await ready();
  assert.equal((await request(`/api/tickets/${ticketId}`)).title,'Retained ticket');
  await compose('up','--build','--force-recreate','-d');
  await ready();
  const {projects} = await request('/api/state');
  assert.equal(projects.find(p=>p.id===projectId)?.repo_path,repo);
  const ticket = await request(`/api/tickets/${ticketId}`);
  assert.equal(ticket.status,'draft');
  assert.equal(ticket.comments[0].body,'Retained comment');
  const {stdout:status} = await inManager('git','-C',worktree,'status','--porcelain');
  assert.equal(status.trim(),'?? marker');
  const {stdout:marker} = await inManager('cat',`${worktree}/marker`);
  assert.equal(marker.trim(),'retained');
  const {stdout:config} = await inManager('codex','mcp','get','host-tools','--json');
  assert.equal(JSON.parse(config).transport.url,hostMcp);
  const {result} = await request('/mcp',{jsonrpc:'2.0',id:1,method:'tools/list'});
  assert.ok(result.tools.some(tool=>tool.name==='list_projects'));
  assert.equal(existsSync(checkout),false);
  assert.equal(await gitStatus(),initialStatus);
  console.log('Docker storage, restart, recreation and MCP smoke checks passed');
} finally {
  host.close();
  await compose('down','-v');
}
