import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../../services/client.ts';
import { Button } from '../../components/ui/index.ts';
import { Markdown } from './Markdown.tsx';
import { imageMarkdown, insertBlock } from './rules.ts';

const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = ['image/png', 'image/jpeg'];

type Props = {
  label: string;
  value: string | undefined;
  /** Receives a function of the latest text, so typing during an upload is never overwritten. */
  onChange: (change: (current: string) => string) => void;
  onBusyChange: (busy: boolean) => void;
};

/** Markdown source with a preview. The textarea stays mounted, so switching never touches the text. */
export function MarkdownEditor({ label, value, onChange, onBusyChange }: Props) {
  const id = useId();
  const [preview, setPreview] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [failed, setFailed] = useState<File | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; onBusyChange(false); };
  }, []);

  async function upload(file: File) {
    setError('');
    setFailed(null);
    if (!TYPES.includes(file.type)) return setError(`${file.name}: only PNG and JPEG images are supported.`);
    if (file.size > MAX_BYTES) return setError(`${file.name}: the image is larger than 5 MiB.`);
    const position = textarea.current?.selectionEnd ?? (value || '').length;
    setUploading(true);
    onBusyChange(true);
    try {
      const { url } = await api.uploadImage(file);
      if (mounted.current) onChange(current => insertBlock(current, position, imageMarkdown(file.name, url)));
    } catch (failure) {
      if (!mounted.current) return;
      setError(`${file.name}: ${failure instanceof Error ? failure.message : String(failure)}`);
      setFailed(file);
    } finally {
      if (mounted.current) {
        setUploading(false);
        onBusyChange(false);
      }
    }
  }

  return <div className="field markdown-editor">
    <label htmlFor={id}>{label}</label>
    <div className="markdown-toolbar">
      <div role="group" aria-label={`${label} mode`}>
        <Button aria-pressed={!preview} onClick={() => setPreview(false)}>Source</Button>
        <Button aria-pressed={preview} onClick={() => setPreview(true)}>Preview</Button>
      </div>
      <Button disabled={uploading} onClick={() => picker.current?.click()}>{uploading ? 'Uploading…' : 'Insert image'}</Button>
      <input ref={picker} type="file" accept={TYPES.join(',')} hidden aria-label={`${label} image file`}
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void upload(file);
        }} />
    </div>
    {error && <div role="alert" className="alert error">
      {error} {failed && <Button onClick={() => void upload(failed)}>Retry upload</Button>}
    </div>}
    <textarea id={id} ref={textarea} hidden={preview} value={value || ''} onChange={event => {
      const text = event.target.value;
      onChange(() => text);
    }} />
    {preview && <div className="markdown-preview" role="region" aria-label={`${label} preview`}>
      {value?.trim() ? <Markdown source={value} /> : <p className="muted">Nothing to preview.</p>}
    </div>}
  </div>;
}
