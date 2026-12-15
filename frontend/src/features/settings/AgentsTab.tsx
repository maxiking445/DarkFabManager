import { Panel, PanelHead } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { avatarGlyph } from '../../lib/labels.ts';
import type { AgentDraft } from '../../services/types.ts';
import { AgentTile } from './AgentTile.tsx';

/** Worker profiles as clickable tiles; a tile opens the agent dialog. */
export function AgentsTab({ onEdit }: { onEdit: (agent: AgentDraft) => void }) {
  const { state } = useWorkspace();
  const roleCatalog = state.roleCatalog || [];
  return <Panel>
    <PanelHead title="Worker profiles" />
    <div className="provider-grid">{state.agents.map(agent =>
      <AgentTile key={agent.id} agent={agent} catalog={roleCatalog} glyph={avatarGlyph(agent.avatar, '✦')}
        onEdit={() => onEdit({ ...agent, role: undefined })} />)}
    </div>
  </Panel>;
}
