import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { run } from '../db.ts';
import { command } from '../process.ts';

export function shellSafeBranch(id:number) { return `darkfab/ticket-${id}`; }
export async function git(args:string[],cwd:string) { const r=await command('git',args,cwd,120000); if(r.code) throw Error(`git ${args[0]}: ${r.stderr||r.stdout}`); return r.stdout.trim(); }
export async function gh(args:string[],cwd:string) { const r=await command('gh',args,cwd,120000); if(r.code) throw Error(`gh ${args[0]}: ${r.stderr||r.stdout}`); return r.stdout.trim(); }
export async function workspace(ticket:any,p:any) {
  const repo=resolve(p.repo_path); if(!existsSync(join(repo,'.git'))) throw Error('Repository path is not a Git repository');
  const branch=ticket.branch||shellSafeBranch(ticket.id);
  const worktree=join(process.env.DATA_DIR||'./data','worktrees',`ticket-${ticket.id}`);
  mkdirSync(resolve(worktree,'..'),{recursive:true});
  if(!existsSync(worktree)) {
    const local=await command('git',['show-ref','--verify','--quiet',`refs/heads/${branch}`],repo);
    await git(local.code===0?['worktree','add',worktree,branch]:['worktree','add','-b',branch,worktree,p.target_branch],repo);
  }
  run('UPDATE tickets SET branch=? WHERE id=?',branch,ticket.id);
  return worktree;
}
