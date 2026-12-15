import { useEffect, useState, type MouseEvent } from 'react';
import { api } from '../../services/client.ts';
import type { InstructionSnapshot, Project, Ticket, TicketDetail, TicketLink } from '../../services/types.ts';
import { Badge, Button, Panel } from '../../components/ui/index.ts';
import { routeHash } from '../../lib/navigation.ts';
import { ROLES } from '../../lib/labels.ts';
import { Avatar } from '../../components/ui/Avatar.tsx';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { RichText } from './RichText.tsx';

/** Read-only description of the work. */
type OpenTicket = (event: MouseEvent<HTMLAnchorElement>, target: Pick<Ticket, 'id' | 'project_id'>) => void;

export function DescriptionPanel({ ticket, onOpen }: { ticket: TicketDetail; onOpen: OpenTicket }) {
  const rich = (text: string) => <RichText text={text} onOpen={onOpen} />;
  const capabilities = Object.entries(ticket.required_capabilities || {})
    .map(([role, skills]) => `${role}: ${skills.join(', ')}`).join(' · ');
  return <Panel>
    <h2>Description</h2><p className="prose">{ticket.description ? rich(ticket.description) : 'No description.'}</p>
    <h2>Desired behavior</h2><p className="prose">{ticket.desired_behavior ? rich(ticket.desired_behavior) : 'Not specified.'}</p>
    <h2>Unacceptable behavior</h2><p className="prose">{ticket.unacceptable_behavior ? rich(ticket.unacceptable_behavior) : 'Not specified.'}</p>
    <h2>Required capabilities</h2><p className="prose">{capabilities || 'None.'}</p>
    <h2>Acceptance criteria</h2><p className="prose">{ticket.acceptance ? rich(ticket.acceptance) : 'No criteria.'}</p>
    <h2>Instructions</h2><p className="prose">{ticket.instructions ? rich(ticket.instructions) : 'Use project defaults.'}</p>
    <h2>Test instructions</h2><p className="prose">{ticket.test_instructions ? rich(ticket.test_instructions) : 'Use project defaults.'}</p>
  </Panel>;
}

type DiscussionProps = {
  ticket: TicketDetail;
  comment: string;
  onChange: (comment: string) => void;
  onSubmit: () => void;
  onOpen: OpenTicket;
};

export function DiscussionPanel({ ticket, comment, onChange, onSubmit, onOpen }: DiscussionProps) {
  const { state: { profile } } = useWorkspace();
  return <Panel>
    <h2>Discussion</h2>
    {ticket.comments?.map(c => <div className="comment" key={c.id}>
      <div className="comment-author">
        {c.author === 'User' && profile && <Avatar name={profile.name} image={profile.avatar} />}
        <strong>{c.author === 'User' ? profile?.name ?? c.author : c.author_display ?? c.author}</strong><small>{c.created_at}</small>
      </div>
      <p><RichText text={c.body} onOpen={onOpen} /></p>
    </div>)}
    <textarea placeholder="Add a comment or answer a question…" value={comment} onChange={e => onChange(e.target.value)} />
    <Button variant="primary" onClick={onSubmit}>Comment</Button>
  </Panel>;
}

type DependenciesProps = {
  ticket: TicketDetail;
  /** Other tickets of the same project that can be depended on. */
  candidates: Ticket[];
  onChange: (ids: number[]) => void;
};

export function DependenciesPanel({ ticket, candidates, onChange }: DependenciesProps) {
  const current = ticket.dependencies || [];
  return <Panel>
    <h2>Dependencies</h2>
    <div className="checkbox-list">{candidates.map(t => <label key={t.id}>
      <input type="checkbox" checked={current.includes(t.id)}
        onChange={e => onChange(e.target.checked ? [...current, t.id] : current.filter(x => x !== t.id))} /> DF-{t.id} {t.title}
    </label>)}</div>
    {!candidates.length && <p className="muted">No other tickets.</p>}
  </Panel>;
}

type LinksProps = {
  ticket: TicketDetail;
  /** Project of the open ticket; its tickets are listed first in search results. */
  projectId: number;
  projects: Project[];
  onLink: (target: TicketLink) => void;
  onUnlink: (target: TicketLink) => void;
  onOpen: (event: MouseEvent<HTMLAnchorElement>, target: TicketLink) => void;
};

/** Informational ticket links across all projects. They never change workflow dependencies. */
export function LinksPanel({ ticket, projectId, projects, onLink, onUnlink, onOpen }: LinksProps) {
  const [query, setQuery] = useState('');
  const [project, setProject] = useState('');
  const [results, setResults] = useState<TicketLink[]>([]);
  useEffect(() => {
    if (!query.trim()) { setResults([]); return; }
    let active = true;
    const timer = setTimeout(() => {
      void api.searchTickets(query, projectId, Number(project) || undefined)
        .then(found => { if (active) setResults(found); })
        .catch(() => { if (active) setResults([]); });
    }, 180);
    return () => { active = false; clearTimeout(timer); };
  }, [query, project, projectId, ticket.links]);
  const linked = new Set((ticket.links || []).map(l => l.id));
  const candidates = results.filter(r => r.id !== ticket.id && !linked.has(r.id));
  return <Panel>
    <h2>Linked tickets</h2>
    <p className="muted">Links connect tickets without changing workflow dependencies.</p>
    <label className="field"><span>Search by ticket ID, title, or project</span>
      <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search tickets…" /></label>
    <label className="field"><span>Filter by project</span>
      <select value={project} onChange={e => setProject(e.target.value)}>
        <option value="">All projects</option>
        {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>
    {candidates.map(result => <div className="linked-search-row" key={result.id}>
      <span>DF-{result.id} · {result.title}<small>{result.project_name} · {result.status}</small></span>
      <Button onClick={() => onLink(result)}>Link</Button>
    </div>)}
    {query.trim() && !candidates.length && <p className="muted">No matching tickets.</p>}
    {ticket.links?.length
      ? <div className="linked-ticket-list">{ticket.links.map(l => <div className="linked-search-row" key={l.id}>
        <a className="linked-ticket-open" href={routeHash('ticket', l.project_id, l.id)} onClick={e => onOpen(e, l)}>
          <strong>DF-{l.id} · {l.title}</strong><small>{l.project_name} · {l.status}</small>
        </a>
        <Button onClick={() => onUnlink(l)}>Unlink</Button>
      </div>)}</div>
      : <p className="muted">No linked tickets.</p>}
  </Panel>;
}

export function InstructionsPanel({ preview, onSelectRole }: { preview: InstructionSnapshot | null; onSelectRole: (role: string) => void }) {
  return <Panel>
    <h2>Effective instructions</h2>
    <select onChange={e => onSelectRole(e.target.value)} defaultValue="">
      <option value="" disabled>Select role</option>
      {ROLES.map(r => <option key={r} value={r}>{r}</option>)}
    </select>
    {preview && <pre className="snapshot">{JSON.stringify(preview, null, 2)}</pre>}
  </Panel>;
}

export function ChecksPanel({ ticket }: { ticket: TicketDetail }) {
  return <Panel>
    <h2>Checks</h2>
    {ticket.checks?.map(c => <div className="check" key={c.id}><Badge status={c.status} /> <span>{c.kind}</span><small>{c.evidence}</small></div>)}
    {!ticket.checks?.length && <p className="muted">No checks yet.</p>}
  </Panel>;
}

type WorkHistoryProps = {
  ticket: TicketDetail;
  projectId: number;
  onFollow: (event: MouseEvent<HTMLAnchorElement>) => void;
};

export function WorkHistoryPanel({ ticket, projectId, onFollow }: WorkHistoryProps) {
  return <Panel>
    <h2>Work history</h2>
    {ticket.assignment_activity?.length > 0 && <ul className="assignment-activity">
      {ticket.assignment_activity.map(entry => <li key={entry.id}>
        {entry.description}<small>{entry.created_at}</small>
      </li>)}
    </ul>}
    {ticket.runs?.map(r => <a className="run-link" key={r.id} href={routeHash('runs', projectId, r.id)} onClick={onFollow}>
      <span>#{r.id} · {r.snapshot?.agent?.name || 'Default agent'} · {r.role} · {r.provider} {r.model} · {r.started_at}</span>
      <Badge status={r.status} />
    </a>)}
  </Panel>;
}
