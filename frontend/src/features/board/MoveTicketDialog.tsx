import { useState } from 'react';
import { Dialog } from '../../components/ui/Dialog.tsx';

type Props = {
  ticketIds: number[];
  destination: string;
  alreadyThere: number;
  onCancel: () => void;
  onConfirm: (comment: string) => void;
};

export function MoveTicketDialog({ ticketIds, destination, alreadyThere, onCancel, onConfirm }: Props) {
  const [comment, setComment] = useState('');

  return (
    <Dialog
      title={ticketIds.length === 1 ? `Move DF-${ticketIds[0]}` : `Move ${ticketIds.length} tickets`}
      description={`Destination ${destination}`}
      onDismiss={onCancel}
      error=""
      actions={<button type="button" className="primary" onClick={() => onConfirm(comment)}>Confirm</button>}
    >
      {ticketIds.length > 1 && <p className="move-ticket-ids">{ticketIds.map(id => `DF-${id}`).join(', ')}</p>}
      {alreadyThere > 0 && <p className="move-ticket-ids">
        {ticketIds.length - alreadyThere} will move. {alreadyThere} already in {destination}.
      </p>}
      <label className="field">
        <span>Comment (optional)</span>
        <textarea value={comment} onChange={event => setComment(event.target.value)} rows={4} />
      </label>
    </Dialog>
  );
}
