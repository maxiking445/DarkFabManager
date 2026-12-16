import { existsSync, mkdirSync, renameSync } from 'node:fs';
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
  // A worktree whose link to the repository is broken (moved data directory) is repaired, or kept aside and rebuilt.
  if(existsSync(worktree)&&(await command('git',['rev-parse','--git-dir'],worktree)).code!==0) {
    await command('git',['worktree','repair',resolve(worktree)],repo);
    if((await command('git',['rev-parse','--git-dir'],worktree)).code!==0) renameSync(worktree,`${worktree}.broken-${Date.now()}`);
  }
  if(!existsSync(worktree)) {
    await git(['worktree','prune'],repo);
    const local=await command('git',['show-ref','--verify','--quiet',`refs/heads/${branch}`],repo);
    await git(local.code===0?['worktree','add',worktree,branch]:['worktree','add','-b',branch,worktree,p.target_branch],repo);
  }
  run('UPDATE tickets SET branch=? WHERE id=?',branch,ticket.id);
  return worktree;
}

const IDENTITY=['-c','user.name=DarkFab Agent','-c','user.email=agent@darkfab.local'];
export const merging=async(cwd:string)=>(await command('git',['rev-parse','-q','--verify','MERGE_HEAD'],cwd)).code===0;
const dirty=async(cwd:string)=>Boolean(await git(['status','--porcelain'],cwd));

/** Unfinished work of an earlier run is committed so it can never block merging the target branch. */
export async function keepUnfinishedWork(ticketId:number,cwd:string) {
  if(await merging(cwd)||!await dirty(cwd)) return;
  await git(['add','-A'],cwd);
  await git([...IDENTITY,'commit','-m',`chore: DF-${ticketId} keep unfinished work (DarkFab Agent)`],cwd);
}
/** Testing starts from the committed state; leftovers stay recoverable in the stash. */
export async function setAsideLeftovers(ticketId:number,cwd:string) {
  if(await merging(cwd)) await git(['merge','--abort'],cwd);
  if(await dirty(cwd)) await git([...IDENTITY,'stash','push','-u','-m',`darkfab: DF-${ticketId} leftovers`],cwd);
}
/** Pushes the ticket branch; if someone else updated it on the remote, their commits are merged in first. */
export async function pushBranch(cwd:string,branch:string) {
  const first=await command('git',['push','-u','origin',branch],cwd,120000);
  if(!first.code) return;
  if(!/non-fast-forward|fetch first/i.test(first.stderr)) throw Error(`git push: ${first.stderr||first.stdout}`);
  await git(['fetch','origin',branch],cwd);
  const merged=await command('git',[...IDENTITY,'merge','--no-edit','FETCH_HEAD'],cwd);
  if(merged.code) { await command('git',['merge','--abort'],cwd); throw Error(`git merge: ${merged.stderr||merged.stdout}`); }
  await git(['push','-u','origin',branch],cwd);
}
