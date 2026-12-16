import { Fa } from '../../components/ui/Fa.tsx';
import { roleIconDefinition } from '../../lib/role-icons.ts';

/** Role icon from its stored canonical name; legacy values render the fallback icon. */
export function RoleIcon({ icon, className = 'role-icon' }: { icon?: string; className?: string }) {
  return <span className={className}><Fa icon={roleIconDefinition(icon)} /></span>;
}
