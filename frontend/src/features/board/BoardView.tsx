import type { Dispatch, MouseEvent, SetStateAction } from 'react';
import { api } from '../../services/client.ts';
import type { Ticket, TicketDraft, TicketStatus } from '../../services/types.ts';
import { Button, Page, PageTitle } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { TicketEditorDialog } from '../tickets/TicketEditorDialog.tsx';
import { TicketBoard } from './TicketBoard.tsx';
import { TicketCardContent } from './TicketCardContent.tsx';

type Props = {
  /** True while a ticket dialog is open; the quick editor is hidden then. */
  ticketOpen: boolean;
  draft: TicketDraft | null;
  setDraft: Dispatch<SetStateAction<TicketDraft | null>>;
  saving: boolean;
  ticketError: string;
  onNewTicket: () => void;
  onNewProject: () => void;
  onOpenTicket: (event: MouseEvent<HTMLAnchorElement>, ticket: Ticket) => void;
  onSaveTicket: () => void;
};

export function BoardView({ ticketOpen, draft, setDraft, saving, ticketError, onNewTicket, onNewProject, onOpenTicket, onSaveTicket }: Props) {
  const { state, project, projectId, refresh } = useWorkspace();
  const tickets = state.tickets.filter(t => t.project_id === projectId);
  return <Page narrow={false}>
    <PageTitle
      eyebrow="PROJECT BOARD"
      title={project?.name || 'Your workspace'}
      description={project ? `${tickets.length} tickets · ${project.github_repo || 'GitHub repository not set'}` : 'Create a project to start managing work.'}
      actions={<Button variant="primary" onClick={project ? onNewTicket : onNewProject}>+ {project ? 'New ticket' : 'New project'}</Button>} />
    {project && <TicketBoard
      key={projectId}
      tickets={tickets}
      onOpenTicket={onOpenTicket}
      refresh={refresh}
      moveTicket={(id, status, comment) => api.moveTicket(id, status as TicketStatus, comment)}
      moveSelected={(ids, status, comment) => api.moveTickets(projectId, ids, status, comment)}
      renderCard={ticket => <TicketCardContent ticket={ticket} agents={state.agents} />} />}
    {!ticketOpen && draft && <TicketEditorDialog draft={draft} setDraft={setDraft} agents={state.agents}
      saving={saving} error={ticketError} onSave={onSaveTicket} />}
  </Page>;
}
