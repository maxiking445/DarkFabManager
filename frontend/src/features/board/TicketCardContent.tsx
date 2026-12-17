import type { ReactNode } from 'react';
import { plainPreview } from '../markdown/rules.ts';
import { faArrowUpRightFromSquare, faClock } from '@fortawesome/free-solid-svg-icons';
import { Fa } from '../../components/ui/Fa.tsx';
import type { Ticket } from '../../services/types.ts';
import { Badge } from '../../components/ui/index.ts';
import { AssigneeIdentity } from '../tickets/TicketAssignee.tsx';

/** What a ticket card on the board shows. */
export function TicketCardContent({ ticket, activity }: { ticket: Ticket; activity?: ReactNode }) {
  return <>
    <div className="card-top">
      <span>DF-{ticket.id}</span>
    </div>
    <strong>{ticket.title}</strong>
    <p>{plainPreview(ticket.description) || 'No description yet'}</p>
    {activity}
    <div className="card-foot">
      {ticket.flag ? <Badge status={ticket.flag} /> : <span className="muted">No blockers</span>}
      {ticket.needs_attention && ticket.flag !== 'needs_human' && <Badge status="needs_human" />}
      {ticket.retry_at && <span title={`Automatic retry #${ticket.retry_count}`}><Fa icon={faClock} /> Retry {new Date(ticket.retry_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>}
      {ticket.pr_url && <span>PR <Fa icon={faArrowUpRightFromSquare} /></span>}
      <AssigneeIdentity assignee={ticket.assignee} compact />
    </div>
  </>;
}
