import { faCube, faFolderOpen, faGear, faPlay, faTableColumns, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons';
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core';
import { Fa } from '../ui/Fa.tsx';
import { routeHash, type View } from '../../lib/navigation.ts';

type NavItem = { view: View; icon: IconDefinition; label: string };

const WORKSPACE: NavItem[] = [
  { view: 'board', icon: faTableColumns, label: 'Board' },
  { view: 'runs', icon: faPlay, label: 'Runs' },
  { view: 'decisions', icon: faTriangleExclamation, label: 'Needs attention' }
];
const CONFIGURATION: NavItem[] = [
  { view: 'projects', icon: faFolderOpen, label: 'Projects' },
  { view: 'settings', icon: faGear, label: 'Settings' }
];

type Props = { view: View; projectId: number; settingsTab: string };

/** Main navigation. Items are links so they can be opened in a new tab. */
export function Sidebar({ view, projectId, settingsTab }: Props) {
  const item = ({ view: target, icon, label }: NavItem) =>
    <a key={target} className={view === target ? 'active' : ''}
      href={routeHash(target, projectId, target === 'settings' ? settingsTab : 0)}><Fa icon={icon} className="nav-icon" /><span>{label}</span></a>;
  return <aside className="sidebar">
    <div className="brand">
      <div className="brandmark"><Fa icon={faCube} /></div>
      <div><strong>DarkFab</strong><small>Manager</small></div>
    </div>
    <div className="side-label">WORKSPACE</div>
    {WORKSPACE.map(item)}
    <div className="side-label">CONFIGURATION</div>
    {CONFIGURATION.map(item)}
    <div className="side-bottom"><div className="online-dot" /> Local workspace · MCP ready</div>
  </aside>;
}
