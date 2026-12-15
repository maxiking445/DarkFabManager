import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import type { RoleDraft } from '../../services/types.ts';

/** One tile per role of the catalog; a tile opens the role dialog. */
export function RolesTab({ onEdit }: { onEdit: (role: RoleDraft) => void }) {
  const { state } = useWorkspace();
  const globalPrompt = (role: string) => state.roles.find(x => x.role === role && x.project_id === 0)?.instructions || '';
  return <div className="tile-grid">{(state.roleCatalog || []).map(role =>
    <button className="role-tile" key={role.key} onClick={() => onEdit({ role: role.key, scope: 0, instructions: globalPrompt(role.key) })}>
      <span className="role-icon">{role.icon || '✦'}</span>
      <strong>{role.name}</strong>
      <small>{state.agents.filter(agent => agent.roles.includes(role.key)).length} agents</small>
      <p>{globalPrompt(role.key) || 'Default instructions'}</p>
    </button>)}
  </div>;
}
