import { useState, type Dispatch, type SetStateAction } from 'react';
import { api } from '../../services/client.ts';
import type { AgentDraft } from '../../services/types.ts';
import { Button, CheckboxOption, Dialog, FormGrid, SelectField, TextField } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { AVATAR_CHOICES, PROVIDERS, avatarGlyph } from '../../lib/labels.ts';
import { modelOptions } from '../../lib/models.ts';
import { RoleSelector } from '../agents/RoleSelector.tsx';

type Props = {
  draft: AgentDraft;
  setDraft: Dispatch<SetStateAction<AgentDraft | null>>;
};

export function AgentDialog({ draft, setDraft }: Props) {
  const { state, providers, setProviders, act } = useWorkspace();
  const update = (patch: Partial<AgentDraft>) => setDraft({ ...draft, ...patch });

  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const refreshModels = () => void api.providers().then(setProviders).catch(e => setError(String(e)));
  const models = modelOptions(draft.provider, providers);

  const save = async () => {
    setError('');
    setSaving(true);
    try {
      await act(async () => {
        const name = draft.name.trim();
        if (!name) throw Error('Enter an agent name.');
        if (name.length > 80) throw Error('Use 80 characters or fewer for the agent name.');
        const body = { ...draft, name } as Parameters<typeof api.createAgent>[0];
        if (draft.id) await api.updateAgent(draft.id, body); else await api.createAgent(body);
        setDraft(null);
      }, draft.id ? 'Agent saved' : 'Agent created', setError);
    } finally {
      setSaving(false);
    }
  };

  return <Dialog title={draft.id ? 'Edit agent' : 'New agent'} description="A worker is a named profile with its own model and prompt."
    onDismiss={() => { if (!saving) setDraft(null); }} error={error}
    actions={<Button variant="primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save agent'}</Button>}>
    <TextField label="Name" value={draft.name} onChange={name => update({ name })} />
    <FormGrid>
      <RoleSelector catalog={state.roleCatalog || []} selected={draft.roles} onChange={roles => update({ roles })} />
      <SelectField label="Provider" value={draft.provider} onChange={e => { update({ provider: e.target.value, model: '' }); refreshModels(); }}>
        <option value="">Choose a provider</option>
        {PROVIDERS.map(p => <option key={p}>{p}</option>)}
      </SelectField>
      <SelectField label="Model" value={draft.model} onChange={e => update({ model: e.target.value })}>
        <option value="">Choose a model</option>
        {/* The saved model stays visible even when the provider does not list it. */}
        {(!draft.model || models.includes(draft.model) ? models : [draft.model, ...models]).map(m => <option key={m}>{m}</option>)}
      </SelectField>
      <SelectField label="Thinking level" value={draft.thinking_level || 'medium'} onChange={e => update({ thinking_level: e.target.value })}>
        <option value="low">Low</option>
        <option value="medium">Medium</option>
        <option value="high">High</option>
        <option value="xhigh">Extra high</option>
      </SelectField>
    </FormGrid>
    <Button type="button" onClick={refreshModels}>Refresh models</Button>
    <label className="field"><span>Profile picture</span>
      <div className="profile-picker">{AVATAR_CHOICES.map(choice =>
        <button type="button" className={draft.avatar === choice ? 'selected' : ''} key={choice} onClick={() => update({ avatar: choice })}>{avatarGlyph(choice, '✦')}</button>)}
      </div>
    </label>
    <TextField label="Capabilities" value={draft.capabilities} onChange={capabilities => update({ capabilities })} />
    <TextField multiline label="System prompt / instructions" value={draft.instructions} onChange={instructions => update({ instructions })} />
    <FormGrid>
      <SelectField label="Codex approval" value={draft.permissions?.codexApproval || ''}
        onChange={e => update({ permissions: { ...draft.permissions, codexApproval: e.target.value as 'never' } })}>
        <option value="">Global default</option>
        <option value="never">Never prompt</option>
        <option value="on-request" disabled>Manual approval unavailable in background runs</option>
        <option value="auto-review">Automatic review (requires Codex sandbox)</option>
      </SelectField>
      <SelectField label="Claude mode" value={draft.permissions?.claudeMode || ''}
        onChange={e => update({ permissions: { ...draft.permissions, claudeMode: e.target.value as 'auto' } })}>
        <option value="">Global default</option>
        <option value="manual">Manual</option>
        <option value="acceptEdits">Accept edits</option>
        <option value="auto">Auto</option>
      </SelectField>
    </FormGrid>
    <CheckboxOption checked={draft.enabled !== false} onChange={enabled => update({ enabled })}>Agent enabled</CheckboxOption>
  </Dialog>;
}
