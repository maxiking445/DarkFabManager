import { Panel, PanelHead } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { invalidAgent } from '../../lib/agents.ts';
import { avatarGlyph } from '../../lib/labels.ts';
import { roleNames } from '../agents/RoleSelector.tsx';
import type { AgentDraft } from '../../services/types.ts';

/** Worker profiles as clickable tiles; a tile opens the agent dialog. */
export function AgentsTab({ onEdit }: { onEdit: (agent: AgentDraft) => void }) {
  const { state } = useWorkspace();
  const roleCatalog = state.roleCatalog || [];
  return <Panel>
    <PanelHead title="Worker profiles" />
    <div className="provider-grid">{state.agents.map(agent =>
      <button className={'provider agent-tile ' + (invalidAgent(agent) ? 'invalid' : '')} key={agent.id}
        onClick={() => onEdit({ ...agent, role: undefined })}>
        <span className="profile-glyph">{avatarGlyph(agent.avatar, '✦')}</span>
        <strong>{agent.name || 'Unnamed agent'}</strong>
        <small>{roleNames(roleCatalog, agent.roles)} · {agent.provider || 'Provider missing'} {agent.model || 'Model missing'}</small>
        <small>{agent.capabilities || 'General worker'}</small>
      </button>)}
    </div>
  </Panel>;
}
