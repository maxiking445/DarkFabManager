import { useEffect, useId, useState } from 'react';
import { api } from '../../services/client.ts';
import { Badge, Button } from '../../components/ui/index.ts';
import { failedUsage, isStale, staleAt, type ProviderUsage } from './usage.ts';

/** Expandable account usage of one provider. Each card keeps its own state. */
export function ProviderUsageSection({ provider }: { provider: string }) {
  const [open, setOpen] = useState(false);
  const [usage, setUsage] = useState<ProviderUsage | null>(null);
  const [loading, setLoading] = useState(false);
  const [now, setNow] = useState(Date.now);
  const panel = useId();

  const load = async (refresh: boolean) => {
    setLoading(true);
    try { setUsage(await api.providerUsage(provider, refresh)); }
    catch { setUsage(previous => failedUsage(provider, previous)); }
    setNow(Date.now());
    setLoading(false);
  };

  // Re-renders once when the reading expires so it gets its Stale mark; the provider is not polled.
  useEffect(() => {
    const expiry = usage && staleAt(usage);
    if (!open || expiry === null || expiry <= Date.now()) return;
    const timer = setTimeout(() => setNow(Math.max(Date.now(), expiry)), expiry - Date.now());
    return () => clearTimeout(timer);
  }, [open, usage]);

  const toggle = () => {
    setOpen(!open);
    setNow(Date.now());
    // The server answers from its five-minute cache and queries the provider only when that has expired.
    if (!open && !loading) void load(false);
  };

  const stale = !!usage && isStale(usage, now);

  return <div className="usage">
    <Button aria-expanded={open} aria-controls={panel} onClick={toggle}>{open ? '▾' : '▸'} Usage</Button>
    {open && <div id={panel} className="usage-panel" aria-live="polite">
      {loading && <small>Loading usage…</small>}
      {usage?.status === 'unavailable' && <>
        <strong>Usage unavailable</strong>
        <small>{usage.reason}</small>
      </>}
      {usage && usage.windows.length > 0 && <>
        {stale && <><Badge status="stale" /><small>Previous reading, not current.</small></>}
        {usage.windows.map((w, index) => <div key={index} className="usage-window">
          <span>{w.period === 'daily' ? 'Daily' : 'Weekly'}{w.scope && ` (${w.scope})`}</span>
          <small>{w.usedPercent}% used · {w.remainingPercent}% remaining</small>
          <small>{w.resetsAt ? `Resets ${new Date(w.resetsAt).toLocaleString()}` : 'Reset time not reported'}</small>
        </div>)}
      </>}
      {usage?.updatedAt && <small>Last updated {new Date(usage.updatedAt).toLocaleString()}</small>}
      {usage?.source && <small className="muted">Source: {usage.source}</small>}
      <Button disabled={loading} onClick={() => void load(true)}>Refresh</Button>
    </div>}
  </div>;
}
