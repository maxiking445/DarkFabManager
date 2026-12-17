// Minimal MCP (JSON-RPC over HTTP) server that exposes the manager to agents.
import type { Logger } from './errors.ts';
import { ServiceError } from './errors.ts';
import { ADMIN_TOKEN_VARIABLE, type Scope } from './mcp-auth.ts';
import { InvalidArguments, mcpTools, PartialFailure } from './mcp-tools.ts';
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

/** An authenticated caller. */
export type Caller = { scope: Scope; log: Logger };

const content = (value: unknown) => [{ type: 'text', text: JSON.stringify(redact(value)) }];
const failure = (id: unknown, message: string): McpOutcome =>
  ({ kind: 'result', id, result: { isError: true, content: [{ type: 'text', text: redactText(message) }] } });
const protocolError = (id: unknown, code: number, message: string): McpOutcome =>
  ({ kind: 'error', id, code, message: redactText(message) });

/** Failures of external commands (sign-in, git, gh) quote their output, which is never passed on. */
const publicMessage = ({ status, message }: ServiceError) =>
  status === 401 || status >= 500 ? 'An external command failed. Check the manager UI and its provider sign-in.' : message;

async function callTool(id: unknown, params: any, caller: Caller): Promise<McpOutcome> {
  const tool = mcpTools.get(params?.name);
  if (!tool) return protocolError(id, -32602, 'Unknown MCP tool');
  if (tool.admin && caller.scope !== 'admin') {
    return failure(id, `Admin scope required: send "Authorization: Bearer <${ADMIN_TOKEN_VARIABLE}>". The operation was not performed.`);
  }
  try {
    const args = params.arguments === undefined ? {} : params.arguments;
    return { kind: 'result', id, result: { content: content(await tool.call(args, caller)) } };
  } catch (e) {
    if (e instanceof InvalidArguments) return protocolError(id, -32602, e.message);
    if (e instanceof PartialFailure) return { kind: 'result', id, result: { isError: true, content: content({ error: e.message, ...e.report }) } };
    if (e instanceof ServiceError) return failure(id, publicMessage(e));
    throw e;
  }
}

/** Handles one JSON-RPC message of an authenticated caller. */
export async function handleMcpMessage(message: any, caller: Caller): Promise<McpOutcome> {
  const id = message.id ?? null;
  try {
    if (typeof message.method !== 'string') return protocolError(id, -32600, 'Invalid JSON-RPC request');
    if (message.method === 'initialize') return { kind: 'result', id, result: { protocolVersion: '2025-03-26', serverInfo: { name: 'DarkFab Manager', version: '1.0' }, capabilities: { tools: {} } } };
    if (message.method === 'notifications/initialized') return { kind: 'accepted' };
    if (message.method === 'tools/list') return { kind: 'result', id, result: { tools: definitions } };
    if (message.method === 'tools/call') return await callTool(id, message.params, caller);
    return protocolError(id, -32601, 'Unsupported MCP method');
  } catch (error) {
    // Unexpected failures may quote files, commands or credentials.
    caller.log.error({ err: error }, 'MCP request failed');
    return protocolError(id, -32603, 'Internal error');
  }
}
