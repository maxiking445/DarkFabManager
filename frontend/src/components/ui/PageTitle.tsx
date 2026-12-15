import type { ReactNode } from 'react';

type Props = {
  eyebrow: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  /** Controls shown at the right side. */
  actions?: ReactNode;
  /** Replaces the default `<p>` description (used for the ticket status line). */
  children?: ReactNode;
};

export function PageTitle({ eyebrow, title, description, actions, children }: Props) {
  return <div className="page-title">
    <div>
      <div className="eyebrow">{eyebrow}</div>
      <h1>{title}</h1>
      {description !== undefined && <p>{description}</p>}
      {children}
    </div>
    {actions}
  </div>;
}
