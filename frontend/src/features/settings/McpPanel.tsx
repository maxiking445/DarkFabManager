import { useEffect, useState } from 'react';
import { api } from '../../services/client.ts';
import type { McpSetupResult, McpStatus } from '../../services/types.ts';
import { Alert, Badge, Button, Panel } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';

type Provider = 'claude' | 'codex';
const PROVIDERS: Provider[] = ['claude', 'codex'];
const label = (provider: Provider) => provider === 'claude' ? 'Claude' : 'Codex';

/** The command for the user's own terminal. The browser address is how the user reaches the app, so it is the URL their CLI needs too. */
function hostCommand(provider: Provider) {
  const url = `${location.origin}/mcp`;
  return provider === 'claude'
    ? `claude mcp add --scope user --transport http darkfab-manager ${url} --header 'Authorization: Bearer \${DARKFAB_MCP_TOKEN}'`
    : `codex mcp add darkfab-manager --url ${url} --bearer-token-env-var DARKFAB_MCP_TOKEN`;
}

/** MCP server registration, shown separately for the agents DarkFab runs and for the user's own CLIs. */
export function McpPanel() {
  const { act } = useWorkspace();
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [results, setResults] = useState<Partial<Record<Provider, McpSetupResult>>>({});

  useEffect(() => { void api.mcpStatus().then(setStatus).catch(() => {}); }, []);

  const setup = (provider: Provider) => act(async () => {
    const result = await api.setupMcp(provider);
    setResults(current => ({ ...current, [provider]: result }));
    if (!result.configured) throw new Error(result.message);
  }, `${label(provider)} set up on this computer`);

  return <Panel>
    <h2>Application MCP</h2>
    <p className="muted">Lets Claude and Codex read and change tickets in this app.</p>

    <h3>Internal · agents run by DarkFab</h3>
    <p className="muted">Set up automatically when DarkFab starts. Nothing to do here.</p>
    {PROVIDERS.map(provider => {
      const internal = status?.internal[provider];
      return <div className="list-row" key={provider}>
        <div><strong>{label(provider)}</strong><small>{internal?.message || 'Checking…'}</small></div>
        {internal && <Badge status={internal.configured ? 'configured' : 'not configured'} />}
      </div>;
    })}

    <h3>This computer · your own Claude and Codex</h3>
    <p className="muted">Requests need a token. Set <code>DARKFAB_MCP_TOKEN</code> to the same value (at least 16 characters) for DarkFab and in the environment of your CLI.</p>
    {status?.docker
      ? <p className="muted">DarkFab runs in a container, so it can only change your computer's Codex. For Claude, run the command in your own terminal and restart Claude; it then appears under <code>/mcp</code>.</p>
      : <p className="muted">DarkFab runs directly on this computer, so the button below sets it up here.</p>}
    {PROVIDERS.map(provider => {
      const manual = !!status?.docker && provider === 'claude';
      const result = results[provider];
      return <div className="summary" key={provider}>
        <strong>{label(provider)}</strong>
        {!manual && <Button variant="primary" onClick={() => setup(provider)}>Set up on this computer</Button>}
        {result?.configured && <Alert kind="success">{result.message}</Alert>}
        <pre className="snapshot">{hostCommand(provider)}</pre>
        <Button onClick={() => void navigator.clipboard?.writeText(hostCommand(provider))}>Copy command</Button>
      </div>;
    })}
  </Panel>;
}
