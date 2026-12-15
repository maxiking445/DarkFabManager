import { useState, type MouseEvent } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faPlay } from '@fortawesome/free-solid-svg-icons';

type Props = {
  title: string;
  /** Starts the job and resolves when the request has finished. */
  onRun: () => Promise<void>;
};

/** Play button that ignores repeated clicks while a request is running. */
export function RunJobButton({ title, onRun }: Props) {
  const [pending, setPending] = useState(false);

  async function start(event: MouseEvent<HTMLButtonElement>) {
    if (pending || event.detail > 1) return;
    setPending(true);
    try { await onRun(); } finally { setPending(false); }
  }

  return <button className="ghost run-job" title="Run now" aria-label={`Run now — ${title}`} disabled={pending} onClick={start}>
    {pending ? 'Starting…' : <FontAwesomeIcon icon={faPlay} />}
  </button>;
}
