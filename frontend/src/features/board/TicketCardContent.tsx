import type { AgentProfile, Ticket } from '../../services/types.ts';
import { Badge } from '../../components/ui/index.ts';
import { currentAgent } from '../../lib/agents.ts';
import { avatarGlyph } from '../../lib/labels.ts';

/** What a ticket card on the board shows. */
export function TicketCardContent({ ticket, agents }: { ticket: Ticket; agents: AgentProfile[] }) {
  const agent = currentAgent(ticket, agents);
  return <>
    <div className="card-top">
      <span>DF-{ticket.id}</span>
      <span className={`priority p${ticket.priority}`}>P{ticket.priority}</span>
    </div>
    <strong>{ticket.title}</strong>
    <p>{ticket.description || 'No description yet'}</p>
    <div className="card-foot">
      {ticket.flag ? <Badge status={ticket.flag} /> : <span className="muted">No blockers</span>}
      {ticket.status !== 'done' && ticket.status !== 'draft' &&
        <span>{agent ? avatarGlyph(agent.avatar) : '🤖'} {agent?.name || 'Default agent'}</span>}
      {ticket.pr_url && <span>PR ↗</span>}
    </div>
  </>;
}
