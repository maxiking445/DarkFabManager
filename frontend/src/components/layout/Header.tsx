import type { Project } from '../../services/types.ts';
import type { View } from '../../lib/navigation.ts';
import { ThemeToggle } from '../../features/board/ThemeToggle.tsx';

const CRUMBS: Record<Exclude<View, 'ticket'>, string> = {
  board: 'Board', runs: 'Runs', decisions: 'Needs attention', projects: 'Projects', settings: 'Settings'
};

type Props = {
  view: Exclude<View, 'ticket'>;
  projects: Project[];
  projectId: number;
  onSelectProject: (id: number) => void;
};

export function Header({ view, projects, projectId, onSelectProject }: Props) {
  return <header>
    <div className="crumb">WORKSPACE <span>/</span> {CRUMBS[view]}</div>
    <div className="head-actions">
      {projects.length > 0 && view !== 'projects' &&
        <select aria-label="Project" value={projectId} onChange={e => onSelectProject(Number(e.target.value))}>
          {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>}
      <ThemeToggle />
    </div>
  </header>;
}
