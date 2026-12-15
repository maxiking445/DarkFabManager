import { useLayoutEffect, useRef, type ReactNode } from 'react';

type Props = {
  id: number;
  /** Element that opened the dialog; focus returns there when it closes. */
  trigger: HTMLElement | null;
  /** True while the edit form is shown (focuses the first input instead of the first button). */
  editing: boolean;
  close: () => void;
  children: ReactNode;
};

/** Native modal `<dialog>` that holds the ticket detail or the ticket form. */
export function TicketDialog({ id, trigger, editing, close, children }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const backdrop = useRef(false);

  useLayoutEffect(() => {
    const node = dialog.current!;
    const { scrollX, scrollY } = window;
    node.showModal();
    return () => {
      node.close();
      const opener = trigger?.isConnected && trigger.getClientRects().length ? trigger
        : trigger?.closest('#notifications-menu') ? document.querySelector<HTMLElement>('[popovertarget="notifications-menu"]')
        : document.querySelector<HTMLElement>(`[data-ticket-id="${id}"]`)
          ?? document.querySelector<HTMLElement>('.sidebar .active');
      opener?.focus({ preventScroll: true });
      window.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' });
    };
  }, [id, trigger]);

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.scrollTop = 0;
    node.querySelector<HTMLElement>(editing ? 'input' : 'button')?.focus({ preventScroll: true });
  }, [editing]);

  return <dialog ref={dialog} className="ticket-details" aria-label={`Ticket DF-${id}`}
    onCancel={event => { event.preventDefault(); close(); }}
    onPointerDown={event => { backdrop.current = event.target === event.currentTarget; }}
    onClick={event => { if (backdrop.current && event.target === event.currentTarget) close(); }}>
    <div className="ticket-toolbar">
      <strong>DF-{id}</strong>
      <button className="icon" aria-label="Close ticket" onClick={close}>×</button>
    </div>
    <div className="ticket-body">{children}</div>
  </dialog>;
}
