import { useEffect, useState, type MouseEvent } from 'react';
import { api } from '../../services/client.ts';
import { QuestionForm } from '../tickets/QuestionForm.tsx';
import type { Ticket, TicketDetail } from '../../services/types.ts';
import { Badge, Page, PageTitle } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { routeHash } from '../../lib/navigation.ts';

type Props = { onOpenTicket: (event: MouseEvent<HTMLAnchorElement>, ticket: Ticket) => void };

/** Tickets that wait for a human decision or an external prerequisite. */
export function DecisionsView({ onOpenTicket }: Props) {
  const { state } = useWorkspace();
  const { act } = useWorkspace();
  const waiting = state.tickets.filter(t => t.needs_attention);
  const [questions, setQuestions] = useState<Record<number, NonNullable<TicketDetail['question_set']>>>({});
  const key = waiting.filter(t => t.flag === 'question').map(t => `${t.id}:${t.updated_at ?? ''}`).join(',');
  useEffect(() => {
    let live = true;
    const ids = waiting.filter(t => t.flag === 'question').map(t => t.id);
    void Promise.all(ids.map(id => api.ticket(id).then(d => [id, d.question_set] as const, () => [id, null] as const))).then(entries => {
      if (live) setQuestions(Object.fromEntries(entries.filter((e): e is readonly [number, NonNullable<TicketDetail['question_set']>] => !!e[1])));
    });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, state.tickets.length]);
  return <Page>
    <PageTitle eyebrow="HUMAN INPUT" title="Needs attention" description="Tickets waiting for your decision or an external prerequisite." />
    <div className="list">{waiting.map(t => <div key={t.id}>
      <a className="list-row action-row" href={routeHash('ticket', t.project_id, t.id)} data-ticket-id={t.id}
        onClick={e => onOpenTicket(e, t)} aria-haspopup="dialog">
        <div><strong>DF-{t.id} · {t.title}</strong><small>{t.wait_reason || t.flag}</small></div>
        <Badge status={t.flag} />
      </a>
      {questions[t.id] && <QuestionForm key={questions[t.id].run_id} set={questions[t.id]} ticketId={t.id}
        onSubmit={payload => act(() => api.answerQuestions(t.id, payload), payload.resubmit ? 'Answers saved and ticket resubmitted' : 'Answers saved')} />}
    </div>)}
    </div>
  </Page>;
}
