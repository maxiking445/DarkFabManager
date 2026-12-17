import { api } from '../../services/client.ts';
import type { Settings } from '../../services/types.ts';
import { Button, Panel, SelectField } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { McpPanel } from './McpPanel.tsx';
import { ProviderCards } from './ProviderCards.tsx';
import { SetupGuidePanel } from '../onboarding/SetupGuidePanel.tsx';
import type { SettingsSession } from '../../hooks/useSettingsSession.ts';

const LIMITED_PROVIDERS = ['codex', 'claude', 'ollama'];

export function ProvidersTab({ session }: { session: SettingsSession }) {
  const { state, setState, act } = useWorkspace();
  const settings = state.settings;

  const patchSettings = (patch: Partial<Settings>) => setState(s => ({ ...s, settings: { ...s.settings, ...patch } }));
  const setPermission = (key: string, value: string) => patchSettings({ agentPermissions: { ...settings.agentPermissions, [key]: value } });

  return <>
    <SetupGuidePanel />
    <Panel>
      <h2>Providers</h2>
      <ProviderCards session={session} />
    </Panel>
    <Panel>
      <h2>Agent permissions</h2>
      <SelectField label="Codex approvals" value={settings.agentPermissions?.codexApproval || 'never'} onChange={e => setPermission('codexApproval', e.target.value)}>
        <option value="never">Never prompt</option>
        <option value="on-request" disabled>Manual approval unavailable in background runs</option>
      </SelectField>
      <SelectField label="Claude mode" value={settings.agentPermissions?.claudeMode || 'acceptEdits'} onChange={e => setPermission('claudeMode', e.target.value)}>
        <option value="manual">Manual</option>
        <option value="acceptEdits">Accept edits</option>
        <option value="auto">Auto</option>
      </SelectField>
      <Button variant="primary" onClick={() => act(() => api.saveSettings({ agentPermissions: settings.agentPermissions }))}>Save permissions</Button>
    </Panel>
    <Panel>
      <h2>Worker limits</h2>
      <p className="muted">Maximum simultaneous runs per provider. Todo tickets wait for a free matching slot.</p>
      {LIMITED_PROVIDERS.map(provider => <label className="field" key={provider}>
        <span>{provider}</span>
        <input type="number" min="0" max="20" value={settings.providerLimits?.[provider] ?? 2}
          onChange={e => patchSettings({ providerLimits: { ...settings.providerLimits, [provider]: Number(e.target.value) } })} />
      </label>)}
      <Button variant="primary" onClick={() => act(() => api.saveSettings({ providerLimits: settings.providerLimits }))}>Save worker limits</Button>
    </Panel>
    <McpPanel />
  </>;
}
