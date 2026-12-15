const paths = {
  board: 'M3 4h18v16H3z M9 4v16 M15 4v16',
  runs: 'M5 3l15 9-15 9z',
  attention: 'M12 2L2 21h20z M12 9v5 M12 17v.2',
  projects: 'M2 5h8l2 3h10v12H2z',
  settings: 'M3 7h4m4 0h10 M3 17h10m4 0h4 M7 5h4v4H7z M13 15h4v4h-4z',
  dark: 'M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14z',
  light: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0 M12 2v2m0 16v2 M2 12h2m16 0h2 M5 5l1.5 1.5m11 11L19 19 M5 19l1.5-1.5m11-11L19 5',
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
    <path d={paths[name]} />
  </svg>;
}
