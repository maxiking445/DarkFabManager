import type { Ticket } from '../../services/types.ts';
import { Badge } from '../../components/ui/index.ts';
import { AssigneeIdentity } from '../tickets/TicketAssignee.tsx';

/** What a ticket card on the board shows. */
export function TicketCardContent({ ticket }: { ticket: Ticket }) {
  return <>
    <div className="card-top">
      <span>DF-{ticket.id}</span>
      <span className={`priority p${ticket.priority}`}>P{ticket.priority}</span>
    </div>
    <strong>{ticket.title}</strong>
    <p>{ticket.description || 'No description yet'}</p>
    <div className="card-foot">
      {ticket.flag ? <Badge status={ticket.flag} /> : <span className="muted">No blockers</span>}
      {ticket.pr_url && <span>PR ↗</span>}
      <AssigneeIdentity assignee={ticket.assignee} compact />
    </div>
  </>;
}
