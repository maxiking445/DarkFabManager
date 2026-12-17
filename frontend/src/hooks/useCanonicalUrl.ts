import { useEffect, type Dispatch, type SetStateAction } from 'react';
import type { Ticket } from '../services/types.ts';
import { jobHash, routeHash, type View } from '../lib/navigation.ts';
import { readLocation, type WorkspaceLocation } from './useLocationState.ts';

type Options = {
  loaded: boolean;
  invalid: boolean;
  hash: string;
  selected: number;
  ticket: Ticket | undefined;
  requested: number;
  projectId: number;
  ticketProject: number;
  view: Exclude<View, 'ticket'>;
  selectedRun: number;
  tab: string;
  queue: boolean;
  job: number;
  setLocation: Dispatch<SetStateAction<WorkspaceLocation>>;
};

/** Rewrites a short or partial link (no project, unknown project) to its full form without a new history entry. */
export function useCanonicalUrl(o: Options) {
  useEffect(() => {
    if (!o.loaded || o.invalid || o.hash !== window.location.hash || (o.selected && !o.ticket)) return;
    if (o.requested && !o.selected) return;
    const canonical = o.selected ? routeHash('ticket', o.ticketProject, o.selected)
      : o.job ? jobHash(o.projectId, o.job)
      : routeHash(o.view, o.projectId, o.view === 'settings' ? o.tab : o.queue ? 'queue' : o.selectedRun);
    if (o.hash !== canonical) {
      history.replaceState(history.state, '', canonical);
      o.setLocation(readLocation());
    }
  }, [o.loaded, o.invalid, o.hash, o.requested, o.projectId, o.ticket, o.ticketProject, o.view, o.selected, o.selectedRun, o.tab, o.queue, o.job]);
}
