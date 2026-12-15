import { useState } from 'react';
import { api } from '../../services/client.ts';
import type { McpSetupResult, Settings } from '../../services/types.ts';
import { Alert, Badge, Button, Panel, SelectField } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import { LoginPanel } from './LoginPanel.tsx';
import type { SettingsSession } from '../../hooks/useSettingsSession.ts';

const PROVIDER_CARDS = ['codex', 'claude', 'ollama', 'github'];
const LIMITED_PROVIDERS = ['codex', 'claude', 'ollama'];

export function ProvidersTab({ session }: { session: SettingsSession }) {
  const { state, setState, providers, setProviders, act } = useWorkspace();
  const { login, setLogin } = session;
  const [mcpSetup, setMcpSetup] = useState<McpSetupResult | null>(null);
  const settings = state.settings;

  const patchSettings = (patch: Partial<Settings>) => setState(s => ({ ...s, settings: { ...s.settings, ...patch } }));
  const setPermission = (key: string, value: string) => patchSettings({ agentPermissions: { ...settings.agentPermissions, [key]: value } });

  const startLogin = (name: string) => act(async () => {
    const result = await api.startLogin(name);
    setLogin({ id: result.id, provider: name, status: 'running', output: '' });
  }, 'Login started');

  const setupMcp = (name: 'codex' | 'claude') => act(async () => {
    const result = await api.setupMcp(name);
    setMcpSetup(result);
    if (!result.configured) throw new Error(result.message);
  }, 'MCP setup finished');

  return <>
    <Panel>
      <h2>Providers</h2>
      <div className="provider-grid">{PROVIDER_CARDS.map(name => {
        const provider = providers[name];
        return <div className="provider" key={name}>
          <strong>{name[0].toUpperCase() + name.slice(1)}</strong>
          <Badge status={provider?.available ? 'available' : 'unavailable'} />
          {provider?.available && provider?.authenticated === true && <Badge status="signed in" />}
          {provider?.available && provider?.authenticated === false && <Badge status="login required" />}
          <small>{provider?.detail || 'Checking…'}</small>
          <small>{provider?.models?.join(', ')}</small>
          {name !== 'ollama' && <Button onClick={() => startLogin(name)}>Sign in</Button>}
          {(name === 'codex' || name === 'claude') && <Button onClick={() => setupMcp(name)}>Set up application MCP</Button>}
        </div>;
      })}</div>
      {login && <LoginPanel login={login} setLogin={setLogin} onRetry={startLogin} />}
      <Button onClick={() => void api.providers().then(setProviders)}>Check availability</Button>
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
    {mcpSetup && <div className="summary">
      <strong>{mcpSetup.provider} MCP configuration</strong>
      {mcpSetup.configured && !mcpSetup.hostVisible && <Alert kind="warning">
        Registered inside the container only, so <code>/mcp</code> in your own {mcpSetup.provider} will not list it yet. Run this on your computer once:
      </Alert>}
      <p>{mcpSetup.message}</p>
      <pre className="snapshot">{mcpSetup.command}</pre>
      <Button onClick={() => void navigator.clipboard?.writeText(mcpSetup.command)}>Copy command</Button>
      <pre className="snapshot">{mcpSetup.output}</pre>
    </div>}
  </>;
}
