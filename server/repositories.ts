import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { command } from './process.ts';

export function managedRepoPath(repo:string) {
  if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)||repo.split('/').some(part=>part==='.'||part==='..'))throw Error('A GitHub repository in owner/name format is required');
  return resolve(process.env.DATA_DIR||'./data','repos',...repo.split('/'));
}

export async function ensureManagedClone(repo:string) {
  const path=managedRepoPath(repo);
  if(existsSync(join(path,'.git')))return path;
  if(existsSync(path))throw Error(`Clone destination exists but is not a Git repository: ${path}`);
  mkdirSync(join(path,'..'),{recursive:true});
  const result=await command('gh',['repo','clone',repo,path],process.cwd(),120000);
  if(result.code!==0)throw Error(result.stderr||result.stdout||`Could not clone ${repo}`);
  return path;
}

export async function refreshManagedBase(repo:string,branch:string,path:string) {
  if(resolve(path)!==managedRepoPath(repo))return;
  const previous=refreshes.get(path)||Promise.resolve();
  const current=previous.catch(()=>{}).then(async()=>{
    for(const args of [['fetch','origin',branch],['checkout',branch],['pull','--ff-only','origin',branch]]) {
      const result=await command('git',args,path,120000);
      if(result.code!==0)throw Error(`git ${args[0]}: ${result.stderr||result.stdout}`);
    }
  });
  refreshes.set(path,current);
  try { await current; } finally { if(refreshes.get(path)===current)refreshes.delete(path); }
}

const refreshes=new Map<string,Promise<void>>();
