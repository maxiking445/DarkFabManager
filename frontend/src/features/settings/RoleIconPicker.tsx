import { useRef } from 'react';
import { Fa } from '../../components/ui/Fa.tsx';
import { isRoleIconName, roleIconChoices } from '../../lib/role-icons.ts';

type Props = { value?: string; onChange: (icon: string) => void };

/** Radio group of the selectable role icons; arrow keys move and select. */
export function RoleIconPicker({ value, onChange }: Props) {
  const group = useRef<HTMLDivElement>(null);
  const selected = isRoleIconName(value) ? value : undefined;
  // Roving tabindex: the selected icon, or the first one when nothing valid is selected.
  const tabStop = selected ?? roleIconChoices[0].name;

  const move = (event: React.KeyboardEvent, index: number) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = (index + step + roleIconChoices.length) % roleIconChoices.length;
    onChange(roleIconChoices[next].name);
    group.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  };

  return <div className="field">
    <span id="role-icon-label">Role icon</span>
    <div ref={group} className="role-icon-picker" role="radiogroup" aria-labelledby="role-icon-label">
      {roleIconChoices.map(({ name, label, icon }, index) =>
        <button type="button" role="radio" key={name} aria-checked={selected === name} aria-label={label} title={label}
          tabIndex={tabStop === name ? 0 : -1} data-icon={name}
          className={'role-icon-option' + (selected === name ? ' selected' : '')}
          onClick={() => onChange(name)} onKeyDown={event => move(event, index)}>
          <Fa icon={icon} />
        </button>)}
    </div>
  </div>;
}
