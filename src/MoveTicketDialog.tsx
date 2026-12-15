import { useLayoutEffect, useRef } from 'react';

type Props = {
  ticketIds: number[];
  destination: string;
  alreadyThere: number;
  onCancel: () => void;
  onConfirm: (comment: string) => void;
};

export function MoveTicketDialog({ ticketIds, destination, alreadyThere, onCancel, onConfirm }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const comment = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    dialog.current!.showModal();
    comment.current!.focus();
  }, []);

  function cancel() {
    dialog.current!.close();
    onCancel();
  }

  return (
    <dialog
      ref={dialog}
      className="modal panel form move-ticket-dialog"
      aria-labelledby="move-ticket-title"
      aria-describedby="move-ticket-destination"
      onCancel={event => {
        event.preventDefault();
        cancel();
      }}
    >
      <form onSubmit={event => {
        event.preventDefault();
        if (!dialog.current!.open) return;
        dialog.current!.close();
        onConfirm(comment.current!.value);
      }}>
        <div className="panel-head">
          <div>
            <h2 id="move-ticket-title">{ticketIds.length === 1 ? `Move DF-${ticketIds[0]}` : `Move ${ticketIds.length} tickets`}</h2>
            <p id="move-ticket-destination">Destination <strong>{destination}</strong></p>
          </div>
          <button type="button" className="icon" aria-label="Close move dialog" onClick={cancel}>×</button>
        </div>
        {ticketIds.length > 1 && <p className="move-ticket-ids">{ticketIds.map(id => `DF-${id}`).join(', ')}</p>}
        {alreadyThere > 0 && <p className="move-ticket-ids">
          {ticketIds.length - alreadyThere} will move. {alreadyThere} already in {destination}.
        </p>}
        <label className="field">
          <span>Comment (optional)</span>
          <textarea ref={comment} rows={4} />
        </label>
        <div className="form-actions">
          <button type="button" className="ghost" onClick={cancel}>Cancel</button>
          <button type="submit" className="primary">Confirm</button>
        </div>
      </form>
    </dialog>
  );
}
