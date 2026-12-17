import { api } from '../../services/client.ts';
import { Badge, Button } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import type { SettingsSession } from '../../hooks/useSettingsSession.ts';
import { LoginPanel } from './LoginPanel.tsx';
import { ProviderUsageSection } from './ProviderUsageSection.tsx';

const PROVIDER_CARDS = ['codex', 'claude', 'ollama', 'github'];

/** Availability and sign-in of every provider. */
export function ProviderCards({ session }: { session: SettingsSession }) {
  const { providers, setProviders, act, setError } = useWorkspace();
  const { login, setLogin } = session;

  const startLogin = (name: string) => act(async () => {
    const result = await api.startLogin(name);
    setLogin({ id: result.id, provider: name, status: 'running', output: '' });
  }, 'Login started');

  return <>
    <div className="provider-grid">{PROVIDER_CARDS.map(name => {
      const provider = providers[name];
      return <div className="provider" key={name}>
        <strong>{name[0].toUpperCase() + name.slice(1)}</strong>
        <Badge status={provider?.available ? 'available' : 'unavailable'} />
        {provider?.available && provider?.authenticated === true && <Badge status="signed in" />}
        {provider?.available && provider?.authenticated === false && <Badge status="login required" />}
        <small>{provider?.detail || 'Checking…'}</small>
        <small>{provider?.models?.join(', ')}</small>
        {provider?.paused?.map(pause => <div key={pause.model} className="summary">
          <Badge status="paused" />
          <small>{pause.model || 'Default model'} is paused until {new Date(pause.until).toLocaleTimeString()} ({pause.attempts}× limit): {pause.reason}</small>
          <Button onClick={() => act(() => api.resumeModel(name, pause.model), 'Model resumed')}>Resume now</Button>
        </div>)}
        <ProviderUsageSection provider={name} />
        {name !== 'ollama' && <Button onClick={() => startLogin(name)}>Sign in</Button>}
      </div>;
    })}</div>
    {login && <LoginPanel login={login} setLogin={setLogin} onRetry={startLogin} />}
    <Button onClick={() => void api.providers().then(setProviders).catch(e => setError(String(e)))}>Check availability</Button>
  </>;
}
