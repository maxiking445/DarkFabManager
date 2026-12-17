// The fixed catalog of MCP tools and the persisted links between them and providers.
// A new built-in tool is one more entry in TOOL_CATALOG; arbitrary installation is not supported.
import { db, row, rows } from './db.ts';

export const MCP_PROVIDERS = ['codex', 'claude'] as const;
export type McpProvider = typeof MCP_PROVIDERS[number];
export const TOOL_PROVIDERS = ['codex', 'claude', 'ollama', 'github'] as const;
export const isMcpProvider = (value: string): value is McpProvider => (MCP_PROVIDERS as readonly string[]).includes(value);

export const TOOL_CATALOG = [{
  id: 'darkfab',
  server: 'darkfab-manager',
  name: 'DarkFab',
  description: 'Lets agents read and change projects, tickets, schedules, agents and roles of this app.',
  builtIn: true,
}] as const;
export type Tool = typeof TOOL_CATALOG[number];
export const findTool = (id: string) => TOOL_CATALOG.find(tool => tool.id === id);

// provider '' holds the global switch of a tool. A missing row means "not decided yet": the default is enabled.
db.exec(`CREATE TABLE IF NOT EXISTS tool_links (
  tool TEXT NOT NULL, provider TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL,
  PRIMARY KEY(tool, provider)
)`);

// The URL DarkFab itself last wrote into a provider configuration. It is the proof of ownership of a registration.
db.exec(`CREATE TABLE IF NOT EXISTS tool_registrations (
  tool TEXT NOT NULL, provider TEXT NOT NULL, url TEXT NOT NULL,
  PRIMARY KEY(tool, provider)
)`);
export const ownedUrl = (tool: string, provider: string) =>
  row('SELECT url FROM tool_registrations WHERE tool=? AND provider=?', tool, provider)?.url as string | undefined;
export function saveOwnedUrl(tool: string, provider: string, url: string) {
  db.prepare('INSERT INTO tool_registrations(tool,provider,url) VALUES (?,?,?) ON CONFLICT(tool,provider) DO UPDATE SET url=excluded.url')
    .run(tool, provider, url);
}
export const forgetOwnedUrl = (tool: string, provider: string) =>
  void db.prepare('DELETE FROM tool_registrations WHERE tool=? AND provider=?').run(tool, provider);

export function savedSwitch(tool: string, provider = '') {
  const saved = row('SELECT enabled FROM tool_links WHERE tool=? AND provider=?', tool, provider);
  return saved ? Boolean(saved.enabled) : undefined;
}
export function saveSwitch(tool: string, provider: string, enabled: boolean) {
  db.prepare('INSERT INTO tool_links(tool,provider,enabled) VALUES (?,?,?) ON CONFLICT(tool,provider) DO UPDATE SET enabled=excluded.enabled')
    .run(tool, provider, Number(enabled));
}
/** Stores a default without ever overwriting a decision. */
export function seedSwitch(tool: string, provider: string, enabled = true) {
  db.prepare('INSERT OR IGNORE INTO tool_links(tool,provider,enabled) VALUES (?,?,?)').run(tool, provider, Number(enabled));
}

/** Whether agents of this provider may use the tool. */
export function toolActive(tool: string, provider: string) {
  return isMcpProvider(provider) && (savedSwitch(tool) ?? true) && (savedSwitch(tool, provider) ?? true);
}

/** MCP server names that runs of this provider must not use. */
export const blockedServers = (provider: string) => TOOL_CATALOG.filter(tool => !toolActive(tool.id, provider)).map(tool => tool.server);

/** Names of the agent profiles that use a provider. */
export const profileNames = (provider: string) =>
  rows('SELECT name FROM agent_profiles WHERE provider=? ORDER BY id', provider).map(agent => String(agent.name));

export const mcpUrl = (env: NodeJS.ProcessEnv = process.env) => `http://127.0.0.1:${env.PORT || 3000}/mcp`;
