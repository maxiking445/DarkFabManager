import { useState, type Dispatch, type SetStateAction } from 'react';
import { api } from '../../services/client.ts';
import type { Project, ProjectDraft } from '../../services/types.ts';
import { Button, Page, PageTitle } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { emptyProject } from '../../lib/drafts.ts';
import { ProjectForm } from './ProjectForm.tsx';
import { PublishDialog } from './PublishDialog.tsx';

type Props = {
  draft: ProjectDraft | null;
  setDraft: Dispatch<SetStateAction<ProjectDraft | null>>;
};

export function ProjectsView({ draft, setDraft }: Props) {
  const { state, projectId, act, goTo } = useWorkspace();

  const [publishing, setPublishing] = useState<Project | null>(null);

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
        <div><strong>{project.name}</strong><small>{project.repo_path} · {project.github_repo
          ? <a href={`https://github.com/${project.github_repo}`} target="_blank" rel="noreferrer">https://github.com/{project.github_repo}</a>
          : 'Local project'}</small></div>
        <div className="button-group">
          <Button onClick={() => act(() => api.initializeProject(project.id), 'Repository initialized')}>Initialize</Button>
          <Button onClick={() => act(() => api.analyzeProject(project.id), 'Draft baseline created')}>Analyze</Button>
          <Button onClick={() => act(() => api.importIssues(project.id), 'Issues imported')}>Import issues</Button>
          {!project.github_repo && <Button onClick={() => setPublishing(project)}>Publish to GitHub</Button>}
          <Button onClick={() => setDraft(structuredClone(project))}>Edit</Button>
        </div>
      </div>)}
    </div>
    {draft && <ProjectForm draft={draft} setDraft={setDraft} onSave={save} />}
    {publishing && <PublishDialog project={publishing} onClose={() => setPublishing(null)} />}
  </Page>;
}
