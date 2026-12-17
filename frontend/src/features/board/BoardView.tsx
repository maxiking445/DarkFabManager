import { useEffect, useRef, useState, type Dispatch, type MouseEvent, type SetStateAction } from 'react';
import { faGithub } from '@fortawesome/free-brands-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { api } from '../../services/client.ts';
import type { Ticket, TicketDraft, TicketStatus } from '../../services/types.ts';
import { Button, Page, PageTitle } from '../../components/ui/index.ts';
import { githubRepoUrl } from '../../lib/github.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { TicketEditorDialog } from '../tickets/TicketEditorDialog.tsx';
import { RunActivity } from './RunActivity.tsx';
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

/** Numeric or DF-style input is an exact ticket ID; anything else is a case-insensitive title fragment. */
export function matchesSearch(ticket: { id: number; title: string }, rawQuery: string) {
  const query = rawQuery.trim();
  if (!query) return true;
  const exactId = /^(?:df-)?(\d+)$/i.exec(query);
  if (exactId) return ticket.id === Number(exactId[1]);
  return ticket.title.toLowerCase().includes(query.toLowerCase());
}

export function BoardView({ ticketOpen, draft, setDraft, saving, ticketError, onNewTicket, onNewProject, onOpenTicket, onSaveTicket }: Props) {
  const { state, project, projectId, refresh } = useWorkspace();
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  useEffect(() => { setSearch(''); }, [projectId]);
  const searching = search.trim() !== '';
  const tickets = state.tickets.filter(t => t.project_id === projectId);
  const filtered = tickets.filter(ticket => {
    if (!matchesSearch(ticket, search)) return false;
    if (!filter) return true;
    if (filter === 'unassigned') return !ticket.assignee || ticket.assignee.kind === 'unassigned';
    if (filter === 'mine') return ticket.assignee?.kind === 'human';
    return ticket.assignee?.agent_id === Number(filter);
  });
  const repoUrl = githubRepoUrl(project?.github_repo);
  return <Page narrow={false}>
    <PageTitle
      eyebrow="PROJECT BOARD"
      title={project?.name || 'Your workspace'}
      description={project ? <>{tickets.length} tickets · {repoUrl
        ? <a href={repoUrl} target="_blank" rel="noopener noreferrer"><FontAwesomeIcon icon={faGithub} /> {project.github_repo} on GitHub</a>
        : (project.github_repo || 'GitHub repository not set')}</> : 'Create a project to start managing work.'}
      actions={<div className="button-group board-actions">
        {project && <div className="board-search" role="search">
          <input ref={searchInput} type="search" aria-label="Search tickets" placeholder="Search tickets" value={search}
            onChange={event => setSearch(event.target.value)} />
          <button type="button" className="ghost" disabled={!search} onClick={() => { setSearch(''); searchInput.current?.focus(); }}>Clear search</button>
        </div>}
        {project && <select aria-label="Filter by assignee" value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="">All assignees</option>
          <option value="mine">Assigned to me</option>
          <option value="unassigned">Unassigned</option>
          {state.agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
        </select>}
        <Button variant="primary" onClick={project ? onNewTicket : onNewProject}>+ {project ? 'New ticket' : 'New project'}</Button>
      </div>} />
    {project && searching && <p className="board-search-status" role="status">
      {filtered.length ? `${filtered.length} of ${tickets.length} tickets match` : 'No tickets match your search.'}
      {!filtered.length && <> <button type="button" className="ghost" onClick={() => { setSearch(''); searchInput.current?.focus(); }}>Clear search</button></>}
    </p>}
    {project && <TicketBoard
      key={`${projectId}:${filter}`}
      tickets={filtered}
      onOpenTicket={onOpenTicket}
      refresh={refresh}
      moveTicket={(id, status, comment) => api.moveTicket(id, status as TicketStatus, comment)}
      moveSelected={(ids, status, comment) => api.moveTickets(projectId, ids, status, comment)}
      renderCard={ticket => <TicketCardContent ticket={ticket}
        activity={<RunActivity ticketId={ticket.id} runs={state.runs} catalog={state.roleCatalog} />} />} />}
    {!ticketOpen && draft && <TicketEditorDialog draft={draft} setDraft={setDraft} agents={state.agents}
      saving={saving} error={ticketError} onSave={onSaveTicket} />}
  </Page>;
}
