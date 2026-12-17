export type View = 'board' | 'runs' | 'decisions' | 'projects' | 'settings' | 'ticket';
export const settingsTabs = ['providers', 'tools', 'agents', 'roles', 'scheduler'] as const;

export function routeHash(view: View, projectId: number, id: number | string = 0) {
  return '#/' + view + (id ? '/' + id : '') + (projectId ? '?project=' + projectId : '');
}

/** The scheduler tab with one job marked. */
export function jobHash(projectId: number, jobId: number) {
  return routeHash('settings', projectId, 'scheduler') + (projectId ? '&' : '?') + 'job=' + jobId;
}

export function parseRoute(hash: string) {
  const match = /^#\/(board|runs|decisions|projects|settings|ticket)(?:\/([a-z]+|[1-9]\d*))?(?:\?project=([1-9]\d*))?(?:[?&]job=([1-9]\d*))?$/.exec(hash);
  const view = match?.[1] as View | undefined;
  const item = match?.[2] || '';
  const id = /^[1-9]\d*$/.test(item) ? Number(item) : 0;
  const projectId = Number(match?.[3] || 0);
  const job = Number(match?.[4] || 0);
  if (!view || !Number.isSafeInteger(id) || !Number.isSafeInteger(projectId)
      || (job && (view !== 'settings' || item !== 'scheduler' || !Number.isSafeInteger(job)))
      || (view === 'ticket' ? !id : view !== 'runs' && view !== 'settings' && id)
      || (view === 'runs' && item && !id && item !== 'queue')
      || (view === 'settings' && item && !settingsTabs.includes(item as typeof settingsTabs[number]))) {
    return {view: 'board' as const, projectId: 0, selected: 0, selectedRun: 0, invalid: !!hash};
  }
  return {view, projectId, selected: view === 'ticket' ? id : 0,
    selectedRun: view === 'runs' ? id : 0,
    ...(view === 'runs' && item === 'queue' ? {queue: true} : {}),
    ...(view === 'settings' ? {tab: (item || 'providers') as typeof settingsTabs[number]} : {}),
    ...(job ? {job} : {}), invalid: false};
}

// Ticket and run IDs are global. A short link may omit their project.
export function sameDestination(previous: string, next: string, defaultProject: number) {
  const from = parseRoute(previous);
  const to = parseRoute(next);
  if (from.view !== to.view) return false;
  if (from.selected) return from.selected === to.selected;
  if (from.selectedRun || to.selectedRun) return from.selectedRun === to.selectedRun;
  return (from.projectId || defaultProject) === (to.projectId || defaultProject);
}
