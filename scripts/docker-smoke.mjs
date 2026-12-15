import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

const token = randomUUID();
const project = 'darkfab-test-' + randomUUID();
const compose = (...args) => promisify(execFile)('docker', ['compose', '-p', project, '-f', 'compose.yaml', ...args],
  {env:{...process.env, HOST_MCP_TOKEN:token}, maxBuffer:16*1024*1024});

const host = createServer(async (req,res) => {
  if (req.url !== '/mcp' || req.headers.authorization !== 'Bearer ' + token)
    return res.writeHead(401).end();
  let body = '';
  for await (const chunk of req) body += chunk;
  const {id,method,params} = JSON.parse(body);
  if (method !== 'tools/call' || params?.name !== 'ping') return res.writeHead(400).end();
  res.setHeader('content-type','application/json');
  res.end(JSON.stringify({jsonrpc:'2.0',id,result:{content:[{type:'text',text:'pong'}]}}));
});
async function start() {
  await compose('up','--build','--force-recreate','-d');
  const mounts = JSON.parse((await compose('config','--format','json')).stdout).services.manager.volumes;
  assert.deepEqual(mounts.map(v=>[v.type,v.target]), [['volume','/data']]);
  for (let i=0;i<60;i++) {
    if (await fetch('http://127.0.0.1:3000/api/health').then(r=>r.ok,()=>false)) return;
    await sleep(500);
  }
  throw Error('Manager did not become ready');
}
try {
  await start();
  await new Promise(resolve=>host.listen(0,'0.0.0.0',resolve));
  await compose('exec','-T','manager','sh','-ec',`
    git init /data/repos/sample
    cd /data/repos/sample
    git -c user.name=test -c user.email=test@example.com commit --allow-empty -m initial
    git worktree add -b test /data/worktrees/test
    cd /data/worktrees/test
    echo retained > marker
    curl -fsS -H "Authorization: Bearer $HOST_MCP_TOKEN" -H 'Content-Type: application/json' \
      -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"ping","arguments":{}}}' \
      http://host.docker.internal:${host.address().port}/mcp | grep pong
  `);
  await start();
  await compose('exec','-T','manager','sh','-ec','cd /data/worktrees/test && git status && grep retained marker');
  const response = await fetch('http://127.0.0.1:3000/mcp',{method:'POST',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});
  assert.ok((await response.json()).result.tools.some(tool=>tool.name==='list_projects'));
} finally {
  host.close();
  await compose('down','-v');
}
