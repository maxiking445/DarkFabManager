import { faArrowUpRightFromSquare } from '@fortawesome/free-solid-svg-icons';
import { Fa } from '../../components/ui/Fa.tsx';
import type { Dispatch, SetStateAction } from 'react';
import { api } from '../../services/client.ts';
import { Button } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';
import type { LoginSession } from '../../hooks/useSettingsSession.ts';

type Props = {
  login: LoginSession;
  setLogin: Dispatch<SetStateAction<LoginSession | null>>;
  onRetry: (provider: string) => void;
};

/** Progress of a provider login, with the authorization link and code entry some providers need. */
export function LoginPanel({ login, setLogin, onRetry }: Props) {
  const { act } = useWorkspace();
  return <div className="summary">
    <strong>{login.provider || 'Provider'} login · {login.status}</strong>
    <pre role="status" className="snapshot">{login.output || 'Waiting for login instructions…'}</pre>
    {login.url && <p><a href={login.url} target="_blank" rel="noopener noreferrer">Open Claude authorization <Fa icon={faArrowUpRightFromSquare} /></a></p>}
    {login.acceptsCode && <form autoComplete="off" onSubmit={event => {
      event.preventDefault();
      const input = event.currentTarget.querySelector('input')!;
      const code = input.value.trim();
      input.value = '';
      void act(() => api.submitLoginCode(login.id, code), 'Code submitted');
    }}>
      <label className="field">Authorization code<input type="password" autoComplete="off" required maxLength={4096} /></label>
      <Button variant="primary">Submit code</Button>
    </form>}
    {login.status === 'running'
      ? <Button onClick={() => act(async () => { setLogin(await api.cancelLogin(login.id)); }, 'Login status updated')}>Cancel login</Button>
      : login.status !== 'complete' && <Button onClick={() => onRetry(login.provider!)}>Retry login</Button>}
  </div>;
}
