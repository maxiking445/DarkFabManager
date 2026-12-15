import { useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent, type ReactNode } from 'react';
import { manualMoveError, ticketColumns, type BulkMoveResult } from '@darkfab/contract/ticket-status';
import { MoveTicketDialog } from './MoveTicketDialog.tsx';
import { routeHash } from '../../lib/navigation.ts';

type BoardTicket = { id: number; project_id: number; status: string; title: string };
type Move = { ids: number[]; selected: boolean };
type PendingMove = Move & { status: string; destination: string };
type StatusMenu = Move & { source: HTMLElement; x: number; y: number };

type Props<T extends BoardTicket> = {
  tickets: T[];
  onOpenTicket: (event: MouseEvent<HTMLAnchorElement>, ticket: T) => void;
  renderCard: (ticket: T) => ReactNode;
  moveTicket: (id: number, status: string, comment: string) => Promise<unknown>;
  moveSelected: (ids: number[], status: string, comment: string) => Promise<BulkMoveResult>;
  refresh: () => Promise<void>;
};

function ticketCount(count: number) {
  return `${count} ticket${count === 1 ? '' : 's'}`;
}

export function TicketBoard<T extends BoardTicket>({ tickets, onOpenTicket, renderCard, moveTicket, moveSelected, refresh }: Props<T>) {
  const [selection, setSelected] = useState<number[]>([]);
  const [drag, setDrag] = useState<Move | null>(null);
  const dragMove = useRef<Move | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingMove | null>(null);
  const [menu, setMenu] = useState<StatusMenu | null>(null);
  const popover = useRef<HTMLDivElement>(null);
  const selectionStatus = useRef<HTMLSpanElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const statuses = new Map(tickets.map(ticket => [ticket.id, ticket.status]));
  const selected = selection.filter(id => statuses.has(id));
  const selectedIds = new Set(selected);
  const draggedIds = new Set(drag?.ids);
  const dragCount = drag ? drag.ids.length - countAtDestination(drag, target) : 0;

  useLayoutEffect(() => {
    if (!menu || !popover.current) return;
    menu.source.focus({ preventScroll: true });
    popover.current.showPopover();
    popover.current.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, [menu]);

  function moveFor(id: number): Move {
    return selectedIds.has(id) ? { ids: selected, selected: true } : { ids: [id], selected: false };
  }

  function endDrag() {
    dragMove.current = null;
    setDrag(null);
    setTarget(null);
  }

  function beginDrag(event: DragEvent<HTMLAnchorElement>, id: number) {
    if (busy) {
      event.preventDefault();
      return;
    }
    event.currentTarget.focus({ preventScroll: true });
    event.dataTransfer.setData('ticket-id', String(id));
    event.dataTransfer.effectAllowed = 'move';
    const move = moveFor(id);
    dragMove.current = move;
    setDrag(move);
    setError('');
    setNotice('');
  }

  function countAtDestination(move: Move, status: string | null) {
    return move.ids.filter(id => statuses.get(id) === status).length;
  }

  function inDestination(move: Move, status: string) {
    return countAtDestination(move, status) === move.ids.length;
  }

  function requestMove(move: Move, status: string, destination: string) {
    if (busy || inDestination(move, status)) return;
    setNotice('');
    const reason = manualMoveError(status);
    if (reason) {
      setError(move.selected ? `Could not move ${move.ids.map(id => `DF-${id}`).join(', ')}. ${reason}.` : reason);
      return;
    }
    setError('');
    setPending({ ...move, status, destination });
  }

  async function confirmMove(comment: string) {
    if (!pending) return;
    const { ids, selected: movingSelection, status, destination } = pending;
    setPending(null);
    setBusy(true);
    // Keep an on-board focus target if the initiating control is disabled or its card moves.
    selectionStatus.current?.focus({ preventScroll: true });
    try {
      if (!movingSelection) {
        await moveTicket(ids[0], status, comment);
        setNotice(`DF-${ids[0]} moved to ${destination}.`);
      } else {
        const { moved, unchanged, failed } = await moveSelected(ids, status, comment);
        if (!failed.length || moved.length) setSelected(failed.map(item => item.id));
        if (failed.length) {
          const details = failed.map(({ id, reason }) => `DF-${id} (${reason})`).join(', ');
          const summary = moved.length ? `Moved ${ticketCount(moved.length)} to ${destination}.` : 'No tickets moved.';
          setError(`${summary} Could not move ${details}.`);
        } else {
          const alreadyThere = unchanged.length ? ` ${ticketCount(unchanged.length)} already there.` : '';
          setNotice(moved.length ? `Moved ${ticketCount(moved.length)} to ${destination}.${alreadyThere}` : `${ticketCount(unchanged.length)} already in ${destination}.`);
        }
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      setError(`Could not confirm the move for ${ids.map(id => `DF-${id}`).join(', ')}. ${reason}`);
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  return <>
    {/* The toolbar only exists while a multi-selection is active. The status element stays as a focus target and live region. */}
    {selected.length || drag || busy ? <div className="board-selection">
      <span ref={selectionStatus} role="status" tabIndex={-1}>
        {selected.length} selected{drag && ` · Moving ${ticketCount(dragCount)}`}{busy && ' · Moving tickets…'}
      </span>
      <button
        type="button"
        className="ghost"
        disabled={!selected.length || busy}
        aria-haspopup="dialog"
        onClick={event => {
          const source = event.currentTarget;
          const bounds = source.getBoundingClientRect();
          setMenu({ ids: selected, selected: true, source, x: bounds.left, y: bounds.bottom + 4 });
        }}
      >Move selected to…</button>
      <button type="button" className="ghost" disabled={!selected.length || busy} onClick={() => setSelected([])}>
        Clear selection
      </button>
    </div> : <span ref={selectionStatus} role="status" tabIndex={-1} className="board-selection-idle" />}

    {error && <div className="board-feedback alert error" role="alert">{error}</div>}
    {notice && <div className="board-feedback alert success" role="status">{notice}</div>}

    <div className="board">
      {ticketColumns.map(([status, title]) => {
        const cards = tickets.filter(ticket => ticket.status === status);
        const invalid = !!manualMoveError(status);
        const activeTarget = drag && target === status && !inDestination(drag, status);
        return <div
          className={`column${activeTarget ? invalid ? ' drop-forbidden' : ' drop-target' : ''}`}
          key={status}
          onDragOver={event => {
            if (!dragMove.current) return;
            event.preventDefault();
            // Accept the drop event even on a forbidden column so we can explain the restriction.
            event.dataTransfer.dropEffect = 'move';
            setTarget(status);
          }}
          onDragLeave={event => {
            if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
              setTarget(current => current === status ? null : current);
            }
          }}
          onDrop={event => {
            const move = dragMove.current;
            if (!move) return;
            event.preventDefault();
            endDrag();
            requestMove(move, status, title);
          }}
        >
          <div className="column-title"><span>{title}</span><b>{cards.length}</b></div>
          {activeTarget && invalid && <p className="drop-reason">{manualMoveError(status)}</p>}
          <div className="cards">
            {cards.map(ticket => {
              const checked = selectedIds.has(ticket.id);
              const dragging = draggedIds.has(ticket.id);
              return <div
                key={ticket.id}
                className={`board-card${checked ? ' is-selected' : ''}${dragging ? ' is-dragging' : ''}`}
                onContextMenu={event => {
                  if (busy) return;
                  event.preventDefault();
                  const source = event.currentTarget.querySelector('a')!;
                  const bounds = source.getBoundingClientRect();
                  setMenu({
                    ...moveFor(ticket.id),
                    source,
                    x: event.clientX || bounds.left,
                    y: event.clientY || bounds.top,
                  });
                }}
              >
                <a
                  className="ticket-card"
                  draggable={!busy}
                  onDragStart={event => beginDrag(event, ticket.id)}
                  onDragEnd={endDrag}
                  href={routeHash('ticket', ticket.project_id, ticket.id)}
                  data-ticket-id={ticket.id}
                  onClick={event => onOpenTicket(event, ticket)}
                  aria-haspopup="dialog"
                >{renderCard(ticket)}</a>
                <label className="ticket-selection">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busy}
                    aria-label={`Select DF-${ticket.id} ${ticket.title}`}
                    onChange={() => setSelected(current => checked ? current.filter(id => id !== ticket.id) : [...current, ticket.id])}
                  />
                </label>
              </div>;
            })}
          </div>
        </div>;
      })}
    </div>

    {menu && <div
      ref={popover}
      popover="auto"
      role="dialog"
      aria-label={menu.selected ? 'Move selected to' : `Move DF-${menu.ids[0]} to`}
      className="board-move-menu"
      style={{ '--menu-x': `${menu.x}px`, '--menu-y': `${menu.y}px` } as CSSProperties}
      onToggle={event => {
        if (event.newState === 'closed') setMenu(null);
      }}
    >
      <strong>{menu.selected ? `Move ${ticketCount(menu.ids.length)} to` : `Move DF-${menu.ids[0]} to`}</strong>
      {ticketColumns.map(([status, title]) => <button
        type="button"
        key={status}
        disabled={!!manualMoveError(status) || inDestination(menu, status)}
        onClick={() => {
          popover.current?.hidePopover();
          menu.source.focus({ preventScroll: true });
          setMenu(null);
          requestMove(menu, status, title);
        }}
      >{title}</button>)}
      <small>{manualMoveError('done')}</small>
    </div>}

    {pending && <MoveTicketDialog
      ticketIds={pending.ids}
      destination={pending.destination}
      alreadyThere={countAtDestination(pending, pending.status)}
      onCancel={() => setPending(null)}
      onConfirm={comment => void confirmMove(comment)}
    />}
  </>;
}
