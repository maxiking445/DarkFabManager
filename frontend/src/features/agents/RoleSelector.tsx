import type { RoleCatalogEntry } from '../../services/types.ts';
import { RoleIcon } from '../settings/RoleIcon.tsx';

type Role = Pick<RoleCatalogEntry, 'key' | 'name'> & { icon?: string };

export function roleNames(catalog: Role[], selected: string[]) {
  return selected.map(key => catalog.find(role => role.key === key)?.name || key).join(', ') || 'No roles selected';
}

type Props = { catalog: Role[]; selected: string[]; onChange: (roles: string[]) => void };

export function RoleSelector({ catalog, selected, onChange }: Props) {
  return <details className="field role-selector">
    <summary>Roles · {roleNames(catalog, selected)}</summary>
    <div className="role-checks">
      {catalog.map(({ key, name, icon }) => <label key={key}>
        <input type="checkbox" checked={selected.includes(key)}
          onChange={event => onChange(event.target.checked
            ? [...selected, key]
            : selected.filter(role => role !== key))} />
        <RoleIcon icon={icon} /> {name}
      </label>)}
    </div>
  </details>;
}
