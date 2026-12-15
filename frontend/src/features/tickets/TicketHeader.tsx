import type { AgentProfile, TicketDetail } from '../../services/types.ts';
import { Badge, Button, PageTitle } from '../../components/ui/index.ts';
import { currentAgent } from '../../lib/agents.ts';
import { avatarGlyph, RESUMABLE_FLAGS } from '../../lib/labels.ts';

type Props = {
  ticket: TicketDetail;
  agents: AgentProfile[];
  onEdit: () => void;
  onDelete: () => void;
  onApprove: () => void;
  onResume: () => void;
  onPause: () => void;
};

/** Title, status line and the actions that apply to the ticket's current state. */
export function TicketHeader({ ticket, agents, onEdit, onDelete, onApprove, onResume, onPause }: Props) {
  const agent = currentAgent(ticket, agents);
  const resumable = !!ticket.flag && RESUMABLE_FLAGS.includes(ticket.flag);
  return <>
    <PageTitle
      eyebrow={`TICKET DF-${ticket.id} · REVISION ${ticket.revision}`}
      title={ticket.title}
      actions={<div className="button-group">
        <Button onClick={onEdit}>Edit</Button>
        <Button variant="danger" onClick={onDelete}>Delete</Button>
        {ticket.status === 'draft' && <Button variant="primary" onClick={onApprove}>Approve for Ready Check</Button>}
        {ticket.flag === 'paused'
          ? <Button variant="primary" onClick={onResume}>Resume</Button>
          : resumable
            ? <Button variant="primary" onClick={onResume}>Retry / resume</Button>
            : ticket.status !== 'done' && <Button onClick={onPause}>Pause</Button>}
      </div>}>
      <div className="status-line">
        <Badge status={ticket.status} />
        {ticket.flag && <Badge status={ticket.flag} />}
        <span>{ticket.ticket_type || 'story'} · Priority P{ticket.priority}</span>
        {ticket.status !== 'done' && ticket.status !== 'draft' &&
          <span>{agent ? avatarGlyph(agent.avatar) : '🤖'} {agent?.name || 'Default agent'}</span>}
        {ticket.pr_url && <a href={ticket.pr_url} target="_blank">Open pull request ↗</a>}
      </div>
    </PageTitle>
    {ticket.wait_reason && <div className="alert warning">{ticket.wait_reason}
      {ticket.retry_at && <p>Automatic retry #{ticket.retry_count} at {new Date(ticket.retry_at).toLocaleString()}</p>}
    </div>}
  </>;
}
