import type { Ticket } from '../../services/types.ts';

/** Hover and focus preview shown inside a ticket reference link. */
export function TicketPreview({ ticketKey, ticket }: { ticketKey: string; ticket: Pick<Ticket, 'id' | 'title' | 'status'> }) {
  return <span className="ticket-ref-preview" role="tooltip">
    <strong>{ticketKey}-{ticket.id}</strong><span>{ticket.title}</span><small>{ticket.status.replaceAll('_', ' ')}</small>
  </span>;
}
