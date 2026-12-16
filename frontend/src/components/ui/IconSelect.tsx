import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { faChevronDown } from '@fortawesome/free-solid-svg-icons';
import { Fa } from './Fa.tsx';

export type IconOption = { value: string; content: ReactNode };

type Props = {
  label: ReactNode;
  /** Selected value; the placeholder is shown when no option matches. */
  value: string;
  placeholder: string;
  options: IconOption[];
  disabled?: boolean;
  onChange: (value: string) => void;
};

/** A select whose options can contain icons, which native `<option>` elements cannot render. */
export function IconSelect({ label, value, placeholder, options, disabled, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const labelId = useId();
  const valueId = useId();
  const listId = useId();
  const selected = options.find(option => option.value === value);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);

  return <div ref={root} className="field icon-select" onKeyDown={event => {
    if (!open || event.key !== 'Escape') return;
    // Close only the list, not a surrounding dialog.
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    trigger.current?.focus();
  }}>
    <span id={labelId}>{label}</span>
    <button ref={trigger} type="button" className="icon-select-trigger" disabled={disabled}
      aria-labelledby={`${labelId} ${valueId}`} aria-expanded={open} aria-controls={open ? listId : undefined}
      onClick={() => setOpen(!open)}>
      <span id={valueId}>{selected?.content ?? placeholder}</span>
      <Fa icon={faChevronDown} />
    </button>
    {open && !disabled && <div id={listId} className="icon-select-options" role="group" aria-labelledby={labelId}>
      {options.map(option => <button key={option.value} type="button" aria-pressed={option.value === value}
        onClick={() => {
          setOpen(false);
          trigger.current?.focus();
          onChange(option.value);
        }}><span>{option.content}</span></button>)}
    </div>}
  </div>;
}
