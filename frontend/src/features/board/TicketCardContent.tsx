import { faArrowUpRightFromSquare } from '@fortawesome/free-solid-svg-icons';
import { Fa } from '../../components/ui/Fa.tsx';
import type { Ticket } from '../../services/types.ts';
import { Badge } from '../../components/ui/index.ts';
import { AssigneeIdentity } from '../tickets/TicketAssignee.tsx';

/** What a ticket card on the board shows. */
export function TicketCardContent({ ticket }: { ticket: Ticket }) {
  return <>
    <div className="card-top">
      <span>DF-{ticket.id}</span>
    </div>
    <strong>{ticket.title}</strong>
    <p>{ticket.description || 'No description yet'}</p>
    <div className="card-foot">
      {ticket.flag ? <Badge status={ticket.flag} /> : <span className="muted">No blockers</span>}
      {ticket.pr_url && <span>PR <Fa icon={faArrowUpRightFromSquare} /></span>}
      <AssigneeIdentity assignee={ticket.assignee} compact />
    </div>
  </>;
}
