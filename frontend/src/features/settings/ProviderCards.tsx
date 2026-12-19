import { api } from '../../services/client.ts';
import { Badge, Button } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import type { SettingsSession } from '../../hooks/useSettingsSession.ts';
import { LoginPanel } from './LoginPanel.tsx';
import { pauseText, providerStates } from '../../lib/providers.ts';
import { ProviderUsageSection } from './ProviderUsageSection.tsx';

const PROVIDER_CARDS = ['codex', 'claude', 'ollama', 'github'];
type AgentProvider = 'codex' | 'claude' | 'ollama';
const isAgentProvider = (name: string): name is AgentProvider => name !== 'github';

/** Availability and sign-in of every provider. */
export function ProviderCards({ session }: { session: SettingsSession }) {
  const { providers, setProviders, act, setError } = useWorkspace();
  const { login, setLogin } = session;

  const startLogin = (name: string) => act(async () => {
    const result = await api.startLogin(name);
    setLogin({ id: result.id, provider: name, status: 'running', output: '' });
  }, 'Login started');

  const setEnabled = (name: AgentProvider, enabled: boolean) => act(async () => {
    await api.setProviderEnabled(name, enabled);
    setProviders(current => ({ ...current, [name]: { ...current[name], enabled } }));
  }, enabled ? 'Provider enabled' : 'Provider disabled. Running work finishes; no new work starts.');

  return <>
    <div className="provider-grid">{PROVIDER_CARDS.map(name => {
      const provider = providers[name];
      return <div className="provider" key={name}>
        <strong>{name[0].toUpperCase() + name.slice(1)}</strong>
        {provider?.available && <Badge status="available" />}
        {provider?.available && provider?.authenticated === true && <Badge status="signed in" />}
        {provider && providerStates(provider).map(state => <Badge key={state.status} status={state.status} label={state.label} />)}
        {isAgentProvider(name) && <label className="provider-switch">
          <input type="checkbox" checked={provider?.enabled !== false} disabled={!provider}
            onChange={event => setEnabled(name, event.target.checked)} />
          Enabled for new work
        </label>}
        <small>{provider?.detail || 'Checking…'}</small>
        <small>{provider?.models?.join(', ')}</small>
        {provider?.paused?.map(pause => <div key={pause.model} className="summary">
          <small>{pauseText(pause)}</small>
          <Button disabled={provider.enabled === false} onClick={() => act(async () => {
            await api.resumeModel(name, pause.model);
            setProviders(await api.providers());
          }, 'Retry requested')}>Retry now</Button>
        </div>)}
        <ProviderUsageSection provider={name} />
        {name !== 'ollama' && <Button onClick={() => startLogin(name)}>Sign in</Button>}
      </div>;
    })}</div>
    {login && <LoginPanel login={login} setLogin={setLogin} onRetry={startLogin} />}
    <Button onClick={() => void api.providers().then(setProviders).catch(e => setError(String(e)))}>Check availability</Button>
  </>;
}
