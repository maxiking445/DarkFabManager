import { useState, type Dispatch, type SetStateAction } from 'react';
import { api } from '../../services/client.ts';
import type { GithubRepo, Inspection, ModelChoice, ProjectDefinition, ProjectDraft } from '../../services/types.ts';
import { Button, CheckboxOption, Dialog, FormGrid, SelectField, TextField } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { MODEL_ROLES, ROLE_LABELS } from '../../lib/labels.ts';
import { modelOptions } from '../../lib/models.ts';
import { ProviderOptions } from '../shared/ProviderOptions.tsx';

type Props = {
  draft: ProjectDraft;
  setDraft: Dispatch<SetStateAction<ProjectDraft | null>>;
  onSave: () => void;
};

const SCOPE_FIELDS = ['purpose', 'audience', 'behavior', 'scope', 'boundaries'];
const TOOLING_FIELDS = [
  'languages', 'frameworks', 'runtime', 'packageManager', 'database', 'architecture', 'conventions',
  'installCommand', 'startCommand', 'buildCommand', 'testCommand', 'testEnvironment', 'qualityRules'
];

const capitalize = (word: string) => word[0].toUpperCase() + word.slice(1);

/** Create or edit a project: repository first, everything else under "Advanced". */
export function ProjectForm({ draft, setDraft, onSave }: Props) {
  const { providers, setError } = useWorkspace();
  const [githubRepos, setGithubRepos] = useState<GithubRepo[]>([]);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const definition = draft.definition;

  const update = (patch: Partial<ProjectDraft>) => setDraft({ ...draft, ...patch });
  const updateDefinition = (patch: Partial<ProjectDefinition>) => setDraft({ ...draft, definition: { ...definition, ...patch } });
  const text = (key: string) => definition[key] as string | undefined;
  const roleModel = (role: string): ModelChoice | undefined => definition.roleModels?.[role];
  const setRoleModel = (role: string, choice: ModelChoice) =>
    updateDefinition({ roleModels: { ...definition.roleModels, [role]: choice } });

  const selectRepository = (nameWithOwner: string) => {
    const repo = githubRepos.find(x => x.nameWithOwner === nameWithOwner);
    update({ github_repo: nameWithOwner, ...(repo ? { name: draft.name || repo.name || '', repo_path: repo.localPath || '' } : {}) });
  };

  return <Dialog title={draft.id ? 'Edit project' : 'New project'} description="The quick start needs only a name and a repository."
    onDismiss={() => setDraft(null)} wide bodyClassName="form"
    actions={<Button variant="primary" onClick={onSave}>Save project</Button>}>
    <FormGrid>
      <label className="field"><span>Project name</span>
        <input value={draft.name} onChange={e => update({ name: e.target.value })} placeholder="My project" />
      </label>
      <label className="field"><span>Project key</span>
        <input value={draft.key} maxLength={5} onChange={e => update({ key: e.target.value.toUpperCase() })}
          placeholder={draft.id ? 'DF' : 'Generated from the name'} />
        <small className="muted">2-5 letters used in ticket references such as {draft.key || 'KEY'}-10.
          {draft.key_aliases?.length > 0 && ` Former keys that still resolve: ${draft.key_aliases.join(', ')}.`}</small>
      </label>
      <SelectField label="Repository" value={draft.github_repo || ''} onChange={e => selectRepository(e.target.value)}>
        <option value="">Local repository / no GitHub</option>
        {githubRepos.map(repo => <option key={repo.nameWithOwner} value={repo.nameWithOwner}>{repo.nameWithOwner}{repo.isPrivate ? ' · private' : ''}</option>)}
      </SelectField>
    </FormGrid>
    <div className="button-group">
      <Button onClick={async () => { try { setGithubRepos(await api.githubRepos()); } catch (e) { setError(String(e)); } }}>Load GitHub repositories</Button>
    </div>
    {draft.github_repo
      ? <p className="muted">DarkFab clones this repository into its own data directory.</p>
      : <TextField label="Local repository path" value={draft.repo_path} onChange={repo_path => update({ repo_path })}
        placeholder="Path to a repository inside the manager data directory" />}
    <TextField label="Target branch" value={draft.target_branch} onChange={target_branch => update({ target_branch })} />
    <details>
      <summary>Advanced project settings</summary>
      <Button onClick={async () => { try { setInspection(await api.inspectPath(draft.repo_path)); } catch (e) { setError(String(e)); } }}>Inspect repository</Button>
      {inspection && <div className="summary">
        <strong>{inspection.git ? 'Git repository found' : 'No Git repository found'}</strong>
        <p>Suggested values: {JSON.stringify(inspection.suggestions)}</p>
        <Button onClick={() => { updateDefinition(inspection.suggestions); setInspection(null); }}>Apply suggestions</Button>
      </div>}
      <h3>Purpose and scope</h3>
      <FormGrid>{SCOPE_FIELDS.map(key =>
        <TextField multiline key={key} label={capitalize(key)} value={text(key)} onChange={value => updateDefinition({ [key]: value })} />)}
      </FormGrid>
      <h3>Development and verification</h3>
      <FormGrid>{TOOLING_FIELDS.map(key =>
        <TextField key={key} label={key.replace(/([A-Z])/g, ' $1')} value={text(key)} onChange={value => updateDefinition({ [key]: value })} />)}
      </FormGrid>
      <TextField label="Required GitHub checks" value={(definition.requiredChecks || []).join(', ')}
        onChange={value => updateDefinition({ requiredChecks: value.split(',').map(x => x.trim()).filter(Boolean) })} />
      <FormGrid>
        <label className="field"><span>Worker limit</span>
          <input type="number" min="1" max="10" value={definition.workerLimit || 2} onChange={e => updateDefinition({ workerLimit: Number(e.target.value) })} />
        </label>
        <SelectField label="Merge method" value={definition.mergeMethod || 'squash'}
          onChange={e => updateDefinition({ mergeMethod: e.target.value as 'squash' | 'merge' })}>
          <option value="squash">Squash</option>
          <option value="merge">Merge commit</option>
        </SelectField>
      </FormGrid>
      <CheckboxOption checked={!!definition.mergeAfterReview} onChange={mergeAfterReview => updateDefinition({ mergeAfterReview })}>
        Merge after review <small>Unchecked sends an explicit DO NOT MERGE instruction.</small>
      </CheckboxOption>
      {MODEL_ROLES.map(role => <FormGrid key={role}>
        <SelectField label={`${ROLE_LABELS[role]} provider`} value={roleModel(role)?.provider || ''}
          onChange={e => setRoleModel(role, { provider: e.target.value, model: roleModel(role)?.model || '' })}>
          <option value="">Global default</option>
          <ProviderOptions />
        </SelectField>
        <SelectField label={`${ROLE_LABELS[role]} model`} value={roleModel(role)?.model || ''}
          onChange={e => setRoleModel(role, { provider: roleModel(role)?.provider || 'codex', model: e.target.value })}>
          <option value="">Provider default</option>
          {modelOptions(roleModel(role)?.provider || 'codex', providers).map(model => <option key={model}>{model}</option>)}
        </SelectField>
      </FormGrid>)}
      <TextField multiline label="Additional instructions" value={definition.notes} onChange={notes => updateDefinition({ notes })} />
    </details>
    <div className="summary"><strong>Ready to create</strong><p>{draft.name || 'Unnamed project'} · {draft.github_repo || 'Local only'}</p></div>
  </Dialog>;
}
