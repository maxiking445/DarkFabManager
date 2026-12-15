import type { Dispatch, SetStateAction } from 'react';
import { api } from '../../services/client.ts';
import type { RoleDraft } from '../../services/types.ts';
import { Button, CloseButton, FormActions, FormGrid, Modal, SelectField, TextField } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';

type Props = {
  draft: RoleDraft;
  setDraft: Dispatch<SetStateAction<RoleDraft | null>>;
};

export function RoleDialog({ draft, setDraft }: Props) {
  const { state, act } = useWorkspace();
  const update = (patch: Partial<RoleDraft>) => setDraft({ ...draft, ...patch });
  const title = draft.newRole ? 'New role' : (state.roleCatalog?.find(r => r.key === draft.role)?.name || draft.role);
  const promptFor = (role: string, scope: number) => state.roles.find(x => x.role === role && x.project_id === scope)?.instructions || '';

  const save = () => act(async () => {
    if (draft.newRole) {
      await api.createRole({ key: draft.role, name: draft.name || '', icon: draft.icon });
      await api.saveRolePrompt(draft.role, 0, draft.instructions);
    } else {
      await api.saveRolePrompt(draft.role, draft.scope, draft.instructions);
    }
  }, 'Role saved');

  return <Modal>
    <div className="panel-head"><h2>{title}</h2><CloseButton onClick={() => setDraft(null)} /></div>
    {draft.newRole && <FormGrid>
      <TextField label="Role name" value={draft.name} onChange={name => update({ name })} />
      <TextField label="Role key" value={draft.role} onChange={value => update({ role: value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') })} />
    </FormGrid>}
    {draft.newRole && <TextField label="Role icon" value={draft.icon} onChange={icon => update({ icon })} />}
    <SelectField label="Scope" disabled={!!draft.newRole} value={draft.scope}
      onChange={e => { const scope = Number(e.target.value); update({ scope, instructions: promptFor(draft.role, scope) }); }}>
      <option value={0}>Global</option>
      {state.projects.map(project => <option value={project.id} key={project.id}>{project.name}</option>)}
    </SelectField>
    <label className="field"><span>Role prompt</span>
      <textarea value={draft.instructions} onChange={e => update({ instructions: e.target.value })} />
    </label>
    <FormActions>
      <Button onClick={() => act(() => api.resetRolePrompt(draft.role, draft.scope), 'Defaults restored')}>Restore default</Button>
      <Button variant="primary" onClick={() => { void save(); setDraft(null); }}>Save role</Button>
    </FormActions>
  </Modal>;
}
