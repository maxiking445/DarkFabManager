import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../services/client.ts';
import type { LiveEvent, RunEvent, State } from '../services/types.ts';

const EMPTY_STATE: State = { projects: [], tickets: [], roles: [], roleCatalog: [], agents: [], jobs: [], runs: [], settings: {}, profile: null, notifications: { count: 0, severity: 'none', items: [] },
  onboarding: { status: 'dismissed', step: 'provider', skipped: [], project_id: 0 } };

type Options = {
  /** Run whose console is open, if any. Changing it re-subscribes and refreshes. */
  selectedRun: number;
  onRunEvent: (event: Omit<RunEvent, 'created_at'>) => void;
  onError: (message: string) => void;
};

/**
 * The workspace state from `GET /api/state`, kept fresh by the event stream and a 10 second poll.
 * Only the latest request wins, so a slow answer never overwrites a newer one.
 */
export function useWorkspaceData({ selectedRun, onRunEvent, onError }: Options) {
  const [state, setState] = useState<State>(EMPTY_STATE);
  const [loaded, setLoaded] = useState(false);
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const version = ++request.current;
    try {
      const data = await api.state();
      if (version === request.current) { setState(data); setLoaded(true); }
    } catch (e) {
      if (version === request.current) onError(String(e));
    }
  }, [onError]);

  useEffect(() => {
    void refresh();
    const source = new EventSource('/api/events');
    source.onmessage = event => {
      try {
        const message: LiveEvent = JSON.parse(event.data);
        if (selectedRun && message.type === 'event' && message.data.runId === selectedRun) onRunEvent(message.data as unknown as Omit<RunEvent, 'created_at'>);
      } catch { /* Ignore malformed messages. */ }
      void refresh();
    };
    const timer = setInterval(() => void refresh(), 10000);
    return () => { source.onmessage = null; source.close(); clearInterval(timer); };
  }, [selectedRun]);

  return { state, setState, loaded, refresh };
}
