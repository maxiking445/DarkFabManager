import type { ReactNode } from 'react';

/** Page body of a view. `narrow` is used by every view except the board. */
export function Page({ narrow = true, children }: { narrow?: boolean; children: ReactNode }) {
  return <section className={narrow ? 'content narrow' : 'content'}>{children}</section>;
}
