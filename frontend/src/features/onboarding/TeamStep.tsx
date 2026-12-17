import { api } from '../../services/client.ts';
import { Button, SelectField } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { ROLE_LABELS, avatarGlyph } from '../../lib/labels.ts';
import type { AgentDraft } from '../../services/types.ts';
import { agentWarnings, modelLabel, projectOverrides, type Override } from './team.ts';

type Props = {
  projectId: number;
  onSelectProject: (id: number) => void;
  onEdit: (agent: AgentDraft) => void;
};

/** "Your AI team": the saved agent profiles and, for a selected project, its differing role models. */
export function TeamStep({ projectId, onSelectProject, onEdit }: Props) {
  const { state, providers, setProviders, setError } = useWorkspace();
  const project = state.projects.find(p => p.id === projectId);
  const overrides = projectOverrides(project?.definition.roleModels, state.agents);
  const roleName = (key: string) => state.roleCatalog.find(role => role.key === key)?.name ?? ROLE_LABELS[key] ?? key;
  const unstaffed = overrides.filter(o => !state.agents.some(agent => agent.roles.includes(o.role)));

  const overrideLine = (o: Override) => <small key={o.role}>
    Project override for {roleName(o.role)}: {o.provider} · {modelLabel(o.model)}. {o.inEffect
      ? 'In effect, because no agent can be picked for this role.'
      : 'Not in effect while an agent can be picked for this role; the agent’s model is used.'}
  </small>;

  return <>
    {state.projects.length > 0 && <SelectField label="Show project overrides for" value={project?.id ?? 0}
      onChange={e => onSelectProject(Number(e.target.value))}>
      <option value={0}>No project (global agents only)</option>
      {state.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
    </SelectField>}
    <div className="list">{state.agents.map(agent =>
      <div className="list-row" key={agent.id} data-agent-id={agent.id}>
        <div>
          <strong>{avatarGlyph(agent.avatar)} {agent.name || 'Unnamed agent'}{agent.enabled === false && ' (disabled)'}</strong>
          <small>{agent.roles.map(roleName).join(', ') || 'No role'} · {agent.provider || 'No provider'} · {modelLabel(agent.model)}</small>
          {agentWarnings(agent, providers).map(warning => <small className="agent-warning" key={warning}>{warning}</small>)}
          {overrides.filter(o => agent.roles.includes(o.role)).map(overrideLine)}
        </div>
        <Button aria-label={`Edit ${agent.name}`} onClick={() => onEdit({ ...agent, role: undefined })}>Edit</Button>
      </div>)}
    </div>
    {state.agents.length === 0 && <p className="muted">No agents yet.</p>}
    {unstaffed.map(overrideLine)}
    <Button onClick={() => void api.providers().then(setProviders).catch(e => setError(String(e)))}>Refresh models</Button>
  </>;
}
