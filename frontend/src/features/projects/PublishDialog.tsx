import { useEffect, useState } from 'react';
import { api } from '../../services/client.ts';
import type { Project, PublishInput, PublishPreview } from '../../services/types.ts';
import { Alert, Button, Dialog, SelectField, TextField } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';

/** Publishes a local project to a new GitHub repository after showing what will be pushed. */
export function PublishDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const { refresh } = useWorkspace();
  const [preview, setPreview] = useState<PublishPreview | null>(null);
  const [name, setName] = useState('');
  const [visibility, setVisibility] = useState<PublishInput['visibility']>('private');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState('');

  const load = async () => {
    try {
      const next = await api.previewPublish(project.id);
      setPreview(next);
      setName(current => current || next.suggestedName);
    } catch (e) { setError(String(e)); }
  };
  useEffect(() => { void load(); }, [project.id]);

  const publish = async () => {
    if (!preview) return;
    setBusy(true);
    setError('');
    try {
      setUrl((await api.publishProject(project.id, { name, visibility, commit: preview.commit })).url);
      await refresh();
    } catch (e) {
      setError(String(e));
      await load();
    } finally { setBusy(false); }
  };

  return <Dialog title="Publish to GitHub" description={`Create a new GitHub repository for ${project.name}.`}
    onDismiss={() => { if (!busy) onClose(); }} wide bodyClassName="form" error={error} dismissLabel={url ? 'Close' : 'Cancel'}
    actions={!url && <Button variant="primary" disabled={busy || !preview || preview.blockers.length > 0 || !name.trim()} onClick={publish}>
      {busy ? 'Publishing…' : 'Publish'}
    </Button>}>
    {url
      ? <Alert kind="success">Published to <a href={url} target="_blank" rel="noreferrer">{url}</a></Alert>
      : <>
        <TextField label="Repository name" value={name} onChange={setName} />
        <SelectField label="Visibility" value={visibility} onChange={e => setVisibility(e.target.value as PublishInput['visibility'])}>
          <option value="private">Private</option>
          <option value="public">Public</option>
        </SelectField>
        {!preview && !error && <p className="muted">Loading preview…</p>}
        {preview && <>
          {preview.blockers.map(blocker => <Alert kind="warning" key={blocker}>{blocker}</Alert>)}
          <p>Pushes branch <strong>{preview.branch || '(none)'}</strong> with {preview.commitCount} commit(s), including their history,
            to <strong>{preview.owner}/{name}</strong>. {preview.fileCount} file(s) at the latest commit:</p>
          <pre style={{ maxHeight: '14rem', overflow: 'auto' }} tabIndex={0}>{preview.files.join('\n')}
            {preview.fileCount > preview.files.length ? `\n… and ${preview.fileCount - preview.files.length} more` : ''}</pre>
          {preview.uncommitted.length > 0 && <details>
            <summary>{preview.uncommitted.length} uncommitted or untracked file(s) are not pushed</summary>
            <pre style={{ maxHeight: '10rem', overflow: 'auto' }}>{preview.uncommitted.join('\n')}</pre>
          </details>}
        </>}
      </>}
  </Dialog>;
}
