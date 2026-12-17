import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('pull request summary keeps reviewer text and reports only real results', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'darkfab-summary-'));
  const oldPath = process.env.PATH;
  const state = join(dir, 'pr.json'), bin = join(dir, 'bin'), work = join(dir, 'work');
  Object.assign(process.env, { DATA_DIR: join(dir, 'data'), NODE_ENV: 'test', FAKE_GH_STATE: state, PATH: `${bin}:${oldPath}` });
  mkdirSync(bin); mkdirSync(work);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: work, stdio: 'pipe' }).toString().trim();
  git('init', '-b', 'main'); writeFileSync(join(work, 'a.txt'), 'base\n'); git('add', '.'); git('commit', '-m', 'base');
  git('checkout', '-b', 'darkfab/ticket-1'); mkdirSync(join(work, 'src')); writeFileSync(join(work, 'src', 'new.ts'), 'x\n'); git('add', '.'); git('commit', '-m', 'add feature');
  writeFileSync(join(bin, 'gh'), `#!/usr/bin/env node
const fs=require('fs'),path=process.env.FAKE_GH_STATE,args=process.argv.slice(2),state=JSON.parse(fs.readFileSync(path,'utf8'));
const stamp=()=>String(1000+state.history.length);
if(args[0]==='pr'&&args[1]==='view'){console.log(JSON.stringify(state));
  // A reviewer edits while DarkFab is still collecting check results.
  if(state.edit&&String(args.at(-1)).includes('statusCheckRollup')){state.body+=state.edit;delete state.edit;fs.writeFileSync(path,JSON.stringify(state));}}
else if(args[0]==='api'&&args[1]==='graphql'&&args.at(-1).includes('userContentEdits')&&!state.noHistory)console.log(JSON.stringify({data:{repository:{pullRequest:{userContentEdits:{nodes:state.history||[]}}}}}));
else if(args[0]==='api'&&args[1]==='--method'){
  // A reviewer saves between DarkFab's last read and its write.
  // GitHub records the original text with the first edit.
  state.history=state.history||[];if(!state.history.length)state.history.push({createdAt:stamp(),diff:state.body});
  if(state.race){state.history.unshift({createdAt:stamp(),diff:state.race});delete state.race;}
  state.body=JSON.parse(fs.readFileSync(0,'utf8')).body;if(!state.lost)state.history.unshift({createdAt:stamp(),diff:state.body});state.writes=(state.writes||0)+1;fs.writeFileSync(path,JSON.stringify(state));}
else process.exit(1);
`);
  chmodSync(join(bin, 'gh'), 0o755);
  const { db, run, row, rows, json } = await import('./db.ts');
  const { mergeSummary, syncSummary, SUMMARY_START: start, SUMMARY_END: end } = await import('./engine/pr-summary.ts');
  t.after(() => { db.close(); process.env.PATH = oldPath; rmSync(dir, { recursive: true, force: true }); });

  const block = `${start}\nnew\n${end}`;
  assert.equal(mergeSummary('', block), block);
  assert.equal(mergeSummary('Human', block), `Human\n\n${block}`);
  assert.equal(mergeSummary(`Above  \r\n${start}\r\nold\r\n${end}\r\nBelow\r\n`, block), `Above  \r\n${block}\r\nBelow\r\n`);
  for (const bad of [start, end, `${end}\n${start}`, `${block}\n${block}`, `text ${start}\n${end}`, '<!-- darkfab:summary:begin -->'])
    assert.throws(() => mergeSummary(bad, block), /Invalid DarkFab summary markers/, bad);

  run('INSERT INTO projects(name,repo_path,github_repo,target_branch,definition) VALUES (?,?,?,?,?)', 'Demo', work, 'owner/repo', 'main', json({ requiredChecks: ['verify'] }));
  run(`INSERT INTO tickets(project_id,title,description,acceptance,pr_number) VALUES (1,'Feature','Goal text ${end}','It works',7)`);
  const head = git('rev-parse', 'HEAD');
  const view = (body: string, rollup: object[] = []) => writeFileSync(state, JSON.stringify({ body, headRefOid: head, statusCheckRollup: rollup }));
  const read = () => JSON.parse(readFileSync(state, 'utf8'));

  view('Reviewer note');
  await syncSummary(1, work);
  let body: string = read().body;
  assert.ok(body.startsWith(`Reviewer note\n\n${start}\n## DF-1: Feature`));
  assert.match(body, /Goal text &lt;!--/);
  assert.match(body, /> It works/);
  assert.match(body, /No implementation summary was reported/);
  assert.match(body, /add feature/);
  assert.match(body, /`src`: new\.ts/);
  assert.match(body, /\.darkfab\/tickets\/DF-1\.json/);
  assert.match(body, /\*\*not run\*\* — no test run/);
  assert.match(body, /"verify" \(required\): \*\*not run\*\*/);
  assert.doesNotMatch(body, /\*\*passed\*\*/);

  const snapshot = json({ ticket: { revision: 1 } });
  run("INSERT INTO runs(ticket_id,role,provider,snapshot,status,result) VALUES (1,'implement','codex',?,'pass',?)", snapshot, json({ summary: 'Added the feature' }));
  run("INSERT INTO runs(ticket_id,role,provider,snapshot,status,result,head_sha) VALUES (1,'test','codex',?,'pass',?,?)", snapshot, json({ summary: 'Old success' }), 'a'.repeat(40));
  run("INSERT INTO runs(ticket_id,role,provider,snapshot,status,result) VALUES (1,'test','codex',?,'blocked',?)", snapshot, json({ error: 'No browser' }));
  run("INSERT INTO checks(ticket_id,run_id,kind,status,evidence,head_sha) VALUES (1,3,'command','fail','Command: npm test\nExit: 1\nsecret output',?)", head);
  view(`${body}\n\nAdded by a reviewer`, [{ __typename: 'CheckRun', name: 'verify', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://github.invalid/run/1' }]);
  await syncSummary(1, work);
  body = read().body;
  assert.ok(body.startsWith('Reviewer note\n\n') && body.endsWith(`${end}\n\nAdded by a reviewer`));
  assert.equal(body.split(start).length, 2);
  assert.match(body, /> Added the feature/);
  assert.match(body, /earlier commit aaaaaaa, does not verify the current head\): \*\*passed\*\*/);
  assert.match(body, /\*\*blocked\*\* — No browser/);
  assert.match(body, /Command: npm test; Exit: 1/);
  assert.doesNotMatch(body, /secret output/);
  assert.match(body, /"verify" \(commit \w{7}\): \*\*failed\*\*.*\[details\]\(https:\/\/github\.invalid\/run\/1\)/);

  const writes = read().writes;
  await syncSummary(1, work);
  assert.equal(read().writes, writes);

  view(`${start}\nbroken`);
  await assert.rejects(syncSummary(1, work), /Invalid DarkFab summary markers/);
  assert.equal(read().body, `${start}\nbroken`);

  // An edit made while the summary is being built survives.
  view('Note');
  writeFileSync(state, JSON.stringify({ ...read(), edit: '\n\nLate reviewer edit' }));
  await syncSummary(1, work);
  assert.ok(read().body.startsWith('Note\n\nLate reviewer edit\n\n'));

  // An edit saved between the last read and the write is restored from the edit history.
  const raced = (race: string) => writeFileSync(state, JSON.stringify({ body: 'Note', headRefOid: head, statusCheckRollup: [], race, history: [{ createdAt: '0', diff: 'Note' }] }));
  raced('Note\n\nSaved during the write');
  await syncSummary(1, work);
  assert.ok(read().body.startsWith(`Note\n\nSaved during the write\n\n${start}`) && read().body.endsWith(end));
  assert.equal(read().body.split(start).length, 2);
  raced(`${start}\nhalf finished edit`);
  await assert.rejects(syncSummary(1, work), /Invalid DarkFab summary markers/);
  assert.equal(read().body, `${start}\nhalf finished edit`);

  // Without a readable history nothing is written; an unverifiable write is reported.
  view('Note');
  writeFileSync(state, JSON.stringify({ ...read(), noHistory: true }));
  await assert.rejects(syncSummary(1, work));
  assert.equal(read().body, 'Note');
  assert.equal(read().writes, undefined);
  view('Note');
  writeFileSync(state, JSON.stringify({ ...read(), lost: true }));
  await assert.rejects(syncSummary(1, work), /could not verify/);

  // A run stored as complete reports its outcome, not "not run".
  run("UPDATE runs SET status='complete',result=? WHERE id=3", json({ outcome: 'fail', summary: 'Completed with findings' }));
  view('Note');
  await syncSummary(1, work);
  assert.match(read().body, /\*\*failed\*\* — Completed with findings/);

  // Many results shorten the evidence but never drop an entry.
  for (let i = 0; i < 250; i++) run("INSERT INTO runs(ticket_id,role,provider,snapshot,status,result) VALUES (1,'test','codex',?,'pass',?)", snapshot, json({ summary: 'x'.repeat(400) }));
  view('Note');
  await syncSummary(1, work);
  body = read().body;
  assert.ok(body.length <= 65_536 && body.endsWith(end));
  assert.equal(body.match(/^- Test agent, run /gm)!.length, 252);
  assert.match(body, /#### GitHub checks/);
  view('y'.repeat(60_000));
  await assert.rejects(syncSummary(1, work), /too long for the DarkFab summary/);
  assert.equal(read().body.length, 60_000);

  // Background reconciliation reports broken markers once instead of swallowing them.
  mkdirSync(join(dir, 'data', 'worktrees'), { recursive: true });
  git('worktree', 'add', '--detach', join(dir, 'data', 'worktrees', 'ticket-1'));
  run("UPDATE tickets SET status='test' WHERE id=1");
  view(`${start}\nbroken`);
  const { reconcilePullRequests } = await import('./engine/pull-requests.ts');
  await reconcilePullRequests();
  await reconcilePullRequests();
  assert.equal(row('SELECT flag FROM tickets WHERE id=1')!.flag, 'needs_human');
  assert.equal(rows("SELECT * FROM comments WHERE body LIKE '%Invalid DarkFab summary markers%'").length, 1);
  assert.equal(read().body, `${start}\nbroken`);

  // Other failures during reconciliation are reported once as well.
  writeFileSync(state, JSON.stringify({ body: 'Note', headRefOid: head, noHistory: true }));
  await reconcilePullRequests();
  await reconcilePullRequests();
  assert.equal(rows("SELECT * FROM comments WHERE body LIKE 'Pull request description not updated%'").length, 1);
});
