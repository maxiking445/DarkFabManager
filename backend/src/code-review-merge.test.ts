import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

test('a commit pushed between the pull request check and the merge is not merged', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-reviewmerge-')), bin = join(dir, 'bin'), repo = join(dir, 'repo'), log = join(dir, 'gh.json');
  mkdirSync(bin); mkdirSync(repo);
  const oldPath = process.env.PATH;
  Object.assign(process.env, { DATA_DIR: join(dir, 'data'), PROJECT_ROOT: dir, NODE_ENV: 'test', PATH: `${bin}:${oldPath}` });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, stdio: 'pipe' }).toString().trim();
  git('init', '-b', 'main'); git('commit', '--allow-empty', '-m', 'approved'); git('remote', 'add', 'origin', repo);
  const head = git('rev-parse', 'HEAD');
  // Reports the approved head on "view", but the head has moved by the time "merge" arrives.
  writeFileSync(join(bin, 'gh'), `#!/usr/bin/env node
const args=process.argv.slice(2);
if(args[1]==='view') process.stdout.write(JSON.stringify({state:'OPEN',headRefOid:'${head}'}));
if(args[1]==='merge') {
  require('fs').writeFileSync('${log}',JSON.stringify(args));
  const bound=args[args.indexOf('--match-head-commit')+1];
  if(args.includes('--match-head-commit')&&bound!=='newer') { process.stderr.write('Head branch was modified. Review and try the merge again.'); process.exit(1); }
}
`);
  chmodSync(join(bin, 'gh'), 0o755);
  const { db, row, run } = await import('./db.ts');
  const { merge } = await import('./engine/pull-requests.ts');
  try {
    const project = Number(run("INSERT INTO projects(name,repo_path,target_branch,github_repo) VALUES ('P',?,'main','o/r')", repo).lastInsertRowid);
    const id = Number(run("INSERT INTO tickets(project_id,title,status,approved_revision,revision,pr_number) VALUES (?,'T','review',1,1,7)", project).lastInsertRowid);
    run("INSERT INTO checks(ticket_id,kind,status,evidence,head_sha,base_sha) VALUES (?,'review','pass','ok',?,?)", id, head, head);
    await merge(row('SELECT * FROM tickets WHERE id=?', id), row('SELECT * FROM projects WHERE id=?', project), repo, head, head);
    const args: string[] = JSON.parse(readFileSync(log, 'utf8'));
    assert.equal(args[args.indexOf('--match-head-commit') + 1], head);
    assert.deepEqual({ ...row('SELECT status,flag FROM tickets WHERE id=?', id)! }, { status: 'review', flag: 'merge_wait' });
  } finally { db.close(); process.env.PATH = oldPath; rmSync(dir, { recursive: true, force: true }); }
});
