import { runBadge } from '@darkfab/contract/run-state';
import type { RunSummary } from '../../services/types.ts';
import { Badge } from '../../components/ui/index.ts';

type Run = Pick<RunSummary, 'status' | 'verdict' | 'result'>;

export function RunBadge({ run }: { run: Run }) {
  const { key, label } = runBadge(run);
  return <Badge status={key} label={label} />;
}

const text = (value: unknown) => typeof value === 'string' ? value : '';
const list = (value: unknown) => Array.isArray(value) ? value.map(String) : [];

/** Findings of a negative verdict, or the details of a run that did not complete cleanly. */
export function RunFindings({ run }: { run: Run }) {
  if (run.status === 'running' || run.status === 'queued') return null;
  const result: Record<string, unknown> = run.result ?? {};
  const error = text(result.error);
  if (run.status === 'complete' && run.verdict === 'pass' && !error) return null;
  const summary = text(result.summary);
  const details = [...list(result.evidence), ...list(result.questions), ...list(result.conflicts)];
  if (!summary && !error && !details.length) return null;
  return <div className="run-findings">
    {summary && <p>{summary}</p>}
    {error && <p>{error}</p>}
    {details.length > 0 && <ul>{details.map((detail, index) => <li key={index}>{detail}</li>)}</ul>}
  </div>;
}
