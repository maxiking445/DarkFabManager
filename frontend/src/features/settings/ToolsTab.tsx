import { useEffect, useState } from 'react';
import { api } from '../../services/client.ts';
import type { Tool } from '../../services/types.ts';
import { Alert, Badge, Button, Panel } from '../../components/ui/index.ts';
import { useWorkspace } from '../../context/WorkspaceContext.tsx';

const label = (provider: string) => provider === 'github' ? 'GitHub' : provider[0].toUpperCase() + provider.slice(1);

/** Commands for the user's own terminal. The browser address is how the user reaches the app, so their CLI needs the same one. */
function hostCommands() {
  const url = `${location.origin}/mcp`;
  return [
    { provider: 'Claude', command: `claude mcp add --scope user --transport http darkfab-manager ${url} --header 'Authorization: Bearer \${DARKFAB_MCP_TOKEN}'` },
    { provider: 'Codex', command: `codex mcp add darkfab-manager --url ${url} --bearer-token-env-var DARKFAB_MCP_TOKEN` },
  ];
}

function HostAccess() {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState('');
  return <div className="summary">
    <Button aria-expanded={open} onClick={() => setOpen(!open)}>Set up host access</Button>
    {open && <>
      <p className="muted">To use DarkFab from your own Claude or Codex, run the command in a terminal on your computer, then restart the CLI. DarkFab does not change your computer's configuration.</p>
      <p className="muted">Requests need a token. Set <code>DARKFAB_MCP_TOKEN</code> to the same value (at least 16 characters) for DarkFab and in the environment of your CLI.</p>
      {hostCommands().map(({ provider, command }) => <div key={provider}>
        <strong>{provider}</strong>
        <pre className="snapshot">{command}</pre>
        <Button aria-label={`Copy ${provider} command`} onClick={() => void navigator.clipboard?.writeText(command).then(() => setCopied(provider))}>
          {copied === provider ? 'Copied' : 'Copy command'}
        </Button>
      </div>)}
    </>}
  </div>;
}

/** Catalog of the MCP tools for agents run by DarkFab, with their provider links. */
export function ToolsTab() {
  const { act, setError } = useWorkspace();
  const [tools, setTools] = useState<Tool[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { void api.tools().then(setTools).catch(e => setError(String(e))); }, []);

  const change = async (request: () => Promise<Tool>) => {
    setBusy(true);
    await act(async () => {
      const updated = await request();
      setTools(current => current && current.map(tool => tool.id === updated.id ? updated : tool));
    });
    setBusy(false);
  };

  if (!tools) return <Panel><p className="muted">Checking tools…</p></Panel>;
  return <>
    {tools.map(tool => <Panel key={tool.id}>
      <h2>{tool.name}</h2>
      <p className="muted">{tool.description} Agents use it only inside the DarkFab environment.</p>
      <p>{tool.builtIn && <Badge status="built-in" />} {tool.installed ? <Badge status="installed" /> : <Badge status="available" />}</p>
      <label className="checkbox-option"><input type="checkbox" checked={tool.enabled} disabled={busy}
        onChange={e => { const enabled = e.target.checked; void change(() => api.setToolEnabled(tool.id, enabled)); }} /> Enable {tool.name}</label>

      <h3>Providers</h3>
      {tool.providers.map(link => <div className="list-row" key={link.provider}>
        <div>
          {link.supported
            ? <label className="checkbox-option"><input type="checkbox" checked={link.enabled} disabled={busy || !tool.enabled}
                onChange={e => { const enabled = e.target.checked; void change(() => api.setToolLink(tool.id, link.provider as 'codex' | 'claude', enabled)); }} /> <strong>{label(link.provider)}</strong></label>
            : <strong>{label(link.provider)}</strong>}
          <small>{link.message}</small>
          {link.supported && <small>Profiles: {link.profiles.join(', ') || 'none'}</small>}
        </div>
        <Badge status={link.state} />
      </div>)}
      {tool.providers.some(link => link.state === 'failed') && <Alert kind="error">A link is not working. Check the message above.</Alert>}
      <Button disabled={busy} onClick={() => change(() => api.applyTool(tool.id))}>Apply again</Button>
      {tool.id === 'darkfab' && <HostAccess />}
    </Panel>)}
  </>;
}
