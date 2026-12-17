import type { MouseEvent } from 'react';
import { parseRoute } from '../lib/navigation.ts';

export type WorkspaceLocation = { hash: string; origin: string | null };

/**
 * The current URL hash plus, when a ticket was opened from inside the app, the hash of the
 * workspace beneath it. A ticket link stays shareable while its history entry records that origin.
 */
export function readLocation(): WorkspaceLocation {
  const origin: unknown = history.state?.ticketOrigin;
  return { hash: location.hash, origin: typeof origin === 'string' ? origin : null };
}

/** Left click without modifier keys; anything else should keep the browser's link behavior. */
export function isPlainClick(event: MouseEvent<HTMLAnchorElement>) {
  return event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
}

/** What the URL asks for. An open ticket is shown over the view it was opened from. */
export function deriveLocation({ hash, origin }: WorkspaceLocation) {
  const route = parseRoute(hash);
  const { selected } = route;
  const underlying = origin !== null && selected ? parseRoute(origin) : route;
  return {
    hash,
    origin,
    route,
    selected,
    selectedRun: underlying.selectedRun,
    invalid: underlying.invalid,
    view: underlying.view === 'ticket' ? 'board' as const : underlying.view,
    requested: underlying.projectId,
    queue: 'queue' in underlying && !!underlying.queue,
    job: 'job' in underlying ? underlying.job ?? 0 : 0,
    tab: ('tab' in underlying ? underlying.tab : 'providers') as 'providers' | 'tools' | 'agents' | 'roles' | 'scheduler'
  };
}
