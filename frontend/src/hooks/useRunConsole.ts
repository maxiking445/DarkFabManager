import { useEffect, useState } from 'react';
import { api } from '../services/client.ts';
import type { RunEvent, RunSummary } from '../services/types.ts';
import { mergeEvents } from '../lib/events.ts';

/** Console output of the selected run: saved events merged with those arriving live. */
export function useRunEvents(selectedRun: number) {
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [placeholder, setPlaceholder] = useState('');

  useEffect(() => {
    if (!selectedRun) return;
    let active = true;
    void api.runEvents(selectedRun).then(saved => {
      if (!active) return;
      setEvents(live => mergeEvents(saved, live));
      setPlaceholder('No events yet.');
    }).catch(() => {
      if (active) setPlaceholder('Could not load run events.');
    });
    return () => { active = false; };
  }, [selectedRun]);

  return {
    events,
    placeholder,
    appendLive: (event: Omit<RunEvent, 'created_at'>) =>
      setEvents(current => mergeEvents(current, [{ ...event, created_at: new Date().toISOString() }])),
    reset: () => { setEvents([]); setPlaceholder('Loading…'); }
  };
}

/** The selected run, also when it is older than the runs listed in the state. */
export function useExpandedRun(selectedRun: number, runs: RunSummary[], loaded: boolean, onError: (message: string) => void) {
  const [olderRun, setOlderRun] = useState<RunSummary | null>(null);
  const recentRun = runs.find(run => run.id === selectedRun);
  const needsLookup = loaded && !!selectedRun && !recentRun;

  useEffect(() => {
    if (!needsLookup) return;
    let active = true;
    void api.run(selectedRun).then(run => { if (active) setOlderRun(run); })
      .catch(e => { if (active) onError(String(e)); });
    return () => { active = false; };
  }, [needsLookup, selectedRun]);

  return {
    expandedRun: recentRun ?? (olderRun?.id === selectedRun ? olderRun : null),
    reset: () => setOlderRun(null)
  };
}
