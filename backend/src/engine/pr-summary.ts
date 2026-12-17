// The DarkFab-generated section of a pull request description. Everything outside it belongs to reviewers.
import { row, rows, parse } from '../db.ts';
import { command } from '../process.ts';
import type { AgentOutput } from '../agents.ts';
import { project } from './context.ts';
import { gh } from './git.ts';
import { comment } from './events.ts';
import { needHuman } from './retry.ts';

export const SUMMARY_START = '<!-- darkfab:summary:start -->';
export const SUMMARY_END = '<!-- darkfab:summary:end -->';
/** GitHub rejects longer descriptions. */
const BODY_LIMIT = 65_536;
/** Evidence length per verification entry, shortened step by step so that every entry stays listed. */
const EVIDENCE_LIMITS = [300, 120, 40];
/** A problem with the description that only a human can fix. */
export class SummaryError extends Error {}

/** The run that is being applied right now; the database still lists it as running. */
export type CurrentRun = { id: number; output: AgentOutput };
type Result = 'passed' | 'failed' | 'blocked' | 'pending' | 'not run';

/** Replaces the generated section, or appends it once. Text outside the section is returned untouched. */
export function mergeSummary(body: string, section: string) {
  const starts: number[] = [], ends: { from: number; to: number }[] = [];
  let offset = 0;
  for (const line of body.split('\n')) {
    const text = line.replace(/\r$/, '');
    if (text === SUMMARY_START) starts.push(offset);
    else if (text === SUMMARY_END) ends.push({ from: offset, to: offset + text.length });
    else if (/<!--\s*darkfab:summary/i.test(text)) throw markerError('a marker is misspelled or not on its own line');
    offset += line.length + 1;
  }
  if (!starts.length && !ends.length) {
    const gap = !body || body.endsWith('\n\n') ? '' : body.endsWith('\n') ? '\n' : '\n\n';
    return body + gap + section;
  }
  if (starts.length > 1 || ends.length > 1) throw markerError('a marker appears more than once');
  if (!starts.length || !ends.length) throw markerError('a start or end marker is missing');
  if (ends[0].from < starts[0]) throw markerError('the end marker comes before the start marker');
  return body.slice(0, starts[0]) + section + body.slice(ends[0].to);
}
function markerError(detail: string) {
  return new SummaryError(`Invalid DarkFab summary markers in the pull request description: ${detail}. The description was left unchanged; fix the markers, then resume the ticket.`);
}

/** Text from tickets, agents and checks must not forge markers, notify people or publish credentials. */
function safe(text: unknown) {
  return String(text ?? '')
    .replace(/\r/g, '')
    .replace(/<!--/g, '&lt;!--')
    .replace(/\b(?:gh[pousr]_\w{16,}|github_pat_\w{20,}|sk-[\w-]{16,})/g, '[redacted]')
    .replace(/\bBearer\s+[\w.~+/=-]{8,}/gi, 'Bearer [redacted]')
    .replace(/(https?:\/\/)[^\s/@]+@/g, '$1')
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s)]*/g, '$1')
    .replace(/(^|[^\w.])@(?=\w)/g, '$1@​');
}
function clip(text: string, limit: number) { return text.length > limit ? `${text.slice(0, limit)}…` : text; }
function short(text: unknown, limit = 300) { return clip(safe(text).replace(/\s+/g, ' ').trim(), limit) || 'no evidence recorded'; }
/** Quoting keeps unclosed Markdown in ticket text from swallowing the rest of the description. */
function quote(text: unknown, limit: number, missing: string) {
  return (clip(safe(text).trim(), limit) || missing).split('\n').map(line => `> ${line}`).join('\n');
}

function runResult(status: string): Result {
  if (status === 'pass') return 'passed';
  if (status === 'fail' || status === 'failed') return 'failed';
  if (status === 'blocked') return 'blocked';
  return status === 'running' || status === 'queued' || status === 'pending' ? 'pending' : 'not run';
}
function githubResult(check: any): Result {
  const state = String(check.__typename === 'StatusContext' || check.state ? check.state : check.status === 'COMPLETED' ? check.conclusion : 'PENDING');
  if (state === 'SUCCESS') return 'passed';
  if (['FAILURE', 'ERROR', 'TIMED_OUT', 'STARTUP_FAILURE'].includes(state)) return 'failed';
  if (state === 'ACTION_REQUIRED') return 'blocked';
  return ['PENDING', 'EXPECTED'].includes(state) ? 'pending' : 'not run';
}

function verification(ticket: any, p: any, head: string, github: any[] | undefined, current: CurrentRun | undefined, limit: number) {
  const revisionRuns = rows('SELECT * FROM runs WHERE ticket_id=? ORDER BY id', ticket.id)
    .filter(run => parse<any>(run.snapshot, {}).ticket?.revision === ticket.revision);
  const commit = (sha: string) => sha === head ? `commit ${sha.slice(0, 7)}`
    : sha ? `earlier commit ${sha.slice(0, 7)}, does not verify the current head` : 'tested commit not recorded';

  const agentRuns = revisionRuns.filter(run => run.role === 'test' || run.role === 'review').map(run => {
    const live = current?.id === run.id;
    const output = live ? current!.output : parse<any>(run.result, {});
    const sha = run.head_sha || (live ? head : '');
    return `- ${run.role === 'test' ? 'Test agent' : 'Review agent'}, run ${run.id} (${commit(sha)}): **${runResult(live ? current!.output.outcome : run.status === 'complete' ? output.outcome : run.status)}** — ${short(output.summary ?? output.error, limit)}`;
  });

  const ids = new Set(revisionRuns.map(run => run.id));
  const structured = rows("SELECT * FROM checks WHERE ticket_id=? AND kind IN ('command','http') ORDER BY id", ticket.id)
    .filter(check => ids.has(check.run_id)).map(check => {
      // Command output can contain anything, so only the command and its exit code are published.
      const evidence = check.kind === 'command' ? String(check.evidence).split('\n').slice(0, 2).join('; ') : check.evidence;
      return `- Structured ${check.kind} check, run ${check.run_id} (${commit(check.head_sha)}): **${runResult(check.status)}** — ${short(evidence, Math.min(limit, 200))}`;
    });

  const reported = (github || []).map(check => {
    const name = check.name || check.context || 'unnamed';
    const link = String(check.detailsUrl || check.targetUrl || check.link || '');
    return { name, line: `- GitHub check "${short(name, 100)}" (commit ${head.slice(0, 7)}): **${githubResult(check)}** — ${short(check.conclusion || check.state || check.status, 40)}${/^https?:\/\//.test(link) ? ` ([details](${safe(link).replace(/[\s()]/g, encodeURIComponent)}))` : ''}` };
  });
  const required: string[] = parse<any>(p.definition, {}).requiredChecks || [];
  const missing = required.filter(name => !reported.some(check => check.name === name))
    .map(name => `- GitHub check "${short(name, 100)}" (required): **not run** — no result for commit ${head.slice(0, 7)}`);
  const githubLines = [...reported.map(check => check.line), ...missing];

  return [
    '### Test results', `Current head: \`${head.slice(0, 7)}\`. Ticket revision: ${ticket.revision}. A missing result never counts as passed.`,
    '', '#### Test and review runs', ...(agentRuns.length ? agentRuns : ['- **not run** — no test run for this ticket revision']),
    '', '#### Structured checks', ...(structured.length ? structured : ['- **not run** — no structured check result for this ticket revision']),
    '', '#### GitHub checks', ...(githubLines.length ? githubLines : [`- **not run** — ${github ? 'GitHub reports no checks' : 'no GitHub check results available'} for commit ${head.slice(0, 7)}`])
  ].join('\n');
}

function implementation(ticket: any, current?: CurrentRun) {
  if (current && row('SELECT role FROM runs WHERE id=?', current.id)?.role === 'implement') return current.output.summary;
  const run = rows("SELECT snapshot,result FROM runs WHERE ticket_id=? AND role='implement' AND status='pass' ORDER BY id DESC", ticket.id)
    .find(item => parse<any>(item.snapshot, {}).ticket?.revision === ticket.revision);
  return run ? parse<any>(run.result, {}).summary : '';
}

/** Commits and changed files as Git sees them, so the agent's summary can be checked against them. */
async function changes(p: any, cwd: string) {
  const remote = `origin/${p.target_branch}`;
  const base = (await command('git', ['rev-parse', '-q', '--verify', remote], cwd)).code === 0 ? remote : p.target_branch;
  const commits = (await gitOutput(['log', '--no-merges', '--format=%h %s', `${base}..HEAD`], cwd)).split('\n').filter(Boolean);
  const files = (await gitOutput(['diff', '--name-only', `${base}...HEAD`], cwd)).split('\n').filter(file => file && !file.startsWith('.darkfab/'));
  const components = new Map<string, string[]>();
  for (const file of files.slice(0, 60)) {
    const parts = file.split('/'), component = parts.slice(0, -1).slice(0, 3).join('/') || '(repository root)';
    components.set(component, [...components.get(component) || [], parts.at(-1)!]);
  }
  const listed = [...components].map(([component, names]) => `- \`${safe(component)}\`: ${safe(names.join(', '))}`);
  if (files.length > 60) listed.push(`- …and ${files.length - 60} more files`);
  return {
    components: listed.join('\n') || 'No changed files outside DarkFab metadata.',
    commits: [...commits.slice(0, 20).map(line => `- ${short(line, 150)}`), ...(commits.length > 20 ? [`- …and ${commits.length - 20} more commits`] : [])].join('\n') || '- none'
  };
}
async function gitOutput(args: string[], cwd: string) {
  const result = await command('git', ['-c', 'core.quotepath=off', ...args], cwd);
  if (result.code) throw Error(`git ${args[0]}: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

/** Issue links are only taken from the ticket text or from GitHub, never constructed from guesses. */
async function issueUrls(ticket: any, p: any, cwd: string) {
  const text = [ticket.description, ticket.desired_behavior, ticket.acceptance, ticket.instructions].join('\n');
  const found: string[] = text.match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+/g) || [];
  if (ticket.pr_number) {
    const [owner, name] = String(p.github_repo).split('/');
    try {
      const data = JSON.parse(await gh(['api', 'graphql', '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `number=${ticket.pr_number}`, '-f',
        'query=query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){closingIssuesReferences(first:10){nodes{url}}}}}'], cwd));
      for (const issue of data.data.repository.pullRequest.closingIssuesReferences.nodes) found.push(issue.url);
    } catch { /* The link is optional. */ }
  }
  return [...new Set(found)];
}

/** Collects the facts once and returns a renderer for a section of at most `room` characters. */
export async function prepareSummary(ticket: any, p: any, cwd: string, github?: any[], current?: CurrentRun) {
  const head = await gitOutput(['rev-parse', 'HEAD'], cwd);
  const { components, commits } = await changes(p, cwd);
  const issues = await issueUrls(ticket, p, cwd);
  const goal = [ticket.description, ticket.desired_behavior].map(text => String(text || '').trim()).filter(Boolean).join('\n\n');
  const overview = [
    `## DF-${ticket.id}: ${short(ticket.title, 200)}`,
    `Ticket: \`.darkfab/tickets/DF-${ticket.id}.json\``, ...issues.map(url => `Issue: ${url}`),
    '', '### Goal', quote(goal, 4000, 'No goal recorded.'),
    '', '### Acceptance criteria', quote(ticket.acceptance, 6000, 'No acceptance criteria recorded.'),
    '', '### Implementation summary', 'Reported by the implementation agent; the commits and files below are read from Git.',
    quote(implementation(ticket, current), 3000, 'No implementation summary was reported.'),
    '', '#### Commits', commits, '', '#### Changed components', components
  ].join('\n');
  return (room = BODY_LIMIT) => {
    for (const limit of EVIDENCE_LIMITS) {
      const section = `${SUMMARY_START}\n${overview}\n\n${verification(ticket, p, head, github, current, limit)}\n${SUMMARY_END}`;
      if (section.length <= room) return section;
    }
    throw new SummaryError('The pull request description is too long for the DarkFab summary with all verification results. The description was left unchanged; shorten the text outside the summary markers, then resume the ticket.');
  };
}

/** Brings the pull request description up to date. Does nothing for tickets without a pull request. */
export async function syncSummary(ticketId: number, cwd: string, current?: CurrentRun) {
  const ticket = row('SELECT * FROM tickets WHERE id=?', ticketId);
  if (!ticket?.pr_number) return;
  const p = project(ticket), number = String(ticket.pr_number);
  const view = async (fields: string) => JSON.parse(await gh(['pr', 'view', number, '--repo', p.github_repo, '--json', fields], cwd));
  // Some tokens may not read check results; the description is still updated and says so.
  const data = await view('headRefOid,statusCheckRollup').catch(() => view('headRefOid'));
  const github = data.headRefOid === await gitOutput(['rev-parse', 'HEAD'], cwd) ? data.statusCheckRollup : undefined;
  const render = await prepareSummary(ticket, p, cwd, github, current);
  // GitHub has no conditional write. The edit history shows afterwards what a write replaced, so without it nothing is written.
  // The body is read last, directly before it is written back.
  const history = () => editHistory(ticket, p, cwd);
  await history();
  let written = String((await view('body')).body || ''), source = written;
  const merged = (body: string) => mergeSummary(body, render(BODY_LIMIT - mergeSummary(body, '').length));
  const write = async (body: string) => {
    // The REST API is used because `gh pr edit` fails with older GitHub CLI releases.
    const result = await command('gh', ['api', '--method', 'PATCH', `repos/${p.github_repo}/pulls/${number}`, '--input', '-'], cwd, 120000, JSON.stringify({ body }));
    if (result.code) throw Error(`gh api: ${result.stderr || result.stdout}`);
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    let next: string;
    try { next = merged(source); }
    catch (error) {
      // An overwritten edit that cannot take the summary is put back as the reviewer wrote it.
      if (source !== written) await write(source);
      throw error;
    }
    if (next === written) return;
    await write(next);
    const replaced = await replacedBody(history, next);
    if (replaced === written) return;
    // Someone saved an edit after the read above: apply the summary to that version instead.
    written = next;
    source = replaced;
  }
  throw new SummaryError('The pull request description kept changing while DarkFab updated it. Check its edit history for overwritten text, then resume the ticket.');
}

/** Saved versions of the description, newest first (`diff` holds the full text). Empty while it was never edited. */
async function editHistory(ticket: any, p: any, cwd: string): Promise<{ createdAt: string; diff: string | null }[]> {
  const [owner, name] = String(p.github_repo).split('/');
  const data = JSON.parse(await gh(['api', 'graphql', '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `number=${ticket.pr_number}`, '-f',
    'query=query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){userContentEdits(first:10){nodes{createdAt diff}}}}}'], cwd));
  return [...data.data.repository.pullRequest.userContentEdits.nodes].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/** The description that our write replaced. A write that cannot be verified is reported, never assumed to be safe. */
async function replacedBody(history: () => ReturnType<typeof editHistory>, written: string): Promise<string> {
  for (let attempt = 0; attempt < 3; attempt++) {
    // The history can lag behind the write for a moment.
    if (attempt) await new Promise(resolve => setTimeout(resolve, attempt * 1000));
    const edits = await history().catch(() => []);
    const own = edits.findIndex(edit => edit.diff === written);
    const replaced = own < 0 ? undefined : edits[own + 1]?.diff;
    if (typeof replaced === 'string') return replaced;
  }
  throw new SummaryError('DarkFab updated the pull request description but could not verify from its edit history that no reviewer edit was overwritten. Check the edit history of the description, then resume the ticket.');
}

/** Stops the ticket with the reason, once, when only a human can repair the description. */
export function reportSummaryError(ticketId: number, error: SummaryError) {
  const ticket = row('SELECT status,flag,wait_reason FROM tickets WHERE id=?', ticketId);
  if (!ticket || ticket.wait_reason.includes(error.message)) return;
  // A ticket that already waits for a human keeps that question; the problem is only added as a comment.
  if (ticket.flag !== 'needs_human') return needHuman(ticketId, ticket.status, error.message);
  if (!row('SELECT 1 FROM comments WHERE ticket_id=? AND body=?', ticketId, error.message)) comment(ticketId, 'Manager', error.message);
}
