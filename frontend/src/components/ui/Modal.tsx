import type { ReactNode } from 'react';

/** Centered dialog on a backdrop. `className` is added to the dialog panel. */
export function Modal({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className="modal-backdrop">
    <div className={('modal panel ' + className).trim()}>{children}</div>
  </div>;
}
