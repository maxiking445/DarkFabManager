type Tab<T extends string> = { id: T; label: string; href: string };

type Props<T extends string> = { tabs: Tab<T>[]; active: T };

/** Tab bar made of ordinary links, so every tab is a reloadable and middle-clickable destination. */
export function Tabs<T extends string>({ tabs, active }: Props<T>) {
  return <div className="tabs">
    {tabs.map(tab => <a key={tab.id} className={active === tab.id ? 'active' : ''} href={tab.href}>{tab.label}</a>)}
  </div>;
}
