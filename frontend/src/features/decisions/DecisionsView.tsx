import type { MouseEvent } from 'react';
import type { Ticket } from '../../services/types.ts';
import { Badge, Page, PageTitle } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { AUTOMATIC_FLAGS } from '../../lib/labels.ts';
import { routeHash } from '../../lib/navigation.ts';

type Props = { onOpenTicket: (event: MouseEvent<HTMLAnchorElement>, ticket: Ticket) => void };

/** Tickets that wait for a human decision or an external prerequisite. */
export function DecisionsView({ onOpenTicket }: Props) {
  const { state } = useWorkspace();
  const waiting = state.tickets.filter(t => t.flag && !AUTOMATIC_FLAGS.includes(t.flag));
  return <Page>
    <PageTitle eyebrow="HUMAN INPUT" title="Needs attention" description="Tickets waiting for your decision or an external prerequisite." />
    <div className="list">{waiting.map(t =>
      <a className="list-row action-row" key={t.id} href={routeHash('ticket', t.project_id, t.id)} data-ticket-id={t.id}
        onClick={e => onOpenTicket(e, t)} aria-haspopup="dialog">
        <div><strong>DF-{t.id} · {t.title}</strong><small>{t.wait_reason || t.flag}</small></div>
        <Badge status={t.flag} />
      </a>)}
    </div>
  </Page>;
}
