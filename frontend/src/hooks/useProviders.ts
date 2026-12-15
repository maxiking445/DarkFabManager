import { useEffect, useState } from 'react';
import { api } from '../services/client.ts';
import type { Providers } from '../services/types.ts';

/** Provider availability; fetched while the settings view is open. */
export function useProviders(active: boolean) {
  const [providers, setProviders] = useState<Providers>({});
  useEffect(() => {
    if (!active) return;
    let current = true;
    void api.providers().then(data => { if (current) setProviders(data); }).catch(() => {});
    return () => { current = false; };
  }, [active]);
  return { providers, setProviders };
}
