import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

test('a failing test verdict completes the run and returns the ticket; a crashed agent fails it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-verdict-')), bin = join(dir, 'bin'), repo = join(dir, 'repo'), remote = join(dir, 'remote.git');
  mkdirSync(bin); mkdirSync(repo);
  const oldPath = process.env.PATH;
  process.env.DATA_DIR = join(dir, 'data'); process.env.PATH = `${bin}:${oldPath}`;
  const git = (args: string[], cwd = repo) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git(['init', '--bare', remote], dir); git(['init', '-b', 'main']); git(['config', 'user.name', 'Test']); git(['config', 'user.email', 'test@example.invalid']);
  writeFileSync(join(repo, 'README.md'), 'Test\n'); git(['add', '.']); git(['commit', '-m', 'Initial']); git(['remote', 'add', 'origin', remote]); git(['push', '-u', 'origin', 'main']);
  const agent = (script: string) => { writeFileSync(join(bin, 'codex'), `#!/usr/bin/env node\nprocess.stdin.resume();process.stdin.on('end',()=>{${script}});\n`); chmodSync(join(bin, 'codex'), 0o755); };
  const { db, row, run } = await import('./db.ts');
  const { perform } = await import('./engine/runner.ts');
  try {
    run("UPDATE settings SET value='true' WHERE key='paused'");
    const project = Number(run("INSERT INTO projects(name,repo_path,target_branch) VALUES ('Demo',?,'main')", repo).lastInsertRowid);
    const attempt = async () => {
      const ticket = Number(run("INSERT INTO tickets(project_id,title,status,approved_revision) VALUES (?,'T','test',1)", project).lastInsertRowid);
      const id = Number(run("INSERT INTO runs(ticket_id,role,provider,model,snapshot,status) VALUES (?,'test','codex','m','{}','running')", ticket).lastInsertRowid);
      await perform(id);
      return { run: row('SELECT status,verdict,result FROM runs WHERE id=?', id)!, ticket: row('SELECT status,flag,repair_count FROM tickets WHERE id=?', ticket)! };
    };

    const result = { outcome: 'fail', summary: '1 assertion failed', evidence: ['expected 1, got 2'], questions: [], conflicts: [] };
    agent(`process.stdout.write(${JSON.stringify(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(result) } }) + '\n')})`);
    const rejected = await attempt();
    assert.deepEqual([rejected.run.status, rejected.run.verdict], ['complete', 'test_failed']);
    assert.match(rejected.run.result, /expected 1, got 2/);
    assert.deepEqual([rejected.ticket.status, rejected.ticket.repair_count], ['ready_check', 1]);

    agent("process.stderr.write('segmentation fault');process.exit(139)");
    const crashed = await attempt();
    assert.deepEqual([crashed.run.status, crashed.run.verdict], ['failed', null]);
    assert.match(crashed.run.result, /segmentation fault/);
    assert.deepEqual([crashed.ticket.status, crashed.ticket.flag, crashed.ticket.repair_count], ['test', 'blocked', 0]);

    // A valid verdict does not count when the process then crashes.
    agent(`process.stdout.write(${JSON.stringify(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(result) } }) + '\n')},()=>process.stderr.write('segmentation fault',()=>process.exit(139)))`);
    const late = await attempt();
    assert.deepEqual([late.run.status, late.run.verdict], ['failed', null]);
    assert.match(late.run.result, /exited with code 139: segmentation fault/);
    assert.deepEqual([late.ticket.status, late.ticket.repair_count], ['test', 0]);
  } finally { db.close(); process.env.PATH = oldPath; rmSync(dir, { recursive: true, force: true }); }
});
