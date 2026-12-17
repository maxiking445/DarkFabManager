// Tool catalog operations, shared by the HTTP routes and the MCP tools.
import { findTool, isMcpProvider } from '../tool-catalog.ts';
import { applyTool, listTools, setToolSwitch } from '../tool-links.ts';
import { fail } from './errors.ts';

const requireTool = (id: string) => findTool(id) ?? fail('Unknown tool', 404);
function requireSwitch(enabled: unknown) {
  if (typeof enabled !== 'boolean') fail('enabled must be true or false');
  return enabled;
}

export const list = () => listTools();

export function setEnabled(id: string, enabled: unknown) {
  const tool = requireTool(id);
  return setToolSwitch(tool, '', requireSwitch(enabled));
}

export function setProviderEnabled(id: string, provider: string, enabled: unknown) {
  const tool = requireTool(id);
  if (!isMcpProvider(provider)) fail('This provider does not support MCP tools');
  return setToolSwitch(tool, provider, requireSwitch(enabled));
}

export const apply = (id: string) => applyTool(requireTool(id));
