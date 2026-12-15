import { useEffect, useState } from 'react';
import { api } from '../services/client.ts';
import type { Providers } from '../services/types.ts';

/**
 * Provider availability; fetched while the settings view is open and again whenever a login
 * completes, so the new sign-in shows up even when the user already left the settings.
 */
export function useProviders(active: boolean, loginComplete: boolean, onError: (message: string) => void) {
  const [providers, setProviders] = useState<Providers>({});
  useEffect(() => {
    if (!active && !loginComplete) return;
    let current = true;
    void api.providers().then(data => { if (current) setProviders(data); }).catch(e => {
      if (current && loginComplete) onError(String(e));
    });
    return () => { current = false; };
  }, [active, loginComplete]);
  return { providers, setProviders };
}
