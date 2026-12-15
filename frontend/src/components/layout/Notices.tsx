import { Alert } from '../ui/index.ts';

type Props = {
  /** Settings keeps its feedback pinned to the corner so it stays visible under the pointer. */
  pinned: boolean;
  error: string;
  notice: string;
  onDismissError: () => void;
  onDismissNotice: () => void;
};

/** Live region for the last action's success or failure. */
export function Notices({ pinned, error, notice, onDismissError, onDismissNotice }: Props) {
  return <div className={pinned ? 'settings-feedback' : undefined} aria-live="polite">
    {error && <Alert kind="error" onDismiss={onDismissError}>{error}</Alert>}
    {notice && <Alert kind="success" onDismiss={onDismissNotice}>{notice}</Alert>}
  </div>;
}
