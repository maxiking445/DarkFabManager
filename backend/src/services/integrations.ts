// GitHub CLI access and MCP registration, shared by the HTTP routes and the MCP tools.
import { command } from '../process.ts';
import { ensureManagedClone, managedRepoPath } from '../repositories.ts';
import { setupMcp, internalMcpStatus, inDocker } from '../mcp-setup.ts';
import { fail } from './errors.ts';

export async function githubRepositories() {
  try {
    const result = await command('gh', ['repo', 'list', '--limit', '200', '--json', 'nameWithOwner,isPrivate,description'], process.cwd(), 30000);
    if (result.code) return fail(result.stderr || 'GitHub login required', 401);
    return JSON.parse(result.stdout).map((x: any) => ({ ...x, localPath: managedRepoPath(x.nameWithOwner) }));
  } catch (e) { return fail(e instanceof Error ? e.message : String(e), 401); }
}

export async function cloneRepository(repo: string) {
  try {
    return { path: await ensureManagedClone(repo), repo };
  } catch (e) { return fail(String(e), 502); }
}

export const mcpStatus = () => ({ docker: inDocker(), internal: internalMcpStatus() });

export function registerMcp(provider: unknown) {
  if (provider !== 'codex' && provider !== 'claude') fail('Unsupported provider');
  return setupMcp(provider);
}
