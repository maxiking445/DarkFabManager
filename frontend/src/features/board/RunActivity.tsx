import type { RoleCatalogEntry, Run } from '../../services/types.ts';

type Props = {
  ticketId: number;
  runs: Pick<Run, 'ticket_id' | 'role' | 'status'>[];
  catalog: Pick<RoleCatalogEntry, 'key' | 'name'>[];
};

/**
 * Indeterminate activity indicator of a ticket's running agent runs; renders nothing without one.
 * Queued runs do not count, and no percentage is shown because runs report none.
 */
export function RunActivity({ ticketId, runs, catalog }: Props) {
  const active = runs.filter(run => run.ticket_id === ticketId && run.status === 'running');
  if (!active.length) return null;
  const roles = [...new Set(active.map(run => catalog.find(role => role.key === run.role)?.name || run.role))];
  const label = `Running${active.length > 1 ? ` (${active.length})` : ''}: ${roles.join(', ')}`;
  return <div className="run-activity">
    <span>{label}</span>
    <div className="run-activity-track" role="progressbar" aria-label={`DF-${ticketId} ${label}`} />
  </div>;
}
