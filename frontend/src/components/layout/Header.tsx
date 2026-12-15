import type { Project } from '../../services/types.ts';
import type { View } from '../../lib/navigation.ts';
import { Button } from '../ui/index.ts';

const CRUMBS: Record<Exclude<View, 'ticket'>, string> = {
  board: 'Board', runs: 'Runs', decisions: 'Needs attention', projects: 'Projects', settings: 'Settings'
};

type Props = {
  view: Exclude<View, 'ticket'>;
  projects: Project[];
  projectId: number;
  onSelectProject: (id: number) => void;
  onRefresh: () => void;
};

export function Header({ view, projects, projectId, onSelectProject, onRefresh }: Props) {
  return <header>
    <div className="crumb">WORKSPACE <span>/</span> {CRUMBS[view]}</div>
    <div className="head-actions">
      {projects.length > 0 && view !== 'projects' &&
        <select value={projectId} onChange={e => onSelectProject(Number(e.target.value))}>
          {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>}
      <Button onClick={onRefresh}>↻ Refresh</Button>
    </div>
  </header>;
}
