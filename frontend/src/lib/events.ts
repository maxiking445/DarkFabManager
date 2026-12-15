import type { RunEvent } from '../services/types.ts';

/** Saved events followed by live events that arrived after the last saved one. */
export function mergeEvents(saved: RunEvent[], live: RunEvent[]) {
  const lastId = saved.at(-1)?.id ?? 0;
  return [...saved, ...live.filter(event => event.id > lastId)];
}
