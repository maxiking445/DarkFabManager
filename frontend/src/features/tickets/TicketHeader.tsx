import { faArrowUpRightFromSquare } from '@fortawesome/free-solid-svg-icons';
import { Fa } from '../../components/ui/Fa.tsx';
import type { AssigneeInput, TicketDetail } from '../../services/types.ts';
import { Badge, Button, PageTitle } from '../../components/ui/index.ts';
import { RESUMABLE_FLAGS } from '../../lib/labels.ts';
import { TicketAssignee } from './TicketAssignee.tsx';

type Props = {
  ticket: TicketDetail;
  onAssignee: (input: AssigneeInput) => Promise<void>;
  onEdit: () => void;
  onDelete: () => void;
  onApprove: () => void;
  onMoveToTop: () => void;
  onResume: () => void;
  onPause: () => void;
};

/** Title, status line and the actions that apply to the ticket's current state. */
export function TicketHeader({ ticket, onAssignee, onEdit, onDelete, onApprove, onMoveToTop, onResume, onPause }: Props) {
  const resumable = RESUMABLE_FLAGS.includes(ticket.flag) || (['question', 'needs_human'].includes(ticket.flag) && ticket.status !== 'draft');
  const unanswered = ticket.status === 'draft' && !!ticket.question_set?.questions.some(q => q.required
    && !ticket.question_set!.answers.some(a => a.id === q.id && (a.values.length > 0 || !!a.text)));
  return <>
    <PageTitle
      eyebrow={`TICKET DF-${ticket.id} · REVISION ${ticket.revision}`}
      title={ticket.title}
      actions={<div className="button-group">
        <Button onClick={onEdit}>Edit</Button>
        <Button variant="danger" onClick={onDelete}>Delete</Button>
        {ticket.status === 'draft' && <Button variant="primary" onClick={onApprove} disabled={unanswered} title={unanswered ? 'Answer all required questions first' : undefined}>Approve for Ready Check</Button>}
        {ticket.can_move_to_top && <Button onClick={onMoveToTop}>Move to top of queue</Button>}
        {ticket.flag === 'paused'
          ? <Button variant="primary" onClick={onResume}>Resume</Button>
          : resumable
            ? <Button variant="primary" onClick={onResume}>Retry / resume</Button>
            : ticket.status !== 'done' && <Button onClick={onPause}>Pause</Button>}
      </div>}>
      <div className="status-line">
        <Badge status={ticket.status} />
        {ticket.flag && <Badge status={ticket.flag} />}
        <span>{ticket.ticket_type || 'story'}</span>
        {ticket.pr_url && <a href={ticket.pr_url} target="_blank">Open pull request <Fa icon={faArrowUpRightFromSquare} /></a>}
      </div>
    </PageTitle>
    <TicketAssignee ticket={ticket} onChange={onAssignee} />
    {ticket.wait_reason && <div className="alert warning">{ticket.wait_reason}
      {ticket.retry_at && <p>Automatic retry #{ticket.retry_count} at {new Date(ticket.retry_at).toLocaleString()}</p>}
    </div>}
  </>;
}
