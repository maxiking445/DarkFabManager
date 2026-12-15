import type { ReactNode } from 'react';

type Props = {
  kind: 'error' | 'success' | 'warning';
  children: ReactNode;
  /** When set, the alert shows a × and calls this when clicked. */
  onDismiss?: () => void;
};

export function Alert({ kind, children, onDismiss }: Props) {
  return <div className={'alert ' + kind} onClick={onDismiss}>{children}{onDismiss && <> <span>×</span></>}</div>;
}
