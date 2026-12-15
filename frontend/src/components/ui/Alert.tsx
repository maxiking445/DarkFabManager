import { faXmark } from '@fortawesome/free-solid-svg-icons';
import { Fa } from './Fa.tsx';
import type { ReactNode } from 'react';

type Props = {
  kind: 'error' | 'success' | 'warning';
  children: ReactNode;
  /** When set, the alert shows a × and calls this when clicked. */
  onDismiss?: () => void;
};

export function Alert({ kind, children, onDismiss }: Props) {
  return <div className={'alert ' + kind} role={kind === 'error' ? 'alert' : kind === 'success' ? 'status' : undefined} onClick={onDismiss}>{children}{onDismiss && <> <Fa icon={faXmark} /></>}</div>;
}
