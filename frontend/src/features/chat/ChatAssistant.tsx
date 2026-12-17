import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { faComments, faXmark } from '@fortawesome/free-solid-svg-icons';
import { Alert, Button, Fa, SelectField } from '../../components/ui/index.ts';
import { useTopDialog } from '../../components/ui/Dialog.tsx';
import { routeHash } from '../../lib/navigation.ts';
import { api } from '../../services/client.ts';
import type { Providers } from '../../services/types.ts';
import { conversationKey, emptyConversation, loadConversation, requestMessages, type ChatEntry, type Conversation } from './conversation.ts';

const NAMES = { codex: 'Codex', claude: 'Claude', ollama: 'Ollama' } as const;
type Provider = keyof typeof NAMES;
const CHOICE_KEY = 'darkfab.chat.choice';
const LABELS = {
  title: 'Title', description: 'Description', desired_behavior: 'Desired behavior',
  unacceptable_behavior: 'Unacceptable behavior', acceptance: 'Acceptance criteria'
} as const;

function storedChoice(): { provider?: Provider; model?: string } {
  try { return JSON.parse(sessionStorage.getItem(CHOICE_KEY) ?? '{}'); } catch { return {}; }
}

/** Providers that are installed, signed in and, for Ollama, have a model. */
function usable(providers: Providers) {
  return (Object.keys(NAMES) as Provider[]).filter(name => {
    const status = providers[name];
    return status?.available && status.authenticated !== false && (name !== 'ollama' || status.models.length > 0);
  });
}

type Props = { user: string; projectId: number; projectName?: string; onSaved: () => Promise<void> };

/** The assistant launcher and panel, available above every view and dialog. */
export function ChatAssistant({ user, projectId, projectName, onSaved }: Props) {
  const [open, setOpen] = useState(false);
  const [providers, setProviders] = useState<Providers>();
  const [choice, setChoice] = useState(storedChoice);
  const [conversations, setConversations] = useState<Record<string, Conversation>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const request = useRef<AbortController>(null);
  const log = useRef<HTMLDivElement>(null);
  const topDialog = useTopDialog();

  const key = conversationKey(user, projectId);
  const conversation = conversations[key] ?? loadConversation(key);
  // Answers are written to the conversation they belong to, even if another project is shown by then.
  const update = (target: string, change: (current: Conversation) => Conversation) => setConversations(all => {
    const next = change(all[target] ?? loadConversation(target));
    try { sessionStorage.setItem(target, JSON.stringify(next)); } catch { /* A full storage only loses persistence. */ }
    return { ...all, [target]: next };
  });
  const setError = (target: string, message: string) => setErrors(all => ({ ...all, [target]: message }));

  useEffect(() => {
    if (!open) return;
    let current = true;
    api.providers().then(data => { if (current) setProviders(data); })
      .catch(() => { if (current) setProviders({}); });
    return () => { current = false; };
  }, [open]);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [open, key, conversation.entries.length, busy]);

  const available = providers ? usable(providers) : [];
  const provider = choice.provider && available.includes(choice.provider) ? choice.provider : available[0];
  const models = provider ? providers![provider].models : [];
  const model = provider === choice.provider && models.includes(choice.model ?? '') ? choice.model! : provider === 'ollama' ? models[0] : '';
  const choose = (next: { provider: Provider; model: string }) => {
    setChoice(next);
    sessionStorage.setItem(CHOICE_KEY, JSON.stringify(next));
  };

  const discard = (entries: ChatEntry[]) => entries.map(entry => {
    if (entry.proposal?.state !== 'pending') return entry;
    void api.cancelChatProposal(entry.proposal.id).catch(() => { /* Unconfirmed previews never run. */ });
    return { ...entry, proposal: { ...entry.proposal, state: 'discarded' as const } };
  });

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const text = conversation.draft.trim(), target = key;
    if (!text || busy || !provider) return;
    setBusy(target);
    setError(target, '');
    const abort = request.current = new AbortController();
    try {
      const { reply, proposal } = await api.chat({ provider, model, project_id: projectId, messages: requestMessages(conversation.entries, text) }, abort.signal);
      update(target, current => ({
        draft: '',
        entries: [...discard(current.entries), { role: 'user', content: text },
          { role: 'assistant', content: reply || 'Please review the preview.', ...(proposal ? { proposal: { ...proposal, state: 'pending' } } : {}) }]
      }));
    } catch (error) {
      // The draft stays in the input, so nothing has to be typed again.
      if (!abort.signal.aborted) setError(target, error instanceof Error ? error.message : String(error));
    } finally { setBusy(''); }
  };

  const confirm = async (id: string) => {
    const target = key;
    setBusy(target);
    setError(target, '');
    try {
      const saved = await api.confirmChatProposal(id);
      update(target, current => ({
        ...current,
        entries: [...current.entries.map(entry => entry.proposal?.id === id ? { ...entry, proposal: { ...entry.proposal, state: 'saved' as const } } : entry),
          { role: 'assistant', content: `Saved draft ticket DF-${saved.ticket_id}.`, saved }]
      }));
      await onSaved();
    } catch (error) {
      setError(target, error instanceof Error ? error.message : String(error));
    } finally { setBusy(''); }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    // Close only the chat, not a dialog underneath.
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
  };

  return createPortal(<div className="chat" onKeyDown={onKeyDown}>
    {open && <section className="chat-panel" aria-label="Assistant chat">
      <div className="chat-heading">
        <div><strong>DarkFab assistant</strong><small>{projectName ?? 'No project'}</small></div>
        <Button disabled={!!busy || !conversation.entries.length} onClick={() => update(key, current => { discard(current.entries); return emptyConversation; })}>New chat</Button>
      </div>
      {providers && !provider && <p className="chat-empty">No provider is ready. <a href={routeHash('settings', projectId, 'providers')} onClick={() => setOpen(false)}>Set one up in Settings</a>.</p>}
      {!providers && <p className="chat-empty">Checking providers…</p>}
      {provider && <div className="chat-choice">
        <SelectField label="Provider" value={provider} disabled={!!busy}
          onChange={e => choose({ provider: e.target.value as Provider, model: '' })}>
          {available.map(name => <option key={name} value={name}>{NAMES[name]}</option>)}
        </SelectField>
        <SelectField label="Model" value={model} disabled={!!busy} onChange={e => choose({ provider, model: e.target.value })}>
          {provider !== 'ollama' && <option value="">Provider default</option>}
          {models.map(name => <option key={name} value={name}>{name}</option>)}
        </SelectField>
      </div>}
      <div className="chat-log" ref={log} aria-live="polite">
        {!conversation.entries.length && <p className="chat-empty">Ask about tickets, or describe a ticket to create or edit. Nothing is saved before you confirm it.</p>}
        {conversation.entries.map((entry, index) => <div key={index} className={'chat-message ' + entry.role}>
          <p>{entry.content}</p>
          {entry.saved && <a href={routeHash('ticket', entry.saved.project_id, entry.saved.ticket_id)} onClick={() => setOpen(false)}>Open DF-{entry.saved.ticket_id}</a>}
          {entry.proposal && <div className="chat-preview">
            <strong>{entry.proposal.tool === 'create_ticket' ? 'New draft ticket' : `Edit DF-${entry.proposal.ticket_id}`} · {entry.proposal.project_name}</strong>
            <dl>{(Object.keys(LABELS) as (keyof typeof LABELS)[]).filter(field => entry.proposal!.fields[field]).map(field => <div key={field}>
              <dt>{LABELS[field]}{entry.proposal!.tool === 'update_ticket' && entry.proposal!.changed.includes(field) && ' (changed)'}</dt>
              <dd>{entry.proposal!.fields[field]}</dd>
            </div>)}</dl>
            {entry.proposal.state === 'pending'
              ? <div className="button-group">
                <Button variant="primary" disabled={!!busy} onClick={() => void confirm(entry.proposal!.id)}>{entry.proposal.tool === 'create_ticket' ? 'Create draft' : 'Save changes'}</Button>
                <Button disabled={!!busy} onClick={() => update(key, current => ({ ...current, entries: discard(current.entries) }))}>Discard</Button>
              </div>
              : <small>{entry.proposal.state === 'saved' ? 'Confirmed' : 'Discarded'}</small>}
          </div>}
        </div>)}
        {busy === key && <p className="chat-empty">Working…</p>}
      </div>
      {errors[key] && <Alert kind="error" onDismiss={() => setError(key, '')}>{errors[key]}</Alert>}
      <form className="chat-input" onSubmit={send}>
        <textarea aria-label="Message" placeholder="Message the assistant" maxLength={8000} value={conversation.draft} readOnly={busy === key}
          onChange={e => { const draft = e.target.value; update(key, current => ({ ...current, draft })); }}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
        {busy === key && request.current && !request.current.signal.aborted
          ? <Button type="button" onClick={() => request.current?.abort()}>Stop</Button>
          : <Button type="submit" variant="primary" disabled={!!busy || !provider || !conversation.draft.trim()}>Send</Button>}
      </form>
    </section>}
    <button type="button" className="chat-launcher" aria-expanded={open} aria-label={open ? 'Close assistant' : 'Open assistant'} title="Assistant"
      onClick={() => setOpen(!open)}><Fa icon={open ? faXmark : faComments} /></button>
  </div>, topDialog ?? document.body);
}
