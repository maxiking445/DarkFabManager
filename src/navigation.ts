export type View = 'board' | 'runs' | 'decisions' | 'projects' | 'settings' | 'ticket';

export function routeHash(view: View, projectId: number, id = 0) {
  return '#/' + view + (id ? '/' + id : '') + (projectId ? '?project=' + projectId : '');
}

export function parseRoute(hash: string) {
  const match = /^#\/(board|runs|decisions|projects|settings|ticket)(?:\/([1-9]\d*))?(?:\?project=([1-9]\d*))?$/.exec(hash);
  const view = match?.[1] as View | undefined;
  const id = Number(match?.[2] || 0);
  const projectId = Number(match?.[3] || 0);
  if (!view || !Number.isSafeInteger(id) || !Number.isSafeInteger(projectId)
      || (view === 'ticket' ? !id : view !== 'runs' && id)) {
    return {view: 'board' as const, projectId: 0, selected: 0, selectedRun: 0, invalid: !!hash};
  }
  return {view, projectId, selected: view === 'ticket' ? id : 0,
    selectedRun: view === 'runs' ? id : 0, invalid: false};
}
