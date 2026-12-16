// Minimal MCP (JSON-RPC over HTTP) server that exposes the manager to agents.
import { ProfileError } from '../profiles.ts';
import { ADMIN_TOKEN_VARIABLE, hasAdminScope } from './mcp-auth.ts';
import { InvalidArguments, mcpTools, WorkflowError, type Api } from './mcp-tools.ts';
import { redact, redactText } from './redact.ts';

const definitions = [...mcpTools].map(([name, { description, inputSchema, admin }]) => ({
  name,
  description: admin ? `${description} (requires admin scope)` : description,
  inputSchema,
}));

export type McpOutcome =
  | { kind: 'result'; id: unknown; result: unknown }
  | { kind: 'accepted' }
  | { kind: 'error'; id: unknown; message: string; code: number };

const content = (value: unknown) => [{ type: 'text', text: JSON.stringify(redact(value)) }];
const failure = (id: unknown, message: string): McpOutcome =>
  ({ kind: 'result', id, result: { isError: true, content: [{ type: 'text', text: redactText(message) }] } });
const protocolError = (id: unknown, code: number, message: string): McpOutcome =>
  ({ kind: 'error', id, code, message: redactText(message) });

async function callTool(id: unknown, params: any, authorization: string | undefined, api: Api): Promise<McpOutcome> {
  const tool = mcpTools.get(params?.name);
  if (!tool) return protocolError(id, -32602, 'Unknown MCP tool');
  if (tool.admin && !hasAdminScope(authorization)) {
    return failure(id, `Admin scope required: send "Authorization: Bearer <${ADMIN_TOKEN_VARIABLE}>". The operation was not performed.`);
  }
  try {
    const args = params.arguments === undefined ? {} : params.arguments;
    return { kind: 'result', id, result: { content: content(await tool.call(args, api)) } };
  } catch (e) {
    if (e instanceof InvalidArguments || (e instanceof ProfileError && e.status === 400)) return protocolError(id, -32602, e.message);
    if (e instanceof WorkflowError && e.details !== undefined) return { kind: 'result', id, result: { isError: true, content: content({ error: e.message, ...e.details as object }) } };
    if (e instanceof WorkflowError || e instanceof ProfileError) return failure(id, e.message);
    throw e;
  }
}

/** Handles one JSON-RPC message. `api` performs requests against the app's own HTTP routes. */
export async function handleMcpMessage(message: any, authorization: string | undefined, api: Api): Promise<McpOutcome> {
  const id = message.id ?? null;
  try {
    if (typeof message.method !== 'string') return protocolError(id, -32600, 'Invalid JSON-RPC request');
    if (message.method === 'initialize') return { kind: 'result', id, result: { protocolVersion: '2025-03-26', serverInfo: { name: 'DarkFab Manager', version: '1.0' }, capabilities: { tools: {} } } };
    if (message.method === 'notifications/initialized') return { kind: 'accepted' };
    if (message.method === 'tools/list') return { kind: 'result', id, result: { tools: definitions } };
    if (message.method === 'tools/call') return await callTool(id, message.params, authorization, api);
    return protocolError(id, -32601, 'Unsupported MCP method');
  } catch {
    // Unexpected failures may quote files, commands or credentials.
    return protocolError(id, -32603, 'Internal error');
  }
}
