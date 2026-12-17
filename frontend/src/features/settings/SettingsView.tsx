import { defaultRoleIcon } from '../../lib/role-icons.ts';
import { useState } from 'react';
import type { RoleDraft } from '../../services/types.ts';
import { Button, Page, PageTitle, Tabs } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import type { SettingsSession } from '../../hooks/useSettingsSession.ts';
import { emptyAgent } from '../../lib/drafts.ts';
import { routeHash, settingsTabs } from '../../lib/navigation.ts';
import { AgentDialog } from './AgentDialog.tsx';
import { AgentsTab } from './AgentsTab.tsx';
import { JobForm } from './JobForm.tsx';
import { ProvidersTab } from './ProvidersTab.tsx';
import { RoleDialog } from './RoleDialog.tsx';
import { RolesTab } from './RolesTab.tsx';
import { SchedulerTab } from './SchedulerTab.tsx';
import { ToolsTab } from './ToolsTab.tsx';

type Tab = typeof settingsTabs[number];

const TAB_LABELS: Record<Tab, string> = { providers: 'Providers', tools: 'Tools', agents: 'Agents', roles: 'Roles', scheduler: 'Scheduler' };

type Props = {
  /** Selected tab, taken from the URL. */
  tab: Tab;
  session: SettingsSession;
  /** Scheduled job named by the URL, or 0. */
  job: number;
};

export function SettingsView({ tab, session, job }: Props) {
  const { projectId } = useWorkspace();
  const { agentDraft, setAgentDraft, jobDraft, setJobDraft } = session;
  const [roleDraft, setRoleDraft] = useState<RoleDraft | null>(null);

  return <Page>
    <PageTitle eyebrow="CONFIGURATION" title="Settings" description="Configure providers, tools, worker profiles, roles and scheduled jobs." />
    <Tabs active={tab} tabs={settingsTabs.map(id => ({ id, label: TAB_LABELS[id], href: routeHash('settings', projectId, id) }))} />
    {tab === 'providers' && <ProvidersTab session={session} />}
    {tab === 'tools' && <ToolsTab />}
    {(tab === 'agents' || tab === 'roles') && <div className="creation-actions">
      <Button type="button" variant="primary"
        aria-label={tab === 'agents' ? 'Create agent' : 'Create role'}
        onClick={() => tab === 'agents'
          ? setAgentDraft(emptyAgent())
          : setRoleDraft({ newRole: true, role: '', name: '', icon: defaultRoleIcon, scope: 0, instructions: '' })}>
        {tab === 'agents' ? '+ Agent' : '+ Role'}
      </Button>
    </div>}
    {tab === 'agents' && <AgentsTab onEdit={setAgentDraft} />}
    {tab === 'scheduler' && <>
      <SchedulerTab highlighted={job} onEdit={setJobDraft} />
      {jobDraft && <JobForm draft={jobDraft} setDraft={setJobDraft} />}
    </>}
    {tab === 'roles' && <RolesTab onEdit={setRoleDraft} />}
    {agentDraft && <AgentDialog draft={agentDraft} setDraft={setAgentDraft} />}
    {roleDraft && <RoleDialog draft={roleDraft} setDraft={setRoleDraft} />}
  </Page>;
}
