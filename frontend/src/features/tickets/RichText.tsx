import { useMemo, type MouseEvent } from 'react';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { isPlainClick } from '../../hooks/useLocationState.ts';
import { routeHash } from '../../lib/navigation.ts';
import { createResolver, splitReferences } from '../../lib/references.ts';
import type { Ticket } from '../../services/types.ts';

type Props = {
  text: string;
  /** Opens the ticket in place; modified clicks and middle clicks fall through to the browser. */
  onOpen: (event: MouseEvent<HTMLAnchorElement>, target: Pick<Ticket, 'id' | 'project_id'>) => void;
};

/** Display-only text in which valid ticket references such as DF-10 become links with a hover preview. */
export function RichText({ text, onOpen }: Props) {
  const { state } = useWorkspace();
  const resolve = useMemo(() => createResolver(state.projects, state.tickets), [state.projects, state.tickets]);
  const segments = useMemo(() => splitReferences(text, resolve), [text, resolve]);
  return <>{segments.map((segment, index) => {
    if (!('reference' in segment)) return segment.text;
    const { ticket, key } = segment.reference;
    const label = `${key}-${ticket.id}`;
    return <a key={index} className="ticket-ref" href={routeHash('ticket', ticket.project_id, ticket.id)}
      aria-label={`${label}: ${ticket.title} (${ticket.status.replaceAll('_', ' ')})`}
      onClick={event => { if (isPlainClick(event)) onOpen(event, ticket); }}>
      {segment.text}
      <span className="ticket-ref-preview" role="tooltip">
        <strong>{label}</strong><span>{ticket.title}</span><small>{ticket.status.replaceAll('_', ' ')}</small>
      </span>
    </a>;
  })}</>;
}
