import { faXmark } from '@fortawesome/free-solid-svg-icons';
import { Fa } from './Fa.tsx';
import type { ReactNode } from 'react';

type PanelProps = { children: ReactNode; className?: string };

export function Panel({ children, className }: PanelProps) {
  return <div className={className ? 'panel ' + className : 'panel'}>{children}</div>;
}

/** Panel header with a title (and optional description) and an optional action. */
export function PanelHead({ title, description, action, heading = 'h2' }:
  { title: ReactNode; description?: ReactNode; action?: ReactNode; heading?: 'h1' | 'h2' }) {
  const Heading = heading;
  return <div className="panel-head">
    {description !== undefined
      ? <div><Heading>{title}</Heading><p className="muted">{description}</p></div>
      : <Heading>{title}</Heading>}
    {action}
  </div>;
}

export function CloseButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return <button type="button" className="icon" aria-label="Close" disabled={disabled} onClick={onClick}><Fa icon={faXmark} /></button>;
}
