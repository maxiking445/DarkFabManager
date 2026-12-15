import { useRef, type MouseEvent } from 'react';
import { faBell } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import type { Project, Ticket, UserProfile } from '../../services/types.ts';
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
  attention: Ticket[];
  onEditProfile: () => void;
  onOpenTicket: (event: MouseEvent<HTMLAnchorElement>, ticket: Ticket) => void;
};

export function Header({ view, projects, projectId, onSelectProject, profile, attention, onEditProfile, onOpenTicket }: Props) {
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
        aria-label={`Notifications (${attention.length})`} title="Notifications">
        <FontAwesomeIcon icon={faBell} />
        {attention.length > 0 && <span className="notification-count" aria-hidden="true">{attention.length}</span>}
      </button>
      <div id="notifications-menu" className="panel header-menu" popover="auto" ref={notifications}>
        <h2>Notifications</h2>
        {attention.length ? attention.map(ticket =>
          <a key={ticket.id} href={routeHash('ticket', ticket.project_id, ticket.id)} onClick={event => {
            onOpenTicket(event, ticket);
            if (event.defaultPrevented) notifications.current?.hidePopover();
          }}>
            <strong>DF-{ticket.id} · {ticket.title}</strong>
            <small>{ticket.wait_reason || ticket.flag}</small>
          </a>
        ) : <p className="muted">No tickets need your attention.</p>}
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
