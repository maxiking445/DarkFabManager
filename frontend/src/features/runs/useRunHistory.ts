import { useEffect, useRef, useState } from 'react';
import { api } from '../../services/client.ts';
import type { RunHistory } from '../../services/types.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import type { RunSource } from './RunList.tsx';

const PAGE = 100;

/** The run history as filtered by the server, refreshed whenever the workspace changes. */
export function useRunHistory() {
  const { state, setError } = useWorkspace();
  const [source, setSource] = useState<RunSource | ''>('');
  const [role, setRole] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [answer, setAnswer] = useState<(RunHistory & { filter: string }) | null>(null);
  const requested = useRef(0);
  const applied = useRef(0);
  const filter = source + '/' + role;
  const latestFilter = useRef(filter);
  latestFilter.current = filter;

  useEffect(() => {
    const current = ++requested.current;
    void api.runs({ source: source || undefined, role: role || undefined, limit }).then(history => {
      // Slow answers still count unless a newer one or another filter replaced them, so refreshes cannot starve them.
      if (current < applied.current || filter !== latestFilter.current) return;
      applied.current = current;
      setAnswer({ ...history, filter });
    }).catch(e => setError(String(e)));
  }, [state, filter, limit]);

  return {
    source,
    role,
    runs: answer?.filter === filter ? answer.runs : null,
    hasMore: !!answer?.has_more,
    roles: answer?.roles ?? [],
    setSource: (value: RunSource | '') => { setSource(value); setLimit(PAGE); },
    setRole: (value: string) => { setRole(value); setLimit(PAGE); },
    clear: () => { setSource(''); setRole(''); setLimit(PAGE); },
    loadMore: () => setLimit(current => current + PAGE)
  };
}
