import test from 'node:test';
import assert from 'node:assert/strict';
import { probeStdio, startProcess, stopProcess } from './tool-runtime.ts';

// A minimal stdio MCP server. The argument selects how the smoke call ends.
const server = `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method}=JSON.parse(line); if(id===undefined)return;
  const result=method==='initialize'?{}:method==='tools/list'?{tools:[{name:'smoke'}]}
    :{isError:process.argv[1]==='error',content:[{type:'text',text:process.argv[1]==='text'?'Error getting scene info: no Blender':'ok'}]};
  console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
});`;
const probe = (mode: string, name = 'smoke') => probeStdio(process.execPath, ['-e', server, mode], { name, arguments: {} });

test('a server is healthy only after initialize, tools/list and a successful smoke call', async () => {
  assert.equal(await probe('ok'), 1);
  await assert.rejects(probe('error'), /smoke failed/);
  await assert.rejects(probe('text'), /no Blender/);
  await assert.rejects(probe('ok', 'missing'), /does not offer/);
});

test('a server that cannot start, exits or hangs is reported', async () => {
  const smoke = { name: 'smoke', arguments: {} };
  await assert.rejects(probeStdio('/nonexistent/mcp', [], smoke), /cannot start/);
  await assert.rejects(probeStdio(process.execPath, ['-e', 'console.error("broken");process.exit(3)'], smoke), /exit 3.*broken/s);
  await assert.rejects(probeStdio(process.execPath, ['-e', 'setInterval(()=>{},1000)'], smoke, 500), /in time/);
});

test('a managed process that exits during startup is reported with its output', async () => {
  const tool = { id: 'fake', server: 'fake', name: 'Fake', description: '', builtIn: false, stdio: {
    command: '', requires: [], smoke: { name: 'smoke', arguments: {} },
    process: { command: process.execPath, args: ['-e', 'console.error("no display");process.exit(1)'], port: 1 },
  } };
  await assert.rejects(startProcess(tool), /did not start \(exit 1\): no display/);
  stopProcess(tool);
});
