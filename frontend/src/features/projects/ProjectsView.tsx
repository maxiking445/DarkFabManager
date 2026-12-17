import { useState, type Dispatch, type SetStateAction } from 'react';
import { api } from '../../services/client.ts';
import type { ProjectDraft } from '../../services/types.ts';
import { Button, Page, PageTitle } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { emptyProject } from '../../lib/drafts.ts';
import { ProjectForm } from './ProjectForm.tsx';

type Props = {
  draft: ProjectDraft | null;
  setDraft: Dispatch<SetStateAction<ProjectDraft | null>>;
};

export function ProjectsView({ draft, setDraft }: Props) {
  const { state, projectId, act, goTo } = useWorkspace();

  const [exported, setExported] = useState<{ id: number; name: string; time: string } | null>(null);

  const download = (id: number, name: string) => act(async () => {
    setExported(null);
    const archive = await api.downloadProject(id);
    const url = URL.createObjectURL(archive.blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = archive.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    setExported({ id, name, time: archive.time });
  }, 'Project archive downloaded');

  const save = () => act(async () => {
    if (!draft) return;
    const body = draft as Parameters<typeof api.createProject>[0];
    const result = draft.id ? await api.updateProject(draft.id, body) : await api.createProject(body);
    setDraft(null);
    goTo('board', 0, draft.id ? projectId : (result as { id: number }).id);
  }, 'Project saved');

  return <Page>
    <PageTitle eyebrow="WORKSPACE SETUP" title="Projects" description="Start with a repository, then add detail only when you need it."
      actions={<Button variant="primary" onClick={() => setDraft(emptyProject())}>+ New project</Button>} />
    <div className="list">{state.projects.map(project =>
      <div className="list-row" key={project.id}>
        <div><strong>{project.name}</strong><small>{project.repo_path} · {project.github_repo || 'Local project'}</small>
          {exported?.id === project.id && <small>Export source: {exported.name} · Managed Docker checkout · {exported.time}</small>}</div>
        <div className="button-group">
          <Button onClick={() => act(() => api.initializeProject(project.id), 'Repository initialized')}>Initialize</Button>
          <Button onClick={() => act(() => api.analyzeProject(project.id), 'Draft baseline created')}>Analyze</Button>
          <Button onClick={() => act(() => api.importIssues(project.id), 'Issues imported')}>Import issues</Button>
          <Button onClick={() => download(project.id, project.name)}>Download project</Button>
          <Button onClick={() => setDraft(structuredClone(project))}>Edit</Button>
        </div>
      </div>)}
    </div>
    {draft && <ProjectForm draft={draft} setDraft={setDraft} onSave={save} />}
  </Page>;
}
