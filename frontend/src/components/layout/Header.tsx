import { useRef, type MouseEvent } from 'react';
import { faBell } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import type { Notifications, Project, Ticket, UserProfile } from '../../services/types.ts';
import { ThemeToggle } from '../../features/board/ThemeToggle.tsx';
import { routeHash, type View } from '../../lib/navigation.ts';
import { Avatar } from '../ui/Avatar.tsx';
import { Button } from '../ui/index.ts';

const CRUMBS: Record<Exclude<View, 'ticket'>, string> = {
  board: 'Board', runs: 'Runs', decisions: 'Needs attention', projects: 'Projects', settings: 'Settings'
};

type Props = {
  view: Exclude<View, 'ticket'>;
  projects: Project[];
  projectId: number;
  onSelectProject: (id: number) => void;
  profile: UserProfile | null;
  notifications: Notifications;
  tickets: Ticket[];
  onResolveRun: (id: number) => void;
  onEditProfile: () => void;
  onOpenTicket: (event: MouseEvent<HTMLAnchorElement>, ticket: Ticket) => void;
};

export function Header({ view, projects, projectId, onSelectProject, profile, notifications: { count, severity, items }, tickets, onResolveRun, onEditProfile, onOpenTicket }: Props) {
  const notifications = useRef<HTMLDivElement>(null);
  const profileMenu = useRef<HTMLDivElement>(null);
  return <header>
    <div className="crumb">WORKSPACE <span>/</span> {CRUMBS[view]}</div>
    <div className="head-actions">
      {projects.length > 0 && view !== 'projects' &&
        <select aria-label="Project" value={projectId} onChange={e => onSelectProject(Number(e.target.value))}>
          {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>}
      <ThemeToggle />
      <button type="button" className="header-icon" popoverTarget="notifications-menu"
        aria-label={`Notifications (${count}${severity === 'none' ? '' : `, ${severity === 'red' ? 'errors' : 'warnings'}`})`} title="Notifications">
        <FontAwesomeIcon icon={faBell} />
        {count > 0 && <span className={`notification-count ${severity}`} data-severity={severity} aria-hidden="true">{count}</span>}
      </button>
      <div id="notifications-menu" className="panel header-menu" popover="auto" ref={notifications}>
        <h2>Notifications</h2>
        {items.length ? items.map(item => {
          const ticket = item.kind === 'ticket' ? tickets.find(t => t.id === item.ticket_id) : undefined;
          return <div key={item.id} className={`notification-item ${item.severity}`} data-severity={item.severity}>
            <a href={item.link} onClick={event => {
              if (ticket) onOpenTicket(event, ticket);
              if (!ticket || event.defaultPrevented) notifications.current?.hidePopover();
            }}>
              <strong>{item.ticket_id ? `DF-${item.ticket_id} · ` : ''}{item.title}</strong>
              <small>{item.severity === 'red' ? 'Error' : 'Attention'} · {item.type.replace(/_/g, ' ')}{item.project_name && ` · ${item.project_name}`}</small>
              {item.reasons.map(reason => <small key={reason}>{reason}</small>)}
              <small>{item.agent && `${item.agent} · `}{item.created_at && <time dateTime={item.created_at}>{new Date(item.created_at.replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(item.created_at) ? '' : 'Z')).toLocaleString()}</time>}</small>
            </a>
            {item.kind === 'run' && <Button onClick={() => onResolveRun(item.run_id)}>Resolve</Button>}
          </div>;
        }) : <p className="muted">Nothing needs your attention.</p>}
      </div>
      <button type="button" className="header-icon profile-trigger" popoverTarget="profile-menu" aria-label="Profile menu" title={profile?.name}>
        <Avatar name={profile?.name ?? ''} image={profile?.avatar} />
      </button>
      <div id="profile-menu" className="panel header-menu" popover="auto" ref={profileMenu}>
        {profile && <strong>{profile.name}</strong>}
        <Button onClick={() => { profileMenu.current?.hidePopover(); onEditProfile(); }}>
          {profile ? 'Edit profile' : 'Set up your profile'}
        </Button>
      </div>
    </div>
  </header>;
}
