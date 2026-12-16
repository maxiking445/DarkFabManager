import { useLayoutEffect, useState } from 'react';
import { faMoon, faSun } from '@fortawesome/free-solid-svg-icons';
import { Fa } from '../../components/ui/Fa.tsx';

const key = 'darkfab.theme';
const system = window.matchMedia('(prefers-color-scheme: dark)');

function savedTheme() {
  try {
    const value = localStorage.getItem(key);
    if (value === 'dark' || value === 'light') return value;
  } catch {
    // Storage may be disabled in private browsing.
  }
  return null;
}

export function ThemeToggle() {
  const [choice, setChoice] = useState<'light' | 'dark' | null>(savedTheme);
  const [systemDark, setSystemDark] = useState(system.matches);
  const theme = choice ?? (systemDark ? 'dark' : 'light');

  useLayoutEffect(() => {
    if (choice) return;
    const update = () => setSystemDark(system.matches);
    system.addEventListener('change', update);
    update();
    return () => system.removeEventListener('change', update);
  }, [choice]);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  function toggle() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setChoice(next);
    try {
      localStorage.setItem(key, next);
    } catch {
      // Keep the choice for this session even if saving fails.
    }
  }

  return <button type="button" className="ghost theme-toggle"
    aria-label={theme === "dark" ? "Dark theme, switch to light" : "Light theme, switch to dark"}
    onClick={toggle}>
    <Fa icon={theme === 'dark' ? faMoon : faSun} />
    {theme === 'dark' ? 'Dark' : 'Light'}
  </button>;
}
