import { faTriangleExclamation, faPen } from '@fortawesome/free-solid-svg-icons';
import { Fa } from '../../components/ui/Fa.tsx';
import type { AgentDraft } from '../../services/types.ts';
import { roleNames } from '../agents/RoleSelector.tsx';
import { RoleIcon } from './RoleIcon.tsx';

type Profile = Pick<AgentDraft, 'name' | 'roles' | 'provider' | 'model' | 'capabilities'>;

/** One worker profile; a profile with missing required fields is flagged as broken. */
export function AgentTile({ agent, catalog, glyph, onEdit }: {
  agent: Profile;
  catalog: Parameters<typeof roleNames>[0];
  glyph: string;
  onEdit: () => void;
}) {
  const missing = [
    !agent.name?.trim() && 'name',
    !agent.roles.length && 'role',
    !agent.provider?.trim() && 'provider',
    !agent.model?.trim() && 'model',
  ].filter(Boolean);
  const warning = missing.length ? 'Broken agent. Missing ' + missing.join(', ') : '';
  return <button className={'provider agent-tile' + (warning ? ' invalid' : '')}
    title={warning || undefined} onClick={onEdit}>
    <span className="profile-glyph">{glyph}</span>
    <strong>{agent.name || 'Unnamed agent'}</strong>
    {warning && <span className="agent-warning"><Fa icon={faTriangleExclamation} /> {warning}</span>}
    <small>{agent.roles.map(key => <RoleIcon key={key} icon={catalog.find(role => role.key === key)?.icon} />)}{roleNames(catalog, agent.roles)} · {agent.provider || 'Provider missing'} {agent.model || 'Model missing'}</small>
    <small>{agent.capabilities || 'General worker'}</small>
    <Fa icon={faPen} className="tile-edit" />
  </button>;
}
