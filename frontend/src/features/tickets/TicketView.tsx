import { useState } from 'react';
import { api } from '../../services/client.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { Button, Dialog } from '../../components/ui/index.ts';
import { TicketDialog } from './TicketDialog.tsx';
import { TicketForm } from './TicketForm.tsx';
import { TicketHeader } from './TicketHeader.tsx';
import { QueuePosition } from './QueuePosition.tsx';
import { ChecksPanel, DescriptionPanel, DiscussionPanel, InstructionsPanel, LinksPanel, WorkHistoryPanel } from './TicketPanels.tsx';
import type { TicketSession } from './useTicketSession.ts';

type Props = {
  /** Ticket id from the URL. */
  id: number;
  /** True once the workspace state has been loaded at least once. */
  loaded: boolean;
  session: TicketSession;
};

/** The ticket dialog: details with all their panels, or the edit form. */
export function TicketView({ id, loaded, session }: Props) {
  const { state } = useWorkspace();
  // Holds the ticket id, so the confirmation never carries over to another ticket.
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const {
    act, detail, draft, setDraft, preview, setPreview, comment, setComment, dialogError, setDialogError, dialogNotice,
    saving, original, trigger, sessionId, ticketProject, isNewlyCreated, pendingNavigation, cancelNavigation,
    discardNavigation, closeTicket, followRun, showTicket, saveTicket
  } = session;
  const ticketExists = state.tickets.some(t => t.id === id);
  const sessionAtRender = sessionId.current;
  const stillCurrent = () => sessionAtRender === sessionId.current;

  return <TicketDialog key={id} id={id} trigger={trigger.current} editing={!!draft} close={() => closeTicket()}
    actions={draft && <Button variant="primary" onClick={saveTicket}>Save ticket</Button>}>
    {dialogError && <div role="alert" className="alert error">{dialogError}</div>}
    {dialogNotice && <div role="status" className="alert success">{dialogNotice}</div>}
    {draft
      ? <TicketForm draft={draft} setDraft={setDraft} agents={state.agents} saving={saving} />
      : detail?.id === id
        ? <>
          <TicketHeader ticket={detail}
            onAssignee={input => act(() => api.setAssignee(detail.id, input), detail.needs_attention
              ? 'Next run assignment saved' : 'Assignee updated')}
            onEdit={() => { original.current = detail; setDraft({ ...detail }); }}
            onDelete={() => setDeletingId(detail.id)}
            onApprove={() => act(() => api.approveTicket(detail.id), 'Ready Check started')}
            onMoveToTop={() => act(() => api.moveTicketToTop(detail.id), 'Ticket is at the top of the queue')}
            onResume={() => act(() => api.resumeTicket(detail.id), 'Resumed')}
            onPause={() => act(() => api.pauseTicket(detail.id), 'Paused')} />
          <QueuePosition ticketId={detail.id} onFollow={followRun} />
          <div className="detail-grid">
            <div>
              <LinksPanel ticket={detail} projectId={ticketProject} projects={state.projects}
                onLink={target => void act(() => api.linkTicket(detail.id, target.id), 'Ticket linked')}
                onUnlink={target => void act(() => api.unlinkTicket(detail.id, target.id), 'Ticket unlinked')}
                onOpen={showTicket} />
              <DescriptionPanel ticket={detail} />
              <DiscussionPanel ticket={detail} comment={comment} onChange={setComment}
                onSubmit={() => act(async () => {
                  await api.addComment(detail.id, comment);
                  if (stillCurrent()) setComment(current => current === comment ? '' : current);
                }, 'Comment added')} />
            </div>
            <div>
              <InstructionsPanel preview={preview}
                onSelectRole={role => void api.previewInstructions(detail.id, role)
                  .then(value => { if (stillCurrent()) setPreview(value); })
                  .catch(error => { if (stillCurrent()) setDialogError(String(error)); })} />
              <ChecksPanel ticket={detail} />
              <WorkHistoryPanel ticket={detail} projectId={ticketProject} onFollow={followRun} />
            </div>
          </div>
        </>
        : !dialogError && <p role="status">{loaded && !ticketExists && !isNewlyCreated ? `Ticket DF-${id} is unavailable.` : 'Loading ticket…'}</p>}
    {deletingId === id && detail?.id === id && <Dialog title="Delete ticket" description={`DF-${detail.id}: ${detail.title}`}
      onDismiss={() => setDeletingId(null)}
      actions={<Button variant="danger" onClick={() => {
        setDeletingId(null);
        void act(async () => { await api.deleteTicket(detail.id); if (stillCurrent()) closeTicket(); }, 'Ticket deleted');
      }}>Delete</Button>}>
      <p>This permanently deletes the ticket, including its comments, run history, checks, links and dependencies. This cannot be undone.</p>
      {comment && <p>The unsent comment will be discarded.</p>}
    </Dialog>}
    {pendingNavigation && <Dialog title="Discard unsaved work?" description="Your unsaved ticket edits or comment will be discarded." onDismiss={cancelNavigation}
      dismissLabel="Stay" actions={<Button variant="danger" onClick={discardNavigation}>Discard</Button>}>
      <p>Stay to keep working, or discard the changes and continue navigating.</p>
    </Dialog>}
  </TicketDialog>;
}
