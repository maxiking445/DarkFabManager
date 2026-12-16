import { useOptionalWorkspace } from '../../context/WorkspaceContext.tsx';
import { RoleIcon } from '../settings/RoleIcon.tsx';

/** The persisted icon of a role, shown next to its name. Renders nothing for keys that are not roles. */
export function RoleMark({ role }: { role: string }) {
  const entry = useOptionalWorkspace()?.state.roleCatalog?.find(item => item.key === role);
  return entry ? <RoleIcon icon={entry.icon} /> : null;
}
