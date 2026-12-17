import { useState } from 'react';
import type { Comment } from '../../services/types.ts';
import { Dialog } from '../../components/ui/index.ts';

/** Thumbnail of a comment's screenshot; opens the full image. A missing file disables it. */
export function Screenshot({ attachment }: { attachment: NonNullable<Comment['attachment']> }) {
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const unavailable = failed || !attachment.available;
  const fail = () => { setFailed(true); setOpen(false); };
  return <>
    <button type="button" className="screenshot-thumbnail" disabled={unavailable} onClick={() => setOpen(true)}
      aria-label={unavailable ? 'Screenshot unavailable' : 'Open screenshot in full size'}>
      {unavailable ? <span>Screenshot unavailable</span> : <img src={attachment.thumbnail_url} alt="Screenshot" onError={fail} />}
    </button>
    {open && <Dialog title="Screenshot" onDismiss={() => setOpen(false)} wide>
      <img className="screenshot-full" src={attachment.url} alt="Screenshot in full size" onError={fail} />
    </Dialog>}
  </>;
}
