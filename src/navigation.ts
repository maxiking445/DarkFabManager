const views = ['board', 'runs', 'decisions', 'projects', 'settings', 'ticket'] as const;
type View = typeof views[number];
export const settingsTabs = ['providers', 'agents', 'roles', 'scheduler'] as const;

export function href(view: View, project: number, item?: number | typeof settingsTabs[number]) {
  return `#/${view}${item ? '/' + item : ''}${project ? '?project=' + project : ''}`;
}

function id(value: string | null) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

export function parseRoute(hash: string) {
  const [path, query] = hash.replace(/^#\//, '').split('?');
  const [name, item] = path.split('/');
  const selected = name === 'ticket' ? id(item) : 0;
  const view = views.find(v => v === name && (v !== 'ticket' || selected)) ?? 'board';
  return {
    view, selected,
    project: id(new URLSearchParams(query).get('project')),
    selectedRun: view === 'runs' ? id(item) : 0,
    tab: settingsTabs.find(t => t === item && view === 'settings') ?? 'providers',
  };
}
