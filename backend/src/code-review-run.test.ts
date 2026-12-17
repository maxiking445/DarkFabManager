import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

test('a review run cannot approve modified files or an untested merge of the target branch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-reviewrun-')), bin = join(dir, 'bin'), repo = join(dir, 'repo'), remote = join(dir, 'remote.git');
  mkdirSync(bin); mkdirSync(repo);
  const oldPath = process.env.PATH;
  Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: dir, NODE_ENV: 'test', PATH: `${bin}:${oldPath}` });
  const git = (args: string[], cwd = repo) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
  git(['init', '--bare', remote], dir); git(['init', '-b', 'main']); git(['config', 'user.name', 't']); git(['config', 'user.email', 't@t']);
  writeFileSync(join(repo, 'a.txt'), 'base\n'); git(['add', '.']); git(['commit', '-m', 'base']); git(['remote', 'add', 'origin', remote]); git(['push', '-u', 'origin', 'main']);
  writeFileSync(join(bin, 'codex'), `#!/usr/bin/env node
process.stdin.resume();process.stdin.on('end',()=>{require('fs').writeFileSync('sneaky.txt','changed by reviewer');const result={outcome:'pass',summary:'looks good',evidence:[],questions:[],conflicts:[]};process.stdout.write(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}})+'\\n')});
`);
  chmodSync(join(bin, 'codex'), 0o755);
  const { db, row, rows, run } = await import('./db.ts');
  const { perform } = await import('./engine/runner.ts');
  run("UPDATE settings SET value='true' WHERE key='paused'");
  try {
    const project = Number(run("INSERT INTO projects(name,repo_path,target_branch) VALUES ('P',?,'main')", repo).lastInsertRowid);
    const ticket = Number(run("INSERT INTO tickets(project_id,title,status,approved_revision,revision) VALUES (?,'T','review',1,1)", project).lastInsertRowid);
    const review = async () => {
      const id = Number(run("INSERT INTO runs(role,provider,model,snapshot,ticket_id,status) VALUES ('review','codex','m','{}',?,'running')", ticket).lastInsertRowid);
      await perform(id);
      return row('SELECT status FROM runs WHERE id=?', id)!.status;
    };
    const state = () => row('SELECT status,flag FROM tickets WHERE id=?', ticket)!;

    assert.equal(await review(), 'blocked');
    assert.deepEqual({ ...state() }, { status: 'review', flag: 'blocked' });
    assert.equal(rows("SELECT * FROM checks WHERE ticket_id=? AND kind='review' AND status='pass'", ticket).length, 0);
    assert.equal(existsSync(join(dir, 'data', 'worktrees', `ticket-${ticket}`, 'sneaky.txt')), false);

    writeFileSync(join(repo, 'b.txt'), 'newer\n'); git(['add', '.']); git(['commit', '-m', 'advance']); git(['push', 'origin', 'main']);
    assert.equal(await review(), 'cancelled');
    assert.deepEqual({ ...state() }, { status: 'test', flag: '' });
  } finally { db.close(); process.env.PATH = oldPath; rmSync(dir, { recursive: true, force: true }); }
});
