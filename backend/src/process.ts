import { spawn, type ChildProcess } from 'node:child_process';

export type Result = { code: number; stdout: string; stderr: string };
export function command(bin: string, args: string[], cwd: string, timeout = 120000, input?: string, onLine?: (line:string)=>void, signal?: AbortSignal, env: NodeJS.ProcessEnv = process.env): Promise<Result> {
  return new Promise((resolve, reject) => {
    // Agents and other child processes must not inherit the MCP admin scope.
    const { DARKFAB_MCP_ADMIN_TOKEN: _adminToken, ...childEnv } = env;
    const child = spawn(bin, args, { cwd, env: childEnv, stdio: ['pipe','pipe','pipe'], detached: true });
    let stdout = '', stderr = '', buffer = '';
    let killTimer:ReturnType<typeof setTimeout>|undefined,stopping=false;
    const stop = () => { if(stopping)return; stopping=true; try { process.kill(-child.pid!, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
      killTimer=setTimeout(()=>{try{process.kill(-child.pid!,'SIGKILL')}catch{child.kill('SIGKILL')}},5000); };
    const timer = setTimeout(stop, timeout);
    signal?.addEventListener('abort', stop, { once: true });
    child.stdout.on('data', chunk => { const str=String(chunk); stdout += str; buffer += str; const lines=buffer.split('\n'); buffer=lines.pop()||''; for (const line of lines) onLine?.(line); });
    child.stderr.on('data', chunk => { const str=String(chunk); stderr += str; buffer += str; const lines=buffer.split('\n'); buffer=lines.pop()||''; for (const line of lines) onLine?.(line); });
    child.on('error', error => { clearTimeout(timer); if(killTimer)clearTimeout(killTimer); reject(error); });
    child.on('close', code => { clearTimeout(timer); if(killTimer)clearTimeout(killTimer); if(buffer) onLine?.(buffer); resolve({ code: code ?? -1, stdout, stderr }); });
    child.stdin.on('error', () => {}); // child may exit before reading stdin (EPIPE); the close event reports the result
    child.stdin.end(input);
  });
}
export function classify(error: string): 'auth'|'quota'|'environment'|'model'|'approval_needed'|'failure'|'prerequisite' {
  if (/\bspawn\b.*\bENOENT\b|\bmissing (?:required )?(?:credential|environment variable|executable)\b|command not found|not a git repository/i.test(error)) return 'prerequisite';
  if (/login|unauthorized|authentication|credential|401/i.test(error)) return 'auth';
  if (/quota|rate.limit|usage.limit|429/i.test(error)) return 'quota';
  if (/model.*(not found|unavailable|unsupported|unknown)|invalid model/i.test(error)) return 'model';
  if (/approval required|permission prompt|approval denied|requires approval|user approval|permission denied by policy|tool use denied/i.test(error)) return 'approval_needed';
  if (/permission denied|repository not found/i.test(error)) return 'prerequisite';
  if (/ENOENT|not found|ECONN|network|timeout|socket|sandbox/i.test(error)) return 'environment';
  return 'failure';
}
