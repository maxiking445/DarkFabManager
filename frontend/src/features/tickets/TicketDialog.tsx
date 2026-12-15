import type { ReactNode } from 'react';
import { Dialog } from '../../components/ui/Dialog.tsx';

type Props = {
  id: number;
  /** Element that opened the dialog; focus returns there when it closes. */
  trigger: HTMLElement | null;
  /** True while the edit form is shown. */
  editing: boolean;
  close: () => void;
  actions?: ReactNode;
  children: ReactNode;
};

/** Shared dialog that holds the ticket detail or the ticket form. */
export function TicketDialog({ id, trigger, editing, close, actions, children }: Props) {
  const restoreFocus = () => {
    if (trigger?.isConnected && trigger.getClientRects().length) return trigger;
    if (trigger?.closest('#notifications-menu')) {
      return document.querySelector<HTMLElement>('[popovertarget="notifications-menu"]');
    }
    return document.querySelector<HTMLElement>(`[data-ticket-id="${id}"]`)
      ?? document.querySelector<HTMLElement>('.sidebar .active');
  };
  return <Dialog title={editing ? `Edit DF-${id}` : `Ticket DF-${id}`} onDismiss={close} wide
    restoreFocus={restoreFocus} actions={actions}>
    {children}
  </Dialog>;
}
